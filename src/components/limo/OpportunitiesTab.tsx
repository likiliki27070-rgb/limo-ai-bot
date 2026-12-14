"use client";

import { useMemo, useState } from "react";
import type { OpportunityRow } from "@/types/limo";
import {
  ExternalLink,
  Filter,
  Loader2,
  Play,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";

interface OpportunitiesTabProps {
  opportunities: OpportunityRow[];
  emergencyStop: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: "ok" | "err") => void;
  onNavigateTasks: () => void;
}

export function OpportunitiesTab({
  opportunities,
  emergencyStop,
  onRefresh,
  onNotify,
  onNavigateTasks,
}: OpportunitiesTabProps) {
  const [search, setSearch] = useState("");
  const [platformFilter, setPlatformFilter] = useState<string>("all");
  const [eligibilityFilter, setEligibilityFilter] = useState<string>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return opportunities.filter((o) => {
      if (platformFilter !== "all" && o.platform_slug !== platformFilter) {
        return false;
      }
      if (
        eligibilityFilter !== "all" &&
        o.eligibility_status !== eligibilityFilter
      ) {
        return false;
      }
      if (
        q &&
        !o.title.toLowerCase().includes(q) &&
        !o.description.toLowerCase().includes(q) &&
        !o.tags.some((t) => t.toLowerCase().includes(q))
      ) {
        return false;
      }
      return true;
    });
  }, [opportunities, platformFilter, eligibilityFilter, search]);

  async function queueOpportunity(id: string, solveNow: boolean) {
    setBusyId(id);
    try {
      const res = await fetch(`/api/opportunities/${id}/queue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ solveNow }),
      });
      const json = (await res.json()) as { error?: string; task?: { status?: string } };
      if (!res.ok) {
        onNotify(json.error || "Failed to queue opportunity", "err");
        return;
      }
      await onRefresh();
      onNotify(
        solveNow
          ? `Solved & verified task (status: ${json.task?.status || "updated"})`
          : "Queued task into solver pipeline",
        "ok"
      );
      if (solveNow) {
        onNavigateTasks();
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Queue failed", "err");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search opportunities, repositories, tags..."
            className="w-full pl-10 pr-3.5 py-2 rounded-xl bg-[#070a0f] border border-slate-800 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs text-slate-400">
            <Filter className="w-3.5 h-3.5" />
          </div>
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-800 text-xs text-slate-200 focus:outline-none"
          >
            <option value="all">All Platforms</option>
            <option value="github_bounties">GitHub Bounties</option>
            <option value="algora">Algora</option>
            <option value="codeforces">Codeforces</option>
            <option value="hackerone">HackerOne</option>
          </select>

          <select
            value={eligibilityFilter}
            onChange={(e) => setEligibilityFilter(e.target.value)}
            className="px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-800 text-xs text-slate-200 focus:outline-none"
          >
            <option value="all">All Eligibility</option>
            <option value="eligible">Eligible</option>
            <option value="needs_auth">Needs Auth</option>
            <option value="ineligible">Ineligible</option>
            <option value="expired">Expired</option>
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-400">
          No opportunities match your filter. Click <strong className="text-emerald-300">Run Discovery</strong> in the header to pull live opportunities from GitHub, Algora, Codeforces, and HackerOne.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((opp) => {
            const isExpanded = expandedId === opp.id;
            const isBusy = busyId === opp.id;
            const canQueue =
              !emergencyStop &&
              opp.eligibility_status !== "expired" &&
              opp.eligibility_status !== "ineligible";

            return (
              <div
                key={opp.id}
                className="bg-[#0d131d] border border-slate-800 hover:border-slate-700 rounded-2xl p-5 transition"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-2 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-slate-800 text-cyan-300 text-[11px] font-mono uppercase">
                        {opp.platform_slug}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-slate-300 text-[11px] capitalize">
                        {opp.category.replace("_", " ")} · {opp.difficulty}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-medium ${
                          opp.eligibility_status === "eligible"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : opp.eligibility_status === "needs_auth"
                              ? "bg-amber-500/15 text-amber-300"
                              : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {opp.eligibility_status}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 text-[11px] font-mono">
                        Priority {Number(opp.priority_score).toFixed(1)}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-slate-800/80 text-slate-400 text-[11px] font-mono">
                        Status: {opp.status}
                      </span>
                    </div>

                    <div className="flex items-start gap-2">
                      <h4 className="text-base font-semibold text-white">
                        {opp.title}
                      </h4>
                      <a
                        href={opp.external_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-cyan-400 mt-1 shrink-0"
                        title="Open official source"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    </div>

                    <p className="text-xs text-slate-400">{opp.description}</p>
                    {opp.eligibility_notes && (
                      <p className="text-[11px] text-slate-500">
                        {opp.eligibility_notes}
                      </p>
                    )}

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {opp.tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-2 py-0.5 rounded bg-[#070a0f] border border-slate-800 text-[11px] text-slate-400 font-mono"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-row lg:flex-col items-center lg:items-end justify-between gap-3 shrink-0">
                    <div className="text-left lg:text-right">
                      <p className="text-lg font-bold font-mono text-emerald-300">
                        {Number(opp.reward_amount) > 0
                          ? `${opp.reward_currency} ${Number(opp.reward_amount).toLocaleString()}`
                          : "Unpaid / Practice"}
                      </p>
                      <p className="text-[11px] font-mono text-slate-400">
                        {Number(opp.reward_inr_estimate) > 0
                          ? `~₹${Number(opp.reward_inr_estimate).toLocaleString("en-IN")} INR`
                          : `Est. ${opp.estimated_minutes}m`}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedId(isExpanded ? null : opp.id)
                        }
                        className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-300 cursor-pointer"
                      >
                        {isExpanded ? "Hide Spec" : "Read Spec"}
                      </button>

                      <button
                        type="button"
                        disabled={!canQueue || isBusy}
                        onClick={() => queueOpportunity(opp.id, false)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white disabled:opacity-40 cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Queue
                      </button>

                      <button
                        type="button"
                        disabled={!canQueue || isBusy}
                        onClick={() => queueOpportunity(opp.id, true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-slate-950 disabled:opacity-40 cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        Solve &amp; Test
                      </button>
                    </div>
                  </div>
                </div>

                {isExpanded && (
                  <div className="mt-4 pt-4 border-t border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                      <span>Dedupe SHA-256: {opp.dedupe_hash.slice(0, 24)}…</span>
                      <span>External ID: {opp.external_id}</span>
                    </div>
                    <pre className="p-3.5 rounded-xl bg-[#070a0f] border border-slate-800 text-xs text-slate-300 whitespace-pre-wrap overflow-x-auto max-h-72 font-mono">
                      {opp.problem_statement}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
