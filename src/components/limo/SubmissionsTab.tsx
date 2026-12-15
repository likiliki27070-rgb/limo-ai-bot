"use client";

import { useState } from "react";
import type { DashboardSnapshot, VaultCredentialSummary } from "@/types/limo";
import { detectSponsorPayoutProfile } from "@/lib/integrations/sponsor";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  XCircle,
} from "lucide-react";

interface SubmissionsTabProps {
  submissions: DashboardSnapshot["submissions"];
  vaultCredentials?: VaultCredentialSummary[];
  emergencyStop: boolean;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: "ok" | "err") => void;
  onSyncReceipts?: () => Promise<void>;
  onOpenSettings?: () => void;
}

export function SubmissionsTab({
  submissions,
  vaultCredentials = [],
  emergencyStop,
  onRefresh,
  onNotify,
  onSyncReceipts,
  onOpenSettings,
}: SubmissionsTabProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const hasActiveGithubPat = vaultCredentials.some(
    (c) => c.provider_slug === "github" && c.status === "active"
  );
  const [confirmModalSubId, setConfirmModalSubId] = useState<string | null>(null);
  const [officialRef, setOfficialRef] = useState("");
  const [grossAmount, setGrossAmount] = useState("100");
  const [currency, setCurrency] = useState<"USD" | "INR" | "EUR" | "GBP">("USD");

  async function decideSubmission(id: string, decision: "approve" | "reject") {
    setBusyId(id);
    try {
      const res = await fetch(`/api/submissions/${id}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        onNotify(json.error || "Submission action failed", "err");
        return;
      }
      await onRefresh();
      onNotify(
        decision === "approve"
          ? "Submission approved and executed!"
          : "Submission withheld by owner.",
        "ok"
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Action failed", "err");
    } finally {
      setBusyId(null);
    }
  }

  async function recordOfficialReward(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmModalSubId) return;
    setBusyId(confirmModalSubId);
    try {
      const res = await fetch("/api/rewards/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          submission_id: confirmModalSubId,
          official_reference: officialRef,
          gross_amount: Number(grossAmount),
          currency,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        onNotify(json.error || "Reward confirmation failed", "err");
        return;
      }
      setConfirmModalSubId(null);
      setOfficialRef("");
      await onRefresh();
      onNotify("Official reward recorded and credited to available balance.", "ok");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Failed", "err");
    } finally {
      setBusyId(null);
    }
  }

  async function handleSyncClick() {
    if (!onSyncReceipts) return;
    setSyncing(true);
    try {
      await onSyncReceipts();
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs">
          {hasActiveGithubPat ? (
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          )}
          <div>
            <p className="font-semibold text-white">
              Direct Sponsor PR Pipeline (Option A — No RazorpayX Merchant Needed)
            </p>
            <p className="text-slate-400 mt-0.5">
              {hasActiveGithubPat
                ? "GitHub PAT is active in Vault. Approve verified Draft PRs, sync merge status after review, and collect payouts directly on the sponsor platform."
                : "Connect a classic GitHub PAT (public_repo scope) in Vault & Audit to open Draft PRs automatically for GitHub / Algora / Opire bounties."}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!hasActiveGithubPat && (
            <>
              <a
                href="https://github.com/settings/tokens/new?scopes=public_repo&description=LIMO-Platform"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs text-emerald-300 font-medium"
              >
                Create PAT <ExternalLink className="w-3 h-3" />
              </a>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-xs font-medium text-amber-200 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Save in Vault
                </button>
              )}
            </>
          )}
          {onSyncReceipts && (
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncClick}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-medium text-cyan-200 disabled:opacity-40 cursor-pointer"
            >
              {syncing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              Sync PR &amp; Bounty Status
            </button>
          )}
        </div>
      </div>

      {submissions.length === 0 ? (
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-10 text-center text-sm text-slate-400">
          No verified submissions ready yet. Solve &amp; pass tests on a task first — unverified solutions are never queued for submission.
        </div>
      ) : (
        submissions.map((sub) => {
          const isBusy = busyId === sub.id;
          const sponsor = detectSponsorPayoutProfile({
            platformSlug: sub.platform_slug,
            title: sub.opportunity?.title,
            body: sub.opportunity?.problem_statement,
            tags: sub.opportunity?.tags,
            externalUrl: sub.opportunity?.external_url,
            submissionRules:
              (sub.opportunity?.submission_rules as Record<string, unknown> | null) ??
              null,
          });
          return (
            <div
              key={sub.id}
              className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 text-[11px] font-mono uppercase">
                    {sub.platform_slug} · {sub.submission_mode}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                      sub.submission_status === "accepted"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : sub.submission_status === "submitted" ||
                            sub.submission_status === "ready"
                          ? "bg-cyan-500/15 text-cyan-300"
                          : sub.submission_status === "rejected" ||
                              sub.submission_status === "failed"
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-amber-500/15 text-amber-300"
                    }`}
                  >
                    {sub.submission_status}
                  </span>
                  {sub.solution?.test_passed && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-400">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Tests Verified ({sub.solution.verification_hash?.slice(0, 10)})
                    </span>
                  )}
                </div>

                <h4 className="text-base font-semibold text-white">
                  {sub.opportunity?.title || sub.id}
                </h4>

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 font-mono">
                  {sub.external_submission_id && (
                    <span>Receipt ID: {sub.external_submission_id}</span>
                  )}
                  {sub.confirmation_receipt_url && (
                    <a
                      href={sub.confirmation_receipt_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300"
                    >
                      Official Receipt <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  <a
                    href={sponsor.payoutSetupUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300"
                  >
                    Sponsor: {sponsor.sponsorPlatform} ({sponsor.payoutRail}){" "}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
                <p className="text-[11px] text-slate-500">
                  {sponsor.claimInstruction}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {sub.approval_status === "pending_approval" && (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => decideSubmission(sub.id, "reject")}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-slate-900 hover:bg-rose-950/60 border border-slate-700 text-xs text-rose-300 cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Withhold
                    </button>
                    <button
                      type="button"
                      disabled={emergencyStop || isBusy}
                      onClick={() => decideSubmission(sub.id, "approve")}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-semibold text-slate-950 disabled:opacity-40 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      Approve &amp; Submit
                    </button>
                  </>
                )}

                {sub.approval_status === "approved" &&
                  sub.submission_status !== "accepted" && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmModalSubId(sub.id);
                        setGrossAmount(
                          String(
                            Number(sub.opportunity?.reward_amount) > 0
                              ? sub.opportunity?.reward_amount
                              : 100
                          )
                        );
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-medium text-cyan-300 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Record Official Confirmation
                    </button>
                  )}
              </div>
            </div>
          );
        })
      )}

      {confirmModalSubId && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={recordOfficialReward}
            className="w-full max-w-md bg-[#0d131d] border border-slate-700 rounded-2xl p-6 space-y-4 shadow-2xl"
          >
            <h3 className="text-base font-semibold text-white">
              Record Official Reward Confirmation
            </h3>
            <p className="text-xs text-slate-400">
              Enter the official payout confirmation receipt URL or platform bounty reference ID.
            </p>
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Official Confirmation Reference / URL
              </label>
              <input
                type="text"
                required
                value={officialRef}
                onChange={(e) => setOfficialRef(e.target.value)}
                placeholder="https://algora.io/bounties/... or H1-BOUNTY-9241"
                className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-sm text-white focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  Confirmed Amount
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="1"
                  required
                  value={grossAmount}
                  onChange={(e) => setGrossAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-sm text-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  Currency
                </label>
                <select
                  value={currency}
                  onChange={(e) =>
                    setCurrency(e.target.value as "USD" | "INR" | "EUR" | "GBP")
                  }
                  className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-sm text-white focus:outline-none"
                >
                  <option value="USD">USD</option>
                  <option value="INR">INR</option>
                  <option value="EUR">EUR</option>
                  <option value="GBP">GBP</option>
                </select>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmModalSubId(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyId !== null}
                className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 text-xs font-semibold cursor-pointer"
              >
                Confirm &amp; Credit Balance
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
