"use client";

import { useState } from "react";
import type { DashboardSnapshot } from "@/types/limo";
import { OverviewTab } from "./OverviewTab";
import { OpportunitiesTab } from "./OpportunitiesTab";
import { TasksTab } from "./TasksTab";
import { SubmissionsTab } from "./SubmissionsTab";
import { PayoutsTab } from "./PayoutsTab";
import { SettingsTab } from "./SettingsTab";
import {
  Cpu,
  IndianRupee,
  LayoutDashboard,
  Loader2,
  LogOut,
  OctagonAlert,
  Play,
  Radar,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  Terminal,
} from "lucide-react";

type TabId =
  | "overview"
  | "opportunities"
  | "tasks"
  | "submissions"
  | "payouts"
  | "settings";

interface LimoConsoleProps {
  initialSnapshot: DashboardSnapshot;
  userEmail: string;
}

export function LimoConsole({ initialSnapshot, userEmail }: LimoConsoleProps) {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot>(initialSnapshot);
  const [tab, setTab] = useState<TabId>("overview");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: "ok" | "err" } | null>(
    null
  );

  function notify(msg: string, tone: "ok" | "err" = "ok") {
    setToast({ msg, tone });
    setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 6000);
  }

  async function refreshSnapshot() {
    const res = await fetch("/api/dashboard", { cache: "no-store" });
    if (res.ok) {
      const next = (await res.json()) as DashboardSnapshot;
      setSnapshot(next);
    }
  }

  async function handleDiscovery() {
    setBusyAction("discover");
    try {
      const res = await fetch("/api/discovery", { method: "POST" });
      const json = (await res.json()) as {
        error?: string;
        discoveredCount?: number;
        updatedCount?: number;
      };
      if (!res.ok) {
        notify(json.error || "Discovery failed", "err");
        return;
      }
      await refreshSnapshot();
      notify(
        `Discovery synced ${json.discoveredCount ?? 0} new opportunities (${
          json.updatedCount ?? 0
        } refreshed).`,
        "ok"
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleProcessQueue() {
    setBusyAction("queue");
    try {
      const res = await fetch("/api/tasks/solve-queue", { method: "POST" });
      const json = (await res.json()) as {
        error?: string;
        solved?: number;
        failed?: number;
      };
      if (!res.ok) {
        notify(json.error || "Queue run failed", "err");
        return;
      }
      await refreshSnapshot();
      notify(
        `Queue finished: ${json.solved ?? 0} verified, ${json.failed ?? 0} failed.`,
        "ok"
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSyncReceipts() {
    setBusyAction("sync");
    try {
      const res = await fetch("/api/submissions/sync", { method: "POST" });
      const json = (await res.json()) as {
        syncedSubmissions?: number;
        syncedPayouts?: number;
      };
      await refreshSnapshot();
      notify(
        `Synced ${json.syncedSubmissions ?? 0} submission(s) and ${
          json.syncedPayouts ?? 0
        } payout(s).`,
        "ok"
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function toggleEmergencyStop() {
    const nextEngaged = !snapshot.workspace.emergency_stop;
    setBusyAction("stop");
    try {
      const res = await fetch("/api/automation/emergency-stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          engaged: nextEngaged,
          reason: nextEngaged
            ? "Manual Emergency Stop engaged from header console"
            : undefined,
        }),
      });
      if (res.ok) {
        await refreshSnapshot();
        notify(
          nextEngaged
            ? "EMERGENCY STOP ENGAGED: All queues, submissions, and UPI transfers halted."
            : "Emergency Stop released. Automation engine armed.",
          nextEngaged ? "err" : "ok"
        );
      }
    } finally {
      setBusyAction(null);
    }
  }

  const navItems: Array<{
    id: TabId;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
  }> = [
    { id: "overview", label: "Dashboard", icon: LayoutDashboard },
    {
      id: "opportunities",
      label: "Opportunities",
      icon: Radar,
      badge: snapshot.metrics.availableOpportunities,
    },
    {
      id: "tasks",
      label: "Solver & Tests",
      icon: Cpu,
      badge: snapshot.tasks.length,
    },
    {
      id: "submissions",
      label: "Submissions",
      icon: Send,
      badge: snapshot.submissions.length,
    },
    { id: "payouts", label: "UPI & Rewards", icon: IndianRupee },
    { id: "settings", label: "Vault & Audit", icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-[#070a0f] text-slate-100 flex flex-col">
      <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#070a0f]/95 backdrop-blur">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Terminal className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-white">
                  LIMO
                </h1>
                <span className="text-[11px] font-mono text-emerald-400">
                  Discover. Solve. Submit. Earn.
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-mono">
                {userEmail} ·{" "}
                <span className="text-cyan-300">Protected UPI Vault</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null || snapshot.workspace.emergency_stop}
              onClick={handleDiscovery}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold disabled:opacity-40 cursor-pointer"
            >
              {busyAction === "discover" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Radar className="w-3.5 h-3.5" />
              )}
              Run Discovery
            </button>

            <button
              type="button"
              disabled={busyAction !== null || snapshot.workspace.emergency_stop}
              onClick={handleProcessQueue}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium disabled:opacity-40 cursor-pointer"
            >
              {busyAction === "queue" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5 text-cyan-400" />
              )}
              Process Queue
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleSyncReceipts}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${
                  busyAction === "sync" ? "animate-spin" : ""
                }`}
              />
              Sync
            </button>

            <button
              type="button"
              disabled={busyAction === "stop"}
              onClick={toggleEmergencyStop}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                snapshot.workspace.emergency_stop
                  ? "bg-rose-500 text-white border-rose-400 animate-pulse"
                  : "bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border-rose-500/30"
              }`}
            >
              <OctagonAlert className="w-3.5 h-3.5" />
              {snapshot.workspace.emergency_stop
                ? "Release Stop"
                : "Emergency Stop"}
            </button>

            <form action="/api/auth/signout" method="post">
              <button
                type="submit"
                className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-white cursor-pointer"
                title="Sign out"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </form>
          </div>
        </div>

        <nav className="max-w-7xl mx-auto px-4 sm:px-6 flex items-center gap-1 overflow-x-auto border-t border-slate-800/70">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition whitespace-nowrap cursor-pointer ${
                  active
                    ? "border-emerald-400 text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
                {typeof item.badge === "number" && item.badge > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-slate-800 text-slate-300 font-mono text-[10px]">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </header>

      {snapshot.workspace.emergency_stop && (
        <div className="bg-rose-950/70 border-b border-rose-500/40 px-4 py-2.5 text-center text-xs text-rose-200 flex items-center justify-center gap-2">
          <OctagonAlert className="w-4 h-4 text-rose-400 shrink-0" />
          <span>
            <strong>EMERGENCY STOP ACTIVE:</strong> Background discovery, task solving, external submissions, and UPI transfers are frozen.
          </span>
        </div>
      )}

      {toast && (
        <div className="max-w-7xl mx-auto w-full px-4 sm:px-6 pt-4">
          <div
            className={`rounded-xl px-4 py-2.5 text-xs border flex items-center gap-2 ${
              toast.tone === "ok"
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                : "bg-rose-500/10 border-rose-500/30 text-rose-200"
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>{toast.msg}</span>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 py-6">
        {tab === "overview" && (
          <OverviewTab snapshot={snapshot} onNavigate={setTab} />
        )}
        {tab === "opportunities" && (
          <OpportunitiesTab
            opportunities={snapshot.opportunities}
            emergencyStop={snapshot.workspace.emergency_stop}
            onRefresh={refreshSnapshot}
            onNotify={notify}
            onNavigateTasks={() => setTab("tasks")}
          />
        )}
        {tab === "tasks" && (
          <TasksTab
            tasks={snapshot.tasks}
            emergencyStop={snapshot.workspace.emergency_stop}
            onRefresh={refreshSnapshot}
            onNotify={notify}
          />
        )}
        {tab === "submissions" && (
          <SubmissionsTab
            submissions={snapshot.submissions}
            vaultCredentials={snapshot.vaultCredentials}
            emergencyStop={snapshot.workspace.emergency_stop}
            onRefresh={refreshSnapshot}
            onNotify={notify}
            onSyncReceipts={handleSyncReceipts}
            onOpenSettings={() => setTab("settings")}
          />
        )}
        {tab === "payouts" && (
          <PayoutsTab
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNotify={notify}
          />
        )}
        {tab === "settings" && (
          <SettingsTab
            snapshot={snapshot}
            onRefresh={refreshSnapshot}
            onNotify={notify}
          />
        )}
      </main>
    </div>
  );
}
