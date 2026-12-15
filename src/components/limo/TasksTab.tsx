"use client";

import { useState } from "react";
import type { DashboardSnapshot, SolutionFileArtifact } from "@/types/limo";
import {
  CheckCircle2,
  Code2,
  Loader2,
  Play,
  ShieldAlert,
  TerminalSquare,
  XCircle,
} from "lucide-react";

interface TasksTabProps {
  tasks: DashboardSnapshot["tasks"];
  emergencyStop: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: "ok" | "err") => void;
}

export function TasksTab({
  tasks,
  emergencyStop,
  onRefresh,
  onNotify,
}: TasksTabProps) {
  const [solvingId, setSolvingId] = useState<string | null>(null);
  const [selectedSolutionByTask, setSelectedSolutionByTask] = useState<
    Record<string, string>
  >({});

  async function runSolver(taskId: string) {
    setSolvingId(taskId);
    try {
      const res = await fetch(`/api/tasks/${taskId}/solve`, {
        method: "POST",
      });
      const json = (await res.json()) as {
        error?: string;
        task?: { status?: string; last_error?: string | null };
      };
      if (!res.ok) {
        onNotify(json.error || "Solver failed", "err");
        return;
      }
      await onRefresh();
      if (json.task?.status === "verified") {
        onNotify("Solution passed automated verification tests!", "ok");
      } else {
        onNotify(
          json.task?.last_error || `Task status: ${json.task?.status}`,
          "err"
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Solver error", "err");
    } finally {
      setSolvingId(null);
    }
  }

  return (
    <div className="space-y-4">
      {tasks.length === 0 ? (
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-400">
          No tasks queued yet. Go to <strong className="text-white">Opportunities</strong> and queue an eligible opportunity.
        </div>
      ) : (
        tasks.map((task) => {
          const activeSolId =
            selectedSolutionByTask[task.id] || task.latestSolution?.id;
          const activeSol =
            task.solutions.find((s) => s.id === activeSolId) ||
            task.latestSolution;
          const files =
            (activeSol?.files as unknown as SolutionFileArtifact[]) || [];
          const isSolving = solvingId === task.id;

          return (
            <div
              key={task.id}
              className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-4"
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium ${
                        task.status === "verified"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : task.status === "failed" || task.status === "halted"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-cyan-500/15 text-cyan-300"
                      }`}
                    >
                      {task.status === "verified" ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : task.status === "halted" ? (
                        <ShieldAlert className="w-3.5 h-3.5" />
                      ) : task.status === "failed" ? (
                        <XCircle className="w-3.5 h-3.5" />
                      ) : null}
                      {task.status}
                    </span>
                    <span className="text-xs font-mono text-slate-400">
                      Attempts: {task.attempt_count}/{task.max_retries}
                    </span>
                    {task.opportunity && (
                      <span className="text-xs font-mono text-cyan-300">
                        {task.opportunity.platform_slug}
                      </span>
                    )}
                  </div>
                  <h4 className="text-base font-semibold text-white mt-1.5">
                    {task.opportunity?.title || `Task ${task.id}`}
                  </h4>
                  {task.worker_notes && (
                    <p className="text-xs text-slate-400 mt-1">
                      {task.worker_notes}
                    </p>
                  )}
                  {task.last_error && (
                    <p className="text-xs text-rose-300 mt-1 font-mono break-words">
                      {task.last_error}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={emergencyStop || isSolving}
                  onClick={() => runSolver(task.id)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-slate-950 disabled:opacity-40 shrink-0 cursor-pointer"
                >
                  {isSolving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4" />
                  )}
                  {task.solutions.length > 0 ? "Re-run & Verify" : "Run Solver"}
                </button>
              </div>

              {task.solutions.length > 0 && activeSol && (
                <div className="border-t border-slate-800 pt-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-slate-300">
                        Solution History:
                      </span>
                      {task.solutions.map((sol) => (
                        <button
                          key={sol.id}
                          type="button"
                          onClick={() =>
                            setSelectedSolutionByTask((prev) => ({
                              ...prev,
                              [task.id]: sol.id,
                            }))
                          }
                          className={`px-2.5 py-1 rounded-lg text-xs font-mono border cursor-pointer ${
                            sol.id === activeSol.id
                              ? "bg-slate-800 border-emerald-500/60 text-white"
                              : "bg-[#070a0f] border-slate-800 text-slate-400"
                          }`}
                        >
                          v{sol.version} ({sol.test_passed ? "PASS" : "FAIL"})
                        </button>
                      ))}
                    </div>

                    <div className="text-[11px] font-mono text-slate-400">
                      Runtime: {activeSol.execution_runtime} · {activeSol.duration_ms}ms ·{" "}
                      {activeSol.ai_model}
                    </div>
                  </div>

                  <p className="text-xs text-slate-300 bg-[#070a0f] border border-slate-800/80 rounded-xl p-3">
                    {activeSol.summary}
                  </p>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    {files.map((file) => (
                      <div
                        key={file.path}
                        className="rounded-xl bg-[#070a0f] border border-slate-800 overflow-hidden"
                      >
                        <div className="px-3 py-2 bg-slate-900/70 border-b border-slate-800 flex items-center justify-between text-xs font-mono">
                          <span className="flex items-center gap-1.5 text-cyan-300">
                            <Code2 className="w-3.5 h-3.5" />
                            {file.path}
                          </span>
                          <span className="text-slate-500 uppercase text-[10px]">
                            {file.role}
                          </span>
                        </div>
                        <pre className="p-3 text-[11px] text-slate-300 overflow-x-auto max-h-60 font-mono">
                          {file.content}
                        </pre>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-xl bg-[#070a0f] border border-slate-800 overflow-hidden">
                    <div className="px-3 py-2 bg-slate-900/70 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                      <span className="flex items-center gap-1.5 text-slate-200">
                        <TerminalSquare className="w-3.5 h-3.5 text-emerald-400" />
                        $ {activeSol.test_command}
                      </span>
                      <span
                        className={
                          activeSol.test_passed
                            ? "text-emerald-400"
                            : "text-rose-400"
                        }
                      >
                        exit={activeSol.test_exit_code} ·{" "}
                        {activeSol.test_passed ? "VERIFIED PASS" : "FAILED"}
                        {activeSol.verification_hash
                          ? ` · sha256:${activeSol.verification_hash.slice(0, 12)}`
                          : ""}
                      </span>
                    </div>
                    <pre className="p-3 text-[11px] text-slate-300 whitespace-pre-wrap overflow-x-auto max-h-48 font-mono">
                      {activeSol.test_stdout || "(no stdout)"}
                      {activeSol.test_stderr ? `\n--- STDERR ---\n${activeSol.test_stderr}` : ""}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
