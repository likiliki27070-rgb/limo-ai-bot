import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database, Json } from "@/types/database";
import type { VaultProviderSlug, WorkspaceRow } from "@/types/limo";
import { DEFAULT_UPI_ID, decryptVaultSecret } from "@/lib/security/vault";

export async function appendAuditLog(
  supabase: SupabaseClient<Database>,
  params: {
    userId: string;
    eventType: string;
    severity?: "info" | "warning" | "critical" | "security";
    entityType: string;
    entityId: string;
    summary: string;
    metadata?: Record<string, unknown>;
    ipAddress?: string | null;
  }
) {
  await supabase.from("limo_audit_logs").insert({
    user_id: params.userId,
    event_type: params.eventType,
    severity: params.severity ?? "info",
    entity_type: params.entityType,
    entity_id: params.entityId,
    summary: params.summary,
    metadata: (params.metadata ?? {}) as Json,
    ip_address: params.ipAddress ?? null,
  });
}

export async function ensureWorkspaceInitialized(
  supabase: SupabaseClient<Database>,
  user: User
): Promise<WorkspaceRow> {
  const { data: existing, error: fetchErr } = await supabase
    .from("limo_workspaces")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  if (fetchErr) {
    throw new Error(`Failed to load workspace: ${fetchErr.message}`);
  }

  let workspace = existing;
  if (!workspace) {
    const displayName =
      (typeof user.user_metadata?.full_name === "string" &&
        user.user_metadata.full_name) ||
      (typeof user.user_metadata?.user_name === "string" &&
        user.user_metadata.user_name) ||
      user.email?.split("@")[0] ||
      "LIMO Operator";

    const { data: created, error: createErr } = await supabase
      .from("limo_workspaces")
      .upsert(
        {
          user_id: user.id,
          display_name: displayName,
          default_upi_vpa: DEFAULT_UPI_ID,
        },
        { onConflict: "user_id" }
      )
      .select("*")
      .single();

    if (createErr || !created) {
      throw new Error(
        `Failed to initialize workspace: ${createErr?.message || "Unknown"}`
      );
    }
    workspace = created;

    await appendAuditLog(supabase, {
      userId: user.id,
      eventType: "workspace.initialized",
      severity: "security",
      entityType: "workspace",
      entityId: workspace.id,
      summary: "Initialized LIMO operator workspace with protected payment settings",
      metadata: { upi_configured: Boolean(DEFAULT_UPI_ID) },
    });
  }

  // Ensure default platforms exist idempotently
  const defaultPlatforms: Database["public"]["Tables"]["limo_platforms"]["Insert"][] =
    [
      {
        user_id: user.id,
        slug: "github_bounties",
        display_name: "GitHub Open Source Bounties",
        category: "Code & Bug Bounties",
        auth_mode: "public_or_token",
        api_base_url: "https://api.github.com",
        enabled: true,
        status: "active",
      },
      {
        user_id: user.id,
        slug: "algora",
        display_name: "Algora Paid OSS Issues",
        category: "Paid GitHub Bounties",
        auth_mode: "public_or_token",
        api_base_url: "https://api.github.com",
        enabled: true,
        status: "active",
      },
      {
        user_id: user.id,
        slug: "codeforces",
        display_name: "Codeforces Algorithmic Arena",
        category: "Algorithmic Challenges",
        auth_mode: "public_read_manual_submit",
        api_base_url: "https://codeforces.com/api",
        enabled: true,
        status: "active",
      },
      {
        user_id: user.id,
        slug: "hackerone",
        display_name: "HackerOne Authorized Scopes",
        category: "Authorized Bug Bounty",
        auth_mode: "api_key_required",
        api_base_url: "https://api.hackerone.com/v1",
        enabled: true,
        status: "needs_credentials",
      },
    ];

  await supabase
    .from("limo_platforms")
    .upsert(defaultPlatforms, { onConflict: "user_id,slug", ignoreDuplicates: true });

  // Ensure optional operator-configured payout UPI account exists idempotently
  if (DEFAULT_UPI_ID) {
    await supabase.from("limo_payout_accounts").upsert(
      {
        user_id: user.id,
        provider: "razorpayx",
        account_type: "vpa",
        upi_vpa: DEFAULT_UPI_ID,
        beneficiary_name: workspace.display_name || "LIMO Beneficiary",
        is_default: true,
        is_verified: true,
      },
      { onConflict: "user_id,upi_vpa", ignoreDuplicates: true }
    );
  }

  return workspace;
}

export async function getDecryptedVaultSecret(
  supabase: SupabaseClient<Database>,
  userId: string,
  providerSlug: VaultProviderSlug
): Promise<{
  secret: string;
  metadata: Record<string, unknown>;
  isSandbox: boolean;
} | null> {
  const { data } = await supabase
    .from("limo_vault_credentials")
    .select("*")
    .eq("user_id", userId)
    .eq("provider_slug", providerSlug)
    .eq("status", "active")
    .maybeSingle();

  if (!data) {
    return null;
  }

  try {
    const secret = decryptVaultSecret(userId, {
      encrypted_secret: data.encrypted_secret,
      iv: data.iv,
      auth_tag: data.auth_tag,
    });
    return {
      secret,
      metadata: (data.metadata as Record<string, unknown>) || {},
      isSandbox: data.is_sandbox,
    };
  } catch {
    return null;
  }
}
