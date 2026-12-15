"use client";

import { useState } from "react";
import type { DashboardSnapshot } from "@/types/limo";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  IndianRupee,
  Loader2,
  Lock,
  Plus,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { maskTransactionId, maskUpiVpa } from "@/lib/security/mask";

interface PayoutsTabProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: "ok" | "err") => void;
}

export function PayoutsTab({ snapshot, onRefresh, onNotify }: PayoutsTabProps) {
  const { metrics, payoutAccounts, payoutTransactions, rewards, workspace, vaultCredentials } =
    snapshot;
  const hasLiveRazorpayX = vaultCredentials.some(
    (c) => c.provider_slug === "razorpayx" && c.status === "active" && !c.is_sandbox
  );
  const liveSettledInr = payoutTransactions
    .filter((tx) => tx.status === "processed" && tx.provider_mode === "live")
    .reduce((acc, tx) => acc + Number(tx.amount_inr), 0);
  const defaultAccount =
    payoutAccounts.find((a) => a.is_default) || payoutAccounts[0];

  const [upiVpa, setUpiVpa] = useState(
    defaultAccount?.upi_vpa || workspace.default_upi_vpa
  );
  const [amountInr, setAmountInr] = useState("");
  const [newVpa, setNewVpa] = useState("");
  const [newBeneficiary, setNewBeneficiary] = useState(workspace.display_name);
  const [confirmVpaByTx, setConfirmVpaByTx] = useState<Record<string, string>>({});
  const [showSensitiveIds, setShowSensitiveIds] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  async function initiatePayout(e: React.FormEvent) {
    e.preventDefault();
    setBusy("initiate");
    try {
      const res = await fetch("/api/payouts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upi_vpa: upiVpa,
          amount_inr: Number(amountInr),
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        onNotify(json.error || "Failed to initiate UPI payout", "err");
        return;
      }
      setAmountInr("");
      await onRefresh();
      onNotify(
        `Payout initiated to ${maskUpiVpa(upiVpa)}. Owner authorization required below.`,
        "ok"
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Payout failed", "err");
    } finally {
      setBusy(null);
    }
  }

  async function authorizePayout(txId: string, expectedVpa: string, decision: "approve" | "cancel") {
    setBusy(txId);
    try {
      const confirmVpa = confirmVpaByTx[txId] ?? expectedVpa;
      const res = await fetch(`/api/payouts/${txId}/authorize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          confirm_upi_vpa: confirmVpa,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        transaction?: { status?: string; utr_reference?: string | null; provider_mode?: string };
      };
      if (!res.ok) {
        onNotify(json.error || "Authorization failed", "err");
        return;
      }
      await onRefresh();
      onNotify(
        decision === "approve"
          ? `Payout ${json.transaction?.status} (${json.transaction?.provider_mode}) · Ref: ${
              json.transaction?.utr_reference
                ? maskTransactionId(json.transaction.utr_reference)
                : "queued"
            }`
          : "Payout cancelled by owner.",
        "ok"
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Authorization error", "err");
    } finally {
      setBusy(null);
    }
  }

  async function linkUpiAccount(e: React.FormEvent) {
    e.preventDefault();
    setBusy("link-vpa");
    try {
      const res = await fetch("/api/payouts/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          upi_vpa: newVpa,
          beneficiary_name: newBeneficiary,
          set_default: true,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        onNotify(json.error || "Failed to link UPI ID", "err");
        return;
      }
      setUpiVpa(newVpa.trim().toLowerCase());
      setNewVpa("");
      await onRefresh();
      onNotify("Authorized UPI account linked and set as default.", "ok");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Link failed", "err");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {!hasLiveRazorpayX && (
        <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 px-4 py-3 text-xs text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold text-amber-100">
              Sandbox Simulation Mode (No Real Bank Transfer)
            </p>
            <p className="text-amber-200/90 mt-0.5">
              Live RazorpayX business payout credentials (<code>rzp_live_...</code> Key ID, Key Secret &amp; funded Source Account #) are not configured in{" "}
              <strong>Settings → Credential Vault</strong>. Payouts processed here execute as simulated{" "}
              <code>sandbox</code> records only and will not credit real INR to your UPI bank account until live funded RazorpayX keys are connected (or a bounty sponsor pays your merged PR/report directly).
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-4">
          <p className="text-xs text-slate-400">Available Approved Balance</p>
          <p className="text-2xl font-bold font-mono text-emerald-300 mt-1.5">
            ₹{metrics.availableBalanceInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </p>
        </div>
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-4">
          <p className="text-xs text-slate-400">Total Confirmed Earnings</p>
          <p className="text-2xl font-bold font-mono text-white mt-1.5">
            ₹{metrics.confirmedRewardsInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </p>
        </div>
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-4">
          <p className="text-xs text-slate-400">Pending Payouts</p>
          <p className="text-2xl font-bold font-mono text-amber-300 mt-1.5">
            ₹{metrics.pendingPaymentsInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </p>
        </div>
        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-4">
          <p className="text-xs text-slate-400">Completed UPI Payouts</p>
          <p className="text-2xl font-bold font-mono text-cyan-300 mt-1.5">
            ₹{metrics.completedPaymentsInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </p>
          <p className="text-[11px] font-mono text-slate-500 mt-1">
            Live bank: ₹{liveSettledInr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={initiatePayout}
          className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <IndianRupee className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                Withdraw to Authorized UPI ID
              </h3>
            </div>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
              RazorpayX UPI
            </span>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Destination UPI VPA
            </label>
            <select
              value={upiVpa}
              onChange={(e) => setUpiVpa(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-700 text-sm font-mono text-white focus:outline-none"
            >
              {payoutAccounts.map((acc) => (
                <option key={acc.id} value={acc.upi_vpa}>
                  {showSensitiveIds ? acc.upi_vpa : "••••••••"} ({acc.beneficiary_name})
                  {acc.is_default ? " · Default" : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Withdrawal Amount (INR)
            </label>
            <input
              type="number"
              min="1"
              step="0.01"
              required
              value={amountInr}
              onChange={(e) => setAmountInr(e.target.value)}
              placeholder={`Max ₹${metrics.availableBalanceInr.toFixed(2)}`}
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-700 text-sm font-mono text-white focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={
              workspace.emergency_stop ||
              busy === "initiate" ||
              metrics.availableBalanceInr < 1
            }
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs disabled:opacity-40 cursor-pointer"
          >
            {busy === "initiate" ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            Initiate Owner-Authorized UPI Transfer
          </button>

          <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            Requires explicit owner confirmation before RazorpayX dispatch. Live bank settlements require funded RazorpayX keys in Vault; otherwise transfers execute in Sandbox verification mode.
          </p>
        </form>

        <form
          onSubmit={linkUpiAccount}
          className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Wallet className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-semibold text-white">
                Authorized UPI Accounts
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowSensitiveIds((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer"
            >
              {showSensitiveIds ? (
                <>
                  <EyeOff className="w-3.5 h-3.5" />
                  Hide IDs
                </>
              ) : (
                <>
                  <Eye className="w-3.5 h-3.5" />
                  Reveal IDs
                </>
              )}
            </button>
          </div>

          <div className="space-y-2">
            {payoutAccounts.map((acc) => (
              <div
                key={acc.id}
                className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-800 text-xs"
              >
                <div>
                  <p className="font-mono font-semibold text-white">
                    {showSensitiveIds ? acc.upi_vpa : "••••••••"}
                  </p>
                  <p className="text-slate-400">
                    {acc.beneficiary_name} · {acc.provider}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {acc.is_default ? "Default VPA" : "Verified"}
                </span>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              value={newVpa}
              onChange={(e) => setNewVpa(e.target.value)}
              placeholder="new-id@oksbi"
              className="px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs font-mono text-white focus:outline-none"
            />
            <input
              type="text"
              required
              value={newBeneficiary}
              onChange={(e) => setNewBeneficiary(e.target.value)}
              placeholder="Beneficiary Name"
              className="px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs text-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={busy === "link-vpa"}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add &amp; Set Default UPI VPA
          </button>
        </form>
      </div>

      <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white">
          UPI Payout Transactions &amp; Owner Approvals
        </h3>
        {payoutTransactions.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">
            No UPI payout transactions recorded yet.
          </p>
        ) : (
          <div className="space-y-3">
            {payoutTransactions.map((tx) => (
              <div
                key={tx.id}
                className="rounded-xl bg-[#070a0f] border border-slate-800 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-bold text-white text-sm">
                      ₹{Number(tx.amount_inr).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </span>
                    <span className="font-mono text-cyan-300">
                      → {showSensitiveIds ? tx.upi_vpa : "••••••••"}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded uppercase text-[10px] font-mono ${
                        tx.provider_mode === "live"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {tx.provider_mode === "live"
                        ? "live bank"
                        : "sandbox (simulated)"}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                        tx.status === "processed"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : tx.status === "failed" || tx.status === "reversed"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-amber-500/15 text-amber-300"
                      }`}
                    >
                      {tx.status}
                    </span>
                  </div>
                  {showSensitiveIds ? (
                    <p className="font-mono text-slate-400">
                      Payout ID: {tx.provider_payout_id || "pending"} · UTR:{" "}
                      {tx.utr_reference || "awaiting settlement"} · Idempotency:{" "}
                      {tx.idempotency_key}
                    </p>
                  ) : (
                    <p className="font-mono text-slate-500">
                      UPI &amp; Transaction IDs hidden (click Reveal IDs to inspect)
                    </p>
                  )}
                  {tx.failure_reason && (
                    <p className="text-rose-300">{tx.failure_reason}</p>
                  )}
                </div>

                {tx.approval_status === "pending_owner_approval" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type={showSensitiveIds ? "text" : "password"}
                      value={confirmVpaByTx[tx.id] ?? tx.upi_vpa}
                      onChange={(e) =>
                        setConfirmVpaByTx((prev) => ({
                          ...prev,
                          [tx.id]: e.target.value,
                        }))
                      }
                      aria-label="Confirm destination UPI VPA"
                      className="px-2.5 py-1.5 rounded-lg bg-[#0d131d] border border-slate-700 font-mono text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={busy === tx.id}
                      onClick={() => authorizePayout(tx.id, tx.upi_vpa, "cancel")}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={workspace.emergency_stop || busy === tx.id}
                      onClick={() => authorizePayout(tx.id, tx.upi_vpa, "approve")}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Authorize &amp; Send
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white">
          Official Confirmed Rewards Ledger
        </h3>
        {rewards.length === 0 ? (
          <p className="text-xs text-slate-500 py-4">
            No confirmed rewards recorded yet. Rewards appear automatically when PRs/bounties are officially confirmed.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="pb-2">Platform</th>
                  <th className="pb-2">Official Reference</th>
                  <th className="pb-2">Status</th>
                  <th className="pb-2 text-right">Gross</th>
                  <th className="pb-2 text-right">INR Equivalent</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {rewards.map((rew) => (
                  <tr key={rew.id}>
                    <td className="py-2.5 font-mono text-cyan-300">
                      {rew.platform_slug}
                    </td>
                    <td className="py-2.5 font-mono text-slate-300">
                      {rew.official_reference || "Pending"}
                    </td>
                    <td className="py-2.5 text-emerald-300">{rew.status}</td>
                    <td className="py-2.5 text-right font-mono text-slate-200">
                      {rew.currency} {Number(rew.gross_amount).toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right font-mono font-semibold text-white">
                      ₹{Number(rew.inr_equivalent).toLocaleString("en-IN", { minimumFractionDigits: 2 })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
