"use client";

import type { DashboardSnapshot } from "@/types/limo";
import {
  Activity,
  CheckCircle2,
  Clock,
  Coins,
  Cpu,
  IndianRupee,
  Radar,
  Send,
  ShieldAlert,
  TrendingUp,
  XCircle,
} from "lucide-react";

interface OverviewTabProps {
  snapshot: DashboardSnapshot;
  onNavigate: (tab: "opportunities" | "tasks" | "submissions" | "payouts" | "settings") => void;
}

export function OverviewTab({ snapshot, onNavigate }: OverviewTabProps) {
  const { metrics, platformPerformance, automationRuns, auditLogs } = snapshot;

  const kpis = [
    {
      label: "Available Opportunities",
      value: String(metrics.availableOpportunities),
      sub: "Eligible & deduplicated",
      icon: Radar,
      tone: "text-cyan-400 bg-cyan-500/10 border-cyan-500/20",
      target: "opportunities" as const,
    },
    {
      label: "Active / Completed Tasks",
      value: `${metrics.activeTasks} / ${metrics.completedTasks}`,
      sub: "Queued · Verified solutions",
      icon: Cpu,
      tone: "text-emerald-400 bg-emerald-500/10 border-emerald-500/20",
      target: "tasks" as const,
    },
    {
      label: "Submissions (Pend / Acc / Rej)",
      value: `${metrics.pendingSubmissions} / ${metrics.acceptedSubmissions} / ${metrics.rejectedSubmissions}`,
      sub: "Human-approved pipeline",
      icon: Send,
      tone: "text-amber-400 bg-amber-500/10 border-amber-500/20",
      target: "submissions" as const,
    },
    {
      label: "Confirmed Rewards",
      value: `₹${metrics.confirmedRewardsInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
      sub: `$${metrics.confirmedRewardsUsd.toFixed(2)} USD equiv · Avail ₹${metrics.availableBalanceInr.toFixed(2)}`,
      icon: Coins,
      tone: "text-emerald-300 bg-emerald-500/10 border-emerald-500/25",
      target: "payouts" as const,
    },
    {
      label: "Pending UPI Payments",
      value: `₹${metrics.pendingPaymentsInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
      sub: "Owner-authorized UPI destination (hidden)",
      icon: Clock,
      tone: "text-amber-300 bg-amber-500/10 border-amber-500/20",
      target: "payouts" as const,
    },
    {
      label: "Real Payouts Settled",
      value: `₹${(metrics.sponsorSettledInr + metrics.liveBankSettledInr).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
      sub: `Sponsor ₹${metrics.sponsorSettledInr.toFixed(0)} · Sandbox ₹${metrics.sandboxSimulatedInr.toFixed(0)}`,
      icon: IndianRupee,
      tone: "text-cyan-300 bg-cyan-500/10 border-cyan-500/20",
      target: "payouts" as const,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {kpis.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={() => onNavigate(card.target)}
              className="text-left bg-[#0d131d] hover:bg-[#111927] border border-slate-800/90 hover:border-slate-700 rounded-2xl p-5 transition group cursor-pointer"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-medium text-slate-400 uppercase tracking-wider">
                    {card.label}
                  </p>
                  <p className="text-2xl font-bold text-white mt-2 font-mono">
                    {card.value}
                  </p>
                  <p className="text-xs text-slate-400 mt-1.5">{card.sub}</p>
                </div>
                <div className={`p-2.5 rounded-xl border ${card.tone}`}>
                  <Icon className="w-5 h-5" />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-[#0d131d] border border-slate-800 rounded-2xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                Platform-wise Performance
              </h3>
            </div>
            <span className="text-xs text-slate-400">
              Official API Connectors
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="pb-2.5 font-medium">Platform</th>
                  <th className="pb-2.5 font-medium">Status</th>
                  <th className="pb-2.5 font-medium text-right">Discovered</th>
                  <th className="pb-2.5 font-medium text-right">Solved</th>
                  <th className="pb-2.5 font-medium text-right">Acc / Rej</th>
                  <th className="pb-2.5 font-medium text-right">Confirmed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {platformPerformance.map((row) => (
                  <tr key={row.platform_slug} className="hover:bg-slate-900/40">
                    <td className="py-3 font-medium text-slate-200">
                      {row.display_name}
                    </td>
                    <td className="py-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          row.status === "active"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : row.status === "needs_credentials"
                              ? "bg-amber-500/15 text-amber-300"
                              : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="py-3 text-right font-mono text-slate-300">
                      {row.discovered_count}
                    </td>
                    <td className="py-3 text-right font-mono text-cyan-300">
                      {row.solved_count}
                    </td>
                    <td className="py-3 text-right font-mono">
                      <span className="text-emerald-400">{row.accepted_count}</span>
                      <span className="text-slate-600"> / </span>
                      <span className="text-rose-400">{row.rejected_count}</span>
                    </td>
                    <td className="py-3 text-right font-mono font-semibold text-white">
                      ₹{row.confirmed_inr.toLocaleString("en-IN")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-white">
                Automation Runs
              </h3>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Schedule: */15m
            </span>
          </div>

          <div className="space-y-2.5 flex-1 overflow-y-auto max-h-64 pr-1">
            {automationRuns.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                No automation runs recorded yet. Click &ldquo;Run Discovery&rdquo; above to fetch live tasks.
              </p>
            ) : (
              automationRuns.slice(0, 8).map((run) => (
                <div
                  key={run.id}
                  className="rounded-xl bg-[#070a0f] border border-slate-800/80 p-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-slate-200 uppercase">
                      {run.job_type}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                        run.status === "completed"
                          ? "text-emerald-400"
                          : run.status === "halted"
                            ? "text-amber-400"
                            : "text-rose-400"
                      }`}
                    >
                      {run.status === "completed" ? (
                        <CheckCircle2 className="w-3 h-3" />
                      ) : run.status === "halted" ? (
                        <ShieldAlert className="w-3 h-3" />
                      ) : (
                        <XCircle className="w-3 h-3" />
                      )}
                      {run.status}
                    </span>
                  </div>
                  <p className="text-slate-400 mt-1">
                    Trigger: {run.trigger_type} · +{run.items_discovered} new ·{" "}
                    {run.items_synced} refreshed
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                    {new Date(run.started_at).toLocaleString()}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-semibold text-white">
            Recent Activity &amp; Security Audit Trail
          </h3>
          <button
            type="button"
            onClick={() => onNavigate("settings")}
            className="text-xs text-cyan-400 hover:text-cyan-300 cursor-pointer"
          >
            View full audit log →
          </button>
        </div>
        <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
          {auditLogs.slice(0, 10).map((log) => (
            <div
              key={log.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-800/70 text-xs"
            >
              <div className="flex items-start gap-2.5">
                <span
                  className={`mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono uppercase ${
                    log.severity === "critical"
                      ? "bg-rose-500/20 text-rose-300"
                      : log.severity === "security"
                        ? "bg-cyan-500/20 text-cyan-300"
                        : log.severity === "warning"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-slate-800 text-slate-300"
                  }`}
                >
                  {log.severity}
                </span>
                <div>
                  <p className="text-slate-200">{log.summary}</p>
                  <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                    {log.event_type} · {log.entity_type}
                  </p>
                </div>
              </div>
              <span className="text-[11px] font-mono text-slate-500 shrink-0">
                {new Date(log.created_at).toLocaleString()}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
