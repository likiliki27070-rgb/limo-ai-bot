import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { Sandbox } from "@vercel/sandbox";
import { sha256Hex } from "@/lib/security/vault";
import type { SolutionFileArtifact } from "@/types/limo";

const execFileAsync = promisify(execFile);

export interface VerificationResult {
  passed: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  testCommand: string;
  executionRuntime: "vercel_sandbox" | "isolated_node_runner";
  verificationHash: string;
  durationMs: number;
}

function sanitizeRelativePath(filePath: string): string {
  const normalized = path.posix
    .normalize(filePath.replace(/\\/g, "/"))
    .replace(/^(\.\.\/)+/, "")
    .replace(/^\/+/, "");
  if (!normalized || normalized.startsWith("..") || normalized.includes("\0")) {
    throw new Error(`Unsafe artifact file path: ${filePath}`);
  }
  return normalized;
}

function hasRealPassingTestSignal(
  stdout: string,
  stderr: string,
  language: string
): boolean {
  const combined = `${stdout}\n${stderr}`.trim();
  if (!combined) return false;
  if (language === "python") {
    return /Ran\s+[1-9]\d*\s+test|OK/i.test(combined);
  }
  return /pass\s+[1-9]\d*|ok\s+[1-9]\d*|tests\s+[1-9]\d*/i.test(combined);
}

export async function verifySolutionInSandbox(params: {
  files: SolutionFileArtifact[];
  language: "typescript" | "javascript" | "python";
}): Promise<VerificationResult> {
  const startedAt = performance.now();
  const safeFiles = params.files.map((f) => ({
    ...f,
    path: sanitizeRelativePath(f.path),
  }));

  const testFile =
    safeFiles.find((f) => f.role === "test") ??
    safeFiles.find((f) => /test/i.test(f.path));
  if (!testFile) {
    return {
      passed: false,
      exitCode: 1,
      stdout: "",
      stderr: "Verification blocked: no automated test file was provided.",
      testCommand: "none",
      executionRuntime: "vercel_sandbox",
      verificationHash: sha256Hex("missing-test-file"),
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  const command = params.language === "python" ? "python3" : "node";
  const args =
    params.language === "python"
      ? ["-m", "unittest", testFile.path, "-v"]
      : ["--test", testFile.path];
  const testCommand = `${command} ${args.join(" ")}`;

  // 1. Primary path: isolated Vercel Sandbox Firecracker microVM (networkPolicy: deny-all)
  try {
    const sandbox = await Sandbox.create({
      networkPolicy: "deny-all",
      timeout: 45_000,
      persistent: false,
    });
    try {
      await sandbox.writeFiles(
        safeFiles.map((f) => ({
          path: f.path,
          content: Buffer.from(f.content, "utf8"),
        }))
      );
      const result = await sandbox.runCommand(command, args);
      const stdout = (await result.stdout()).slice(0, 16000);
      const stderr = (await result.stderr()).slice(0, 16000);
      const passed =
        result.exitCode === 0 &&
        hasRealPassingTestSignal(stdout, stderr, params.language);

      return {
        passed,
        exitCode: result.exitCode,
        stdout,
        stderr:
          passed || stderr
            ? stderr
            : "Test process exited 0 without verifiable test assertions.",
        testCommand,
        executionRuntime: "vercel_sandbox",
        verificationHash: sha256Hex(
          JSON.stringify({
            files: safeFiles,
            testCommand,
            exitCode: result.exitCode,
            stdout,
          })
        ),
        durationMs: Math.round(performance.now() - startedAt),
      };
    } finally {
      await sandbox.stop().catch(() => undefined);
    }
  } catch (sandboxError) {
    // 2. Fallback strictly when Vercel Sandbox OIDC/token is absent (e.g., local test suite)
    if (params.language === "python") {
      return {
        passed: false,
        exitCode: 1,
        stdout: "",
        stderr: `Vercel Sandbox unavailable for Python execution: ${
          sandboxError instanceof Error
            ? sandboxError.message
            : "Sandbox initialization failed"
        }`,
        testCommand,
        executionRuntime: "vercel_sandbox",
        verificationHash: sha256Hex("sandbox-unavailable"),
        durationMs: Math.round(performance.now() - startedAt),
      };
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "limo-verify-"));
    try {
      for (const file of safeFiles) {
        const dest = path.join(tempDir, file.path);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, file.content, "utf8");
      }

      const { stdout, stderr } = await execFileAsync(
        process.execPath,
        ["--test", path.join(tempDir, testFile.path)],
        {
          cwd: tempDir,
          timeout: 8000,
          maxBuffer: 256 * 1024,
          windowsHide: true,
          env: {
            NODE_ENV: process.env.NODE_ENV ?? "test",
            PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
            SYSTEMROOT: process.env.SYSTEMROOT,
            HOME: tempDir,
            TMPDIR: tempDir,
            TEMP: tempDir,
          },
        }
      );

      const passed = hasRealPassingTestSignal(stdout, stderr, "javascript");
      return {
        passed,
        exitCode: passed ? 0 : 1,
        stdout: stdout.slice(0, 16000),
        stderr: stderr.slice(0, 16000),
        testCommand,
        executionRuntime: "isolated_node_runner",
        verificationHash: sha256Hex(
          JSON.stringify({
            files: safeFiles,
            testCommand,
            exitCode: passed ? 0 : 1,
            stdout,
          })
        ),
        durationMs: Math.round(performance.now() - startedAt),
      };
    } catch (execErr: unknown) {
      const errObj = execErr as {
        code?: number;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      const stdout = String(errObj.stdout || "").slice(0, 16000);
      const stderr = String(
        errObj.stderr || errObj.message || "Test execution failed"
      ).slice(0, 16000);
      return {
        passed: false,
        exitCode: typeof errObj.code === "number" ? errObj.code : 1,
        stdout,
        stderr,
        testCommand,
        executionRuntime: "isolated_node_runner",
        verificationHash: sha256Hex(
          JSON.stringify({ files: safeFiles, testCommand, exitCode: 1, stderr })
        ),
        durationMs: Math.round(performance.now() - startedAt),
      };
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
