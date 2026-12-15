import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText, Output } from "ai";
import { createGateway } from "@ai-sdk/gateway";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";
import { metric } from "@vercel/functions";
import type { Database, Json } from "@/types/database";
import type {
  OpportunityRow,
  RequirementsSpec,
  SolutionFileArtifact,
  SolutionRow,
  TaskRow,
  WorkspaceRow,
} from "@/types/limo";
import { appendAuditLog, getDecryptedVaultSecret } from "@/lib/workspace/bootstrap";
import { verifySolutionInSandbox } from "./verifier";

const RequirementsSchema = z.object({
  objective: z.string().min(10),
  constraints: z.array(z.string()).min(1).max(8),
  acceptanceCriteria: z.array(z.string()).min(1).max(8),
  recommendedLanguage: z.enum(["javascript", "python"]),
  authorizedScopeVerified: z.boolean(),
  submissionTarget: z.string(),
});

const GeneratedSolutionSchema = z.object({
  summary: z.string().min(15),
  language: z.enum(["javascript", "python"]),
  files: z
    .array(
      z.object({
        path: z.string().min(3),
        content: z.string().min(10),
        role: z.enum(["solution", "test", "doc"]),
      })
    )
    .min(2)
    .max(5),
});

export interface LanguageModelCandidate {
  provider: "google_ai" | "openai" | "ai_gateway";
  model: Parameters<typeof generateText>[0]["model"];
  modelLabel: string;
}

const GOOGLE_PREFERRED_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.6-flash",
  "gemini-3.7-flash",
  "gemini-3.8-flash",
  "gemini-3-flash-preview",
  "gemini-2.5-flash",
] as const;

export function mapGoogleModelId(preferredModel: string): string {
  const clean = preferredModel.trim();
  if (clean.startsWith("google/")) {
    const bare = clean.slice("google/".length);
    if (
      bare === "gemini-3-flash" ||
      bare === "gemini-2.5-flash" ||
      bare === "gemini-2.0-flash"
    ) {
      return "gemini-3.5-flash-lite";
    }
    if (bare === "gemini-2.5-pro") {
      return "gemini-3.5-flash";
    }
    return bare;
  }
  return "gemini-3.5-flash-lite";
}

export function mapOpenAIModelId(preferredModel: string): string {
  const clean = preferredModel.trim();
  if (clean.startsWith("openai/")) {
    return clean.slice("openai/".length);
  }
  return "gpt-4.1-mini";
}

export function selectGoogleCandidateModelIds(
  preferredModel: string,
  discoveredModels?: string[] | null
): string[] {
  const primary = mapGoogleModelId(preferredModel);
  const available =
    discoveredModels && discoveredModels.length > 0
      ? new Set(discoveredModels)
      : null;

  const ordered = Array.from(
    new Set<string>([
      primary,
      ...GOOGLE_PREFERRED_MODELS,
      ...(discoveredModels ?? []),
    ])
  );

  if (!available) {
    return Array.from(
      new Set<string>([primary, "gemini-3.5-flash-lite", "gemini-3.5-flash"])
    );
  }

  const matched = ordered.filter((id) => available.has(id));
  return matched.length > 0 ? matched.slice(0, 3) : [primary];
}

