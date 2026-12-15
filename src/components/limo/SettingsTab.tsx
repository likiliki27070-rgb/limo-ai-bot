"use client";

import { useState } from "react";
import type { DashboardSnapshot, VaultProviderSlug } from "@/types/limo";
import {
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Save,
  Shield,
  Sliders,
  Trash2,
} from "lucide-react";
import { redactUpiAndTxIds } from "@/lib/security/mask";

interface SettingsTabProps {
  snapshot: DashboardSnapshot;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, tone?: "ok" | "err") => void;
}

export function SettingsTab({ snapshot, onRefresh, onNotify }: SettingsTabProps) {
  const { workspace, platforms, vaultCredentials, auditLogs } = snapshot;

  const [providerSlug, setProviderSlug] = useState<VaultProviderSlug>("github");
  const [label, setLabel] = useState("Primary Operator Credential");
  const [secret, setSecret] = useState("");
  const [metaKeyId, setMetaKeyId] = useState("");
  const [metaAccountNo, setMetaAccountNo] = useState("");
  const [metaUsername, setMetaUsername] = useState("");
  const [isSandbox, setIsSandbox] = useState(false);

  const [defaultUpi, setDefaultUpi] = useState(workspace.default_upi_vpa);
  const [showDefaultUpi, setShowDefaultUpi] = useState(false);
  const [aiModel, setAiModel] = useState(workspace.preferred_ai_model);
  const [autoDiscover, setAutoDiscover] = useState(workspace.auto_discover_enabled);
  const [autoSolve, setAutoSolve] = useState(workspace.auto_solve_enabled);
  const [reqSubApproval, setReqSubApproval] = useState(
    workspace.require_submission_approval
  );
  const [reqPayApproval, setReqPayApproval] = useState(
    workspace.require_payout_approval
  );
  const [saving, setSaving] = useState<string | null>(null);

  async function saveVaultCredential(e: React.FormEvent) {
    e.preventDefault();
    setSaving("vault");
    try {
      const metadata: Record<string, unknown> = {};
      if (providerSlug === "razorpayx") {
        metadata.key_id = metaKeyId;
        metadata.account_number = metaAccountNo;
      }
      if (providerSlug === "hackerone") {
        metadata.username = metaUsername;
      }

      const res = await fetch("/api/vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider_slug: providerSlug,
          label,
          secret,
          is_sandbox: isSandbox,
          metadata,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        verification?: { verified: boolean; details: string };
      };
      if (!res.ok) {
        onNotify(json.error || "Failed to save vault secret", "err");
        return;
      }
      setSecret("");
      await onRefresh();
      onNotify(
        json.verification?.details || "Encrypted credential stored in Vault.",
        json.verification?.verified ? "ok" : "err"
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "Vault save failed", "err");
    } finally {
      setSaving(null);
    }
  }

  async function revokeVaultCredential(provider: string) {
    setSaving(`del-${provider}`);
    try {
      await fetch(`/api/vault?provider=${encodeURIComponent(provider)}`, {
        method: "DELETE",
      });
      await onRefresh();
      onNotify(`Revoked ${provider} credential.`, "ok");
    } finally {
      setSaving(null);
    }
  }

  async function togglePlatform(slug: string, enabled: boolean) {
    setSaving(`plat-${slug}`);
    try {
      await fetch("/api/platforms", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, enabled }),
      });
      await onRefresh();
    } finally {
      setSaving(null);
    }
  }

  async function saveWorkspaceSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving("ws");
    try {
      const res = await fetch("/api/workspace", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          default_upi_vpa: defaultUpi,
          preferred_ai_model: aiModel,
          auto_discover_enabled: autoDiscover,
          auto_solve_enabled: autoSolve,
          require_submission_approval: reqSubApproval,
          require_payout_approval: reqPayApproval,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        onNotify(json.error || "Failed to update preferences", "err");
        return;
      }
      await onRefresh();
      onNotify("Workspace security & automation policies saved.", "ok");
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={saveVaultCredential}
          className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-emerald-400" />
              <h3 className="text-sm font-semibold text-white">
                AES-256-GCM Encrypted Credential Vault
              </h3>
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Never stored in plain text
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Provider
              </label>
              <select
                value={providerSlug}
                onChange={(e) =>
                  setProviderSlug(e.target.value as VaultProviderSlug)
                }
                className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs text-white focus:outline-none"
              >
                <option value="google_ai">Google Gemini API Key (Direct / Free tier)</option>
                <option value="openai">OpenAI API Key (Direct)</option>
                <option value="ai_gateway">Vercel AI Gateway Key</option>
                <option value="github">GitHub PAT (PR Submissions)</option>
                <option value="hackerone">HackerOne API Token</option>
                <option value="razorpayx">RazorpayX Key Secret (UPI)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">Label</label>
              <input
                type="text"
                required
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs text-white focus:outline-none"
              />
            </div>
          </div>

          {providerSlug === "hackerone" && (
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                HackerOne API Identifier / Username
              </label>
              <input
                type="text"
                required
                value={metaUsername}
                onChange={(e) => setMetaUsername(e.target.value)}
                placeholder="your-h1-api-identifier"
                className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs text-white focus:outline-none"
              />
            </div>
          )}

          {providerSlug === "razorpayx" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  RazorpayX Key ID
                </label>
                <input
                  type="text"
                  required
                  value={metaKeyId}
                  onChange={(e) => setMetaKeyId(e.target.value)}
                  placeholder="rzp_live_... or rzp_test_..."
                  className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs font-mono text-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-300 mb-1">
                  RazorpayX Source Account #
                </label>
                <input
                  type="text"
                  required
                  value={metaAccountNo}
                  onChange={(e) => setMetaAccountNo(e.target.value)}
                  placeholder="23232300..."
                  className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs font-mono text-white focus:outline-none"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              API Token / Secret
            </label>
            <input
              type="password"
              required
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder="Paste token or secret (encrypted before DB write)"
              className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs font-mono text-white focus:outline-none"
            />
            {providerSlug === "github" && (
              <p className="text-[11px] text-slate-400 mt-1.5">
                Create a classic GitHub PAT with{" "}
                <code className="text-cyan-300">public_repo</code> scope at{" "}
                <a
                  href="https://github.com/settings/tokens/new?scopes=public_repo&description=LIMO-Platform"
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-400 underline"
                >
                  github.com/settings/tokens
                </a>{" "}
                to fork repos and submit Draft PRs for paid bounties.
              </p>
            )}
            {providerSlug === "google_ai" && (
              <p className="text-[11px] text-slate-400 mt-1.5">
                Get a free Gemini API key from{" "}
                <a
                  href="https://aistudio.google.com/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-400 underline"
                >
                  Google AI Studio
                </a>{" "}
                — bypasses the Vercel AI Gateway credit-card requirement.
              </p>
            )}
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isSandbox}
              onChange={(e) => setIsSandbox(e.target.checked)}
              className="rounded border-slate-700 bg-[#070a0f]"
            />
            Sandbox / Test-mode credential
          </label>

          <button
            type="submit"
            disabled={saving === "vault"}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            {saving === "vault" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            Encrypt, Verify &amp; Store
          </button>

          {vaultCredentials.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-2">
              {vaultCredentials.map((cred) => (
                <div
                  key={cred.id}
                  className="flex items-center justify-between px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-800 text-xs"
                >
                  <div>
                    <span className="font-mono font-semibold text-white">
                      {cred.provider_slug}
                    </span>
                    <span className="text-slate-400 ml-2 font-mono">
                      {cred.key_hint}
                    </span>
                    <span
                      className={`ml-2 px-1.5 py-0.5 rounded text-[10px] ${
                        cred.status === "active"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {cred.status}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => revokeVaultCredential(cred.provider_slug)}
                    className="text-slate-500 hover:text-rose-400 cursor-pointer"
                    title="Revoke credential"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </form>

        <form
          onSubmit={saveWorkspaceSettings}
          className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Sliders className="w-4 h-4 text-cyan-400" />
            <h3 className="text-sm font-semibold text-white">
              Automation Guardrails &amp; Payout Policies
            </h3>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Default UPI VPA Destination
            </label>
            <div className="flex items-center gap-2">
              <input
                type={showDefaultUpi ? "text" : "password"}
                required
                value={defaultUpi}
                onChange={(e) => setDefaultUpi(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs font-mono text-white focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowDefaultUpi((prev) => !prev)}
                className="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer shrink-0"
                title={showDefaultUpi ? "Hide UPI ID" : "Reveal UPI ID"}
              >
                {showDefaultUpi ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              AI Solver Model (Direct Provider or AI Gateway)
            </label>
            <select
              value={aiModel}
              onChange={(e) => setAiModel(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-700 text-xs font-mono text-white focus:outline-none"
            >
              <option value="google/gemini-3.5-flash-lite">google/gemini-3.5-flash-lite</option>
              <option value="google/gemini-3.5-flash">google/gemini-3.5-flash</option>
              <option value="google/gemini-3.8-flash">google/gemini-3.8-flash</option>
              <option value="google/gemini-3-flash">google/gemini-3-flash (auto-maps to gemini-3.5-flash-lite)</option>
              <option value="openai/gpt-4.1-mini">openai/gpt-4.1-mini</option>
              <option value="anthropic/claude-sonnet-4.6">anthropic/claude-sonnet-4.6</option>
            </select>
          </div>

          <div className="space-y-2.5 text-xs text-slate-300">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoDiscover}
                onChange={(e) => setAutoDiscover(e.target.checked)}
              />
              Enable scheduled 15-minute opportunity discovery
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSolve}
                onChange={(e) => setAutoSolve(e.target.checked)}
              />
              Auto-run solver queue on scheduled cycles
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={reqSubApproval}
                onChange={(e) => setReqSubApproval(e.target.checked)}
              />
              Require human approval before external PR/report submissions
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={reqPayApproval}
                onChange={(e) => setReqPayApproval(e.target.checked)}
              />
              Require owner authorization for every UPI financial transfer
            </label>
          </div>

          <button
            type="submit"
            disabled={saving === "ws"}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-xs cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            Save Policies
          </button>

          <div className="pt-3 border-t border-slate-800 space-y-2">
            <p className="text-xs font-medium text-slate-300">
              Platform Discovery Connectors
            </p>
            {platforms.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between px-3 py-2 rounded-xl bg-[#070a0f] border border-slate-800 text-xs"
              >
                <div>
                  <p className="text-white font-medium">{p.display_name}</p>
                  <p className="text-[11px] font-mono text-slate-500">
                    {p.api_base_url} · {p.status}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => togglePlatform(p.slug, !p.enabled)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer ${
                    p.enabled
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {p.enabled ? "Enabled" : "Paused"}
                </button>
              </div>
            ))}
          </div>
        </form>
      </div>

      <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-5">
        <div className="flex items-center gap-2 mb-4">
          <Shield className="w-4 h-4 text-emerald-400" />
          <h3 className="text-sm font-semibold text-white">
            Immutable Security &amp; Operations Audit Logs
          </h3>
        </div>
        <div className="overflow-x-auto max-h-96">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="pb-2">Timestamp</th>
                <th className="pb-2">Severity</th>
                <th className="pb-2">Event</th>
                <th className="pb-2">Summary</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-2 font-mono text-slate-500 whitespace-nowrap pr-4">
                    {new Date(log.created_at).toLocaleString()}
                  </td>
                  <td className="py-2 pr-4">
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-[10px] uppercase">
                      {log.severity}
                    </span>
                  </td>
                  <td className="py-2 font-mono text-cyan-300 pr-4">
                    {log.event_type}
                  </td>
                  <td className="py-2 text-slate-200">
                    {showDefaultUpi ? log.summary : redactUpiAndTxIds(log.summary)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