async function discoverActiveGoogleModels(
  apiKey: string
): Promise<string[] | null> {
  try {
    const res = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=50",
      {
        headers: { "x-goog-api-key": apiKey },
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      models?: Array<{
        name?: string;
        supportedGenerationMethods?: string[];
      }>;
    };
    const ids = (payload.models ?? [])
      .filter(
        (m) =>
          typeof m.name === "string" &&
          m.name.startsWith("models/gemini-") &&
          (m.supportedGenerationMethods ?? []).includes("generateContent")
      )
      .map((m) => (m.name as string).slice("models/".length));
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

export function buildModelCandidatesFromSecrets(params: {
  preferredModel: string;
  googleKey?: string | null;
  openaiKey?: string | null;
  gatewayKey?: string | null;
  discoveredGoogleModels?: string[] | null;
  includeOidcFallback?: boolean;
}): LanguageModelCandidate[] {
  const preferred = params.preferredModel || "google/gemini-3.5-flash-lite";
  const candidates: LanguageModelCandidate[] = [];

  if (params.googleKey) {
    const google = createGoogleGenerativeAI({ apiKey: params.googleKey });
    for (const googleId of selectGoogleCandidateModelIds(
      preferred,
      params.discoveredGoogleModels
    )) {
      candidates.push({
        provider: "google_ai",
        model: google(googleId),
        modelLabel: `google/${googleId}`,
      });
    }
  }

  if (params.openaiKey) {
    const openaiId = mapOpenAIModelId(preferred);
    const openai = createOpenAI({ apiKey: params.openaiKey });
    candidates.push({
      provider: "openai",
      model: openai(openaiId),
      modelLabel: `openai/${openaiId}`,
    });
  }

  if (params.gatewayKey) {
    const gateway = createGateway({ apiKey: params.gatewayKey });
    candidates.push({
      provider: "ai_gateway",
      model: gateway(preferred),
      modelLabel: preferred,
    });
  }

  if (!params.gatewayKey && (params.includeOidcFallback ?? true)) {
    // Plain "provider/model" routes via Vercel AI Gateway OIDC automatically when deployed on Vercel
    candidates.push({
      provider: "ai_gateway",
      model: preferred,
      modelLabel: preferred,
    });
  }

  return candidates;
}

async function resolveLanguageModelCandidates(
  supabase: SupabaseClient<Database>,
  userId: string,
  preferredModel: string
): Promise<LanguageModelCandidate[]> {
  const [googleCred, openaiCred, gatewayCred] = await Promise.all([
    getDecryptedVaultSecret(supabase, userId, "google_ai"),
    getDecryptedVaultSecret(supabase, userId, "openai"),
    getDecryptedVaultSecret(supabase, userId, "ai_gateway"),
  ]);

  const googleKey =
    googleCred?.secret ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    process.env.GEMINI_API_KEY;
  const discoveredGoogleModels = googleKey
    ? await discoverActiveGoogleModels(googleKey)
    : null;

  return buildModelCandidatesFromSecrets({
    preferredModel,
    googleKey,
    openaiKey: openaiCred?.secret || process.env.OPENAI_API_KEY,
    gatewayKey: gatewayCred?.secret || process.env.AI_GATEWAY_API_KEY,
    discoveredGoogleModels,
    includeOidcFallback: true,
  });
}

function requiresAuthorizedScopeCheck(opportunity: OpportunityRow): boolean {
  const rules = (opportunity.submission_rules ?? {}) as Record<string, unknown>;
  return (
    opportunity.platform_slug === "hackerone" || Boolean(rules.authorized_scope)
  );
}

async function generateStructuredWithFailover<T>(params: {
  candidates: LanguageModelCandidate[];
  schema: z.ZodType<T>;
  prompt: string;
}): Promise<{ output: T; modelLabel: string }> {
  const errors: string[] = [];

  for (const candidate of params.candidates) {
    try {
      const res = await generateText({
        model: candidate.model,
        output: Output.object({ schema: params.schema }),
        prompt: params.prompt,
      });
      return { output: res.output, modelLabel: candidate.modelLabel };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI request failed";
      errors.push(`[${candidate.provider}:${candidate.modelLabel}] ${msg}`);
    }
  }

  throw new Error(errors.join(" | ") || "No AI model providers available");
}

function formatSolverAiGuidance(rawMessage: string): string {
  const needsCardOrKey =
    /add-credit-card|credit card|insufficient|unauthorized|api key/i.test(
      rawMessage
    );
  const guidance = needsCardOrKey
    ? "Save a Google Gemini API key (google_ai, free tier without a Vercel credit card) or OpenAI key (openai) in Settings → Credential Vault, or add a billing card on Vercel AI Gateway."
    : "Check Settings → Credential Vault (`google_ai`, `openai`, or `ai_gateway`) or Vercel AI Gateway OIDC configuration.";
  return `${rawMessage} ${guidance}`;
}

export async function analyzeOpportunityRequirements(params: {
  supabase: SupabaseClient<Database>;
  userId: string;
  workspace: WorkspaceRow;
  opportunity: OpportunityRow;
  candidates?: LanguageModelCandidate[];
}): Promise<RequirementsSpec> {
  const candidates =
    params.candidates ??
    (await resolveLanguageModelCandidates(
      params.supabase,
      params.userId,
      params.workspace.preferred_ai_model
    ));

  const rulesJson = JSON.stringify(params.opportunity.submission_rules ?? {});
  const isLiveSecurityTarget = requiresAuthorizedScopeCheck(params.opportunity);

  const { output } = await generateStructuredWithFailover({
    candidates,
    schema: RequirementsSchema,
    prompt: [
      "Analyze this real online engineering/problem-solving opportunity and extract precise implementation requirements.",
      `Platform: ${params.opportunity.platform_slug}`,
      `Category: ${params.opportunity.category}`,
      `Difficulty: ${params.opportunity.difficulty}`,
      `Title: ${params.opportunity.title}`,
      `External URL: ${params.opportunity.external_url}`,
      `Submission Rules: ${rulesJson}`,
      isLiveSecurityTarget
        ? "SECURITY RULE: Verify that testing is strictly restricted to explicitly authorized assets in submission_rules.authorized_scope."
        : "Choose 'javascript' (ESM .mjs with node:test) for Node/web/hook/documentation/algorithmic tasks whenever JavaScript is permitted so tests verify cleanly in Node.js; set authorizedScopeVerified to true for non-target open-source coding bounties.",
      "",
      "Problem Statement:",
      params.opportunity.problem_statement.slice(0, 8000),
    ].join("\n"),
  });

  return output;
}

export async function solveTaskWithVerification(params: {
  supabase: SupabaseClient<Database>;
  userId: string;
  workspace: WorkspaceRow;
  task: TaskRow;
  opportunity: OpportunityRow;
}): Promise<{
  task: TaskRow;
  latestSolution: SolutionRow | null;
  submissionId: string | null;
}> {
  const startedAt = performance.now();
  const { supabase, userId, workspace, task, opportunity } = params;

  // Enforce Emergency Stop immediately
  if (workspace.emergency_stop) {
    const { data: halted } = await supabase
      .from("limo_tasks")
      .update({
        status: "halted",
        worker_notes: "Halted by LIMO Emergency Stop policy.",
      })
      .eq("id", task.id)
      .select("*")
      .single();

    return {
      task: halted || task,
      latestSolution: null,
      submissionId: null,
    };
  }

  // Enforce eligibility & deadline rules
  if (
    opportunity.eligibility_status === "expired" ||
    opportunity.eligibility_status === "ineligible" ||
    (opportunity.deadline_at &&
      new Date(opportunity.deadline_at).getTime() <= Date.now())
  ) {
    await supabase
      .from("limo_opportunities")
      .update({ status: "expired", eligibility_status: "expired" })
      .eq("id", opportunity.id);

    const { data: failedTask } = await supabase
      .from("limo_tasks")
      .update({
        status: "failed",
        last_error: "Opportunity is expired or ineligible.",
      })
      .eq("id", task.id)
      .select("*")
      .single();

    return {
      task: failedTask || task,
      latestSolution: null,
      submissionId: null,
    };
  }

  // Stage 1: Problem detection & requirement extraction
  await supabase
    .from("limo_tasks")
    .update({
      status: "analyzing",
      started_at: task.started_at || new Date().toISOString(),
      last_error: null,
    })
    .eq("id", task.id);

  await supabase
    .from("limo_opportunities")
    .update({ status: "in_progress" })
    .eq("id", opportunity.id);

  const candidates = await resolveLanguageModelCandidates(
    supabase,
    userId,
    workspace.preferred_ai_model
  );

  let requirementsSpec = task.requirements_spec as unknown as RequirementsSpec;
  if (!requirementsSpec || !requirementsSpec.objective) {
    try {
      requirementsSpec = await analyzeOpportunityRequirements({
        supabase,
        userId,
        workspace,
        opportunity,
        candidates,
      });
      await supabase
        .from("limo_tasks")
        .update({
          requirements_spec: requirementsSpec as unknown as Json,
        })
        .eq("id", task.id);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "AI Gateway requirement analysis failed";
      const { data: failed } = await supabase
        .from("limo_tasks")
        .update({
          status: "failed",
          last_error: `Requirement analysis failed: ${formatSolverAiGuidance(msg)}`,
        })
        .eq("id", task.id)
        .select("*")
        .single();

      metric("limo.tasks.solved", 1, { outcome: "analysis_error" });
      return {
        task: failed || task,
        latestSolution: null,
        submissionId: null,
      };
    }
  }

  if (
    requiresAuthorizedScopeCheck(opportunity) &&
    !requirementsSpec.authorizedScopeVerified
  ) {
    const { data: halted } = await supabase
      .from("limo_tasks")
      .update({
        status: "halted",
        last_error:
          "Blocked by LIMO security policy: target asset not confirmed within authorized scope.",
      })
      .eq("id", task.id)
      .select("*")
      .single();
    return {
      task: halted || task,
      latestSolution: null,
      submissionId: null,
    };
  }

  // Determine next version number for solution history
  const { data: existingSolutions } = await supabase
    .from("limo_solutions")
    .select("version")
    .eq("task_id", task.id)
    .order("version", { ascending: false })
    .limit(1);

  let nextVersion = (existingSolutions?.[0]?.version ?? 0) + 1;
  let attemptCount = task.attempt_count;
  let lastErrorFeedback = "";
  let latestSolution: SolutionRow | null = null;
  const maxAttempts = Math.max(1, Math.min(task.max_retries, 3));
  let usedModelLabel = candidates[0]?.modelLabel || workspace.preferred_ai_model;

  for (let i = 0; i < maxAttempts; i++) {
    // Re-check emergency stop before each retry iteration
    const { data: freshWs } = await supabase
      .from("limo_workspaces")
      .select("emergency_stop")
      .eq("user_id", userId)
      .single();

    if (freshWs?.emergency_stop) {
      const { data: halted } = await supabase
        .from("limo_tasks")
        .update({
          status: "halted",
          worker_notes: "Halted mid-solve by Emergency Stop.",
        })
        .eq("id", task.id)
        .select("*")
        .single();
      return {
        task: halted || task,
        latestSolution,
        submissionId: null,
      };
    }

    attemptCount += 1;
    await supabase
      .from("limo_tasks")
      .update({
        status: "developing",
        attempt_count: attemptCount,
        worker_notes: `Developing solution v${nextVersion} (attempt ${i + 1}/${maxAttempts})...`,
      })
      .eq("id", task.id);

    let generated: z.infer<typeof GeneratedSolutionSchema>;
    try {
      const res = await generateStructuredWithFailover({
        candidates,
        schema: GeneratedSolutionSchema,
        prompt: [
          "You are LIMO's autonomous software engineering solver. Produce a complete, self-contained, runnable solution AND an automated unit test suite.",
          "CRITICAL EXECUTION RULES:",
          "- Do NOT import external npm/pip packages unless they are built into Node.js 22+ (`node:test`, `node:assert/strict`) or Python 3 stdlib (`unittest`).",
          "- For javascript, use pure ESM (.mjs) files: e.g. `solution.mjs` (role: 'solution') and `solution.test.mjs` (role: 'test') using `import test from 'node:test'` and `import assert from 'node:assert/strict'`.",
          "- For python, use `solution.py` (role: 'solution') and `test_solution.py` (role: 'test') using `unittest`.",
          "- For cybersecurity scopes, NEVER include exploit payloads against unauthorized targets; produce a defensive remediation verification module + unit tests verifying the patch.",
          "- Include at least 3 meaningful unit tests covering happy path and edge cases.",
          "",
          `Opportunity Title: ${opportunity.title}`,
          `Platform: ${opportunity.platform_slug}`,
          `Extracted Objective: ${requirementsSpec.objective}`,
          `Constraints: ${JSON.stringify(requirementsSpec.constraints)}`,
          `Acceptance Criteria: ${JSON.stringify(requirementsSpec.acceptanceCriteria)}`,
          `Problem Statement:\n${opportunity.problem_statement.slice(0, 6000)}`,
          lastErrorFeedback
            ? `\nPREVIOUS ATTEMPT FAILED TESTS. Fix these exact issues:\n${lastErrorFeedback}`
            : "",
        ].join("\n"),
      });
      generated = res.output;
      usedModelLabel = res.modelLabel;
    } catch (aiErr) {
      const msg = aiErr instanceof Error ? aiErr.message : "AI generation failed";
      const { data: failed } = await supabase
        .from("limo_tasks")
        .update({
          status: "failed",
          last_error: `AI solution generation failed: ${formatSolverAiGuidance(msg)}`,
        })
        .eq("id", task.id)
        .select("*")
        .single();
      metric("limo.tasks.solved", 1, { outcome: "ai_error" });
      return {
        task: failed || task,
        latestSolution,
        submissionId: null,
      };
    }

    await supabase
      .from("limo_tasks")
      .update({
        status: "testing",
        worker_notes: `Executing automated test suite in isolated sandbox for v${nextVersion}...`,
      })
      .eq("id", task.id);

    const verification = await verifySolutionInSandbox({
      files: generated.files as SolutionFileArtifact[],
      language: generated.language,
    });

    const { data: savedSolution, error: solErr } = await supabase
      .from("limo_solutions")
      .insert({
        user_id: userId,
        task_id: task.id,
        version: nextVersion,
        language: generated.language,
        summary: generated.summary,
        files: generated.files as unknown as Json,
        test_command: verification.testCommand,
        test_passed: verification.passed,
        test_exit_code: verification.exitCode,
        test_stdout: verification.stdout,
        test_stderr: verification.stderr,
        verification_hash: verification.verificationHash,
        ai_model: usedModelLabel,
        execution_runtime: verification.executionRuntime,
        duration_ms: verification.durationMs,
      })
      .select("*")
      .single();

    if (solErr || !savedSolution) {
      throw new Error(`Failed to persist solution: ${solErr?.message}`);
    }
    latestSolution = savedSolution;

    if (verification.passed) {
      // Verified! Mark task & opportunity solved and prepare human-approval submission
      const { data: verifiedTask } = await supabase
        .from("limo_tasks")
        .update({
          status: "verified",
          last_error: null,
          worker_notes: `Verified in ${verification.executionRuntime} (exit 0, hash ${verification.verificationHash.slice(0, 12)})`,
          completed_at: new Date().toISOString(),
        })
        .eq("id", task.id)
        .select("*")
        .single();

      await supabase
        .from("limo_opportunities")
        .update({ status: "solved" })
        .eq("id", opportunity.id);

      const rules = (opportunity.submission_rules || {}) as Record<string, unknown>;
      const rawMode = String(rules.submission_mode || "manual_verified_bundle");
      const submissionMode =
        rawMode === "github_pr" || rawMode === "hackerone_report"
          ? rawMode
          : "manual_verified_bundle";

      const { data: existingSub } = await supabase
        .from("limo_submissions")
        .select("id")
        .eq("task_id", task.id)
        .maybeSingle();

      let submissionId = existingSub?.id ?? null;
      if (!submissionId) {
        const { data: sub } = await supabase
          .from("limo_submissions")
          .insert({
            user_id: userId,
            opportunity_id: opportunity.id,
            task_id: task.id,
            solution_id: savedSolution.id,
            platform_slug: opportunity.platform_slug,
            submission_mode: submissionMode,
            approval_status: "pending_approval",
            submission_status: "awaiting_approval",
            target_repository:
              typeof rules.repository === "string" ? rules.repository : null,
            validation_checks: {
              test_passed: true,
              verification_hash: verification.verificationHash,
              execution_runtime: verification.executionRuntime,
              requires_owner_approval: workspace.require_submission_approval,
            } as Json,
          })
          .select("id")
          .single();
        submissionId = sub?.id ?? null;
      } else {
        await supabase
          .from("limo_submissions")
          .update({
            solution_id: savedSolution.id,
            approval_status: "pending_approval",
            submission_status: "awaiting_approval",
          })
          .eq("id", submissionId);
      }

      await appendAuditLog(supabase, {
        userId,
        eventType: "task.solution_verified",
        severity: "info",
        entityType: "task",
        entityId: task.id,
        summary: `Verified solution v${nextVersion} for "${opportunity.title}" (${verification.executionRuntime})`,
        metadata: {
          solution_id: savedSolution.id,
          verification_hash: verification.verificationHash,
          submission_id: submissionId,
        },
      });

      metric("limo.tasks.solved", 1, { outcome: "verified" });
      metric("limo.tasks.duration_ms", performance.now() - startedAt);

      return {
        task: verifiedTask || task,
        latestSolution,
        submissionId,
      };
    }

    lastErrorFeedback = `Exit ${verification.exitCode}\nSTDOUT:\n${verification.stdout}\nSTDERR:\n${verification.stderr}`;
    nextVersion += 1;
  }

  // Exhausted retries without passing tests — NEVER submit unverified solution
  const { data: failedTask } = await supabase
    .from("limo_tasks")
    .update({
      status: "failed",
      last_error: `Automated verification failed after ${maxAttempts} attempt(s). ${lastErrorFeedback.slice(0, 500)}`,
      worker_notes: "Verification failed; solution withheld from submission.",
    })
    .eq("id", task.id)
    .select("*")
    .single();

  await appendAuditLog(supabase, {
    userId,
    eventType: "task.verification_failed",
    severity: "warning",
    entityType: "task",
    entityId: task.id,
    summary: `Solution verification failed for "${opportunity.title}" after ${maxAttempts} attempts; submission blocked.`,
  });

  metric("limo.tasks.solved", 1, { outcome: "failed" });
  metric("limo.tasks.duration_ms", performance.now() - startedAt);

  return {
    task: failedTask || task,
    latestSolution,
    submissionId: null,
  };
}
