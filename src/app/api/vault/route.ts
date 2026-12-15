import { NextResponse } from "next/server";
import { z } from "zod";
import { metric } from "@vercel/functions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { encryptVaultSecret } from "@/lib/security/vault";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import type { Json } from "@/types/database";

const VaultProviderEnum = z.enum([
  "github",
  "hackerone",
  "razorpayx",
  "ai_gateway",
  "google_ai",
  "openai",
]);

const SaveVaultSchema = z.object({
  provider_slug: VaultProviderEnum,
  label: z.string().min(2).max(80),
  secret: z.string().min(6).max(4096),
  is_sandbox: z.boolean().optional().default(false),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

async function verifyProviderCredential(
  provider: z.infer<typeof SaveVaultSchema>["provider_slug"],
  secret: string,
  metadata: Record<string, unknown>
): Promise<{ verified: boolean; details: string }> {
  try {
    if (provider === "github") {
      const res = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${secret}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "LIMO-Platform/1.0",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { verified: false, details: `GitHub returned HTTP ${res.status}` };
      }
      const oauthScopes = res.headers.get("x-oauth-scopes");
      if (oauthScopes !== null) {
        const scopes = oauthScopes
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (!scopes.includes("repo") && !scopes.includes("public_repo")) {
          return {
            verified: false,
            details:
              "GitHub PAT authenticated, but lacks required 'public_repo' (or 'repo') scope to fork and open PRs.",
          };
        }
      }
      const userJson = (await res.json()) as { login?: string };
      return {
        verified: true,
        details: `Verified GitHub account @${userJson.login || "authenticated"}`,
      };
    }

    if (provider === "hackerone") {
      const username = String(metadata.username || "").trim();
      if (!username) {
        return { verified: false, details: "HackerOne username is required in metadata." };
      }
      const auth = Buffer.from(`${username}:${secret}`, "utf8").toString("base64");
      const res = await fetch("https://api.hackerone.com/v1/hackers/programs?page[size]=1", {
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { verified: false, details: `HackerOne returned HTTP ${res.status}` };
      }
      return { verified: true, details: `Verified HackerOne API token for ${username}` };
    }

    if (provider === "razorpayx") {
      const keyId = String(metadata.key_id || "").trim();
      if (!keyId) {
        return { verified: false, details: "RazorpayX Key ID is required." };
      }
      const auth = Buffer.from(`${keyId}:${secret}`, "utf8").toString("base64");
      const res = await fetch("https://api.razorpay.com/v1/contacts?count=1", {
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return { verified: false, details: `RazorpayX returned HTTP ${res.status}` };
      }
      return { verified: true, details: `Verified RazorpayX key ${keyId}` };
    }

    if (provider === "ai_gateway") {
      const res = await fetch("https://ai-gateway.vercel.sh/v1/models", {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(8000),
      });
      return {
        verified: res.ok,
        details: res.ok
          ? "Verified Vercel AI Gateway API key"
          : `AI Gateway returned HTTP ${res.status}`,
      };
    }

    if (provider === "google_ai") {
      const res = await fetch(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
        {
          headers: { "x-goog-api-key": secret },
          signal: AbortSignal.timeout(8000),
        }
      );
      return {
        verified: res.ok,
        details: res.ok
          ? "Verified Google Gemini API key (direct, no Vercel card needed)"
          : `Google AI returned HTTP ${res.status}`,
      };
    }

    if (provider === "openai") {
      const res = await fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(8000),
      });
      return {
        verified: res.ok,
        details: res.ok
          ? "Verified OpenAI API key"
          : `OpenAI returned HTTP ${res.status}`,
      };
    }

    return { verified: true, details: "Encrypted and stored in vault" };
  } catch (err) {
    return {
      verified: false,
      details: err instanceof Error ? err.message : "Verification request failed",
    };
  }
}

export async function GET() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data, error } = await supabase
    .from("limo_vault_credentials")
    .select(
      "id, provider_slug, label, key_hint, metadata, is_sandbox, status, last_verified_at, updated_at"
    )
    .eq("user_id", user.id)
    .order("updated_at", { ascending: false });

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ credentials: data ?? [] });
}

export async function POST(request: Request) {
  const startedAt = performance.now();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureWorkspaceInitialized(supabase, user);

  const body = await request.json().catch(() => null);
  const parsed = SaveVaultSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid vault credential payload", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const { provider_slug, label, secret, is_sandbox, metadata } = parsed.data;
  const encrypted = encryptVaultSecret(user.id, secret);

  const verification = await verifyProviderCredential(
    provider_slug,
    secret,
    metadata
  );

  const { data: saved, error } = await supabase
    .from("limo_vault_credentials")
    .upsert(
      {
        user_id: user.id,
        provider_slug,
        label,
        encrypted_secret: encrypted.encryptedSecret,
        iv: encrypted.iv,
        auth_tag: encrypted.authTag,
        key_hint: encrypted.keyHint,
        metadata: metadata as Json,
        is_sandbox,
        status: verification.verified ? "active" : "invalid",
        last_verified_at: verification.verified ? new Date().toISOString() : null,
      },
      { onConflict: "user_id,provider_slug" }
    )
    .select(
      "id, provider_slug, label, key_hint, metadata, is_sandbox, status, last_verified_at, updated_at"
    )
    .single();

  if (error || !saved) {
    metric("limo.vault.save", 1, { outcome: "error", provider: provider_slug });
    return NextResponse.json(
      { error: error?.message || "Failed to store credential" },
      { status: 500 }
    );
  }

  // Update matching platform status if HackerOne credentials were stored
  if (provider_slug === "hackerone") {
    await supabase
      .from("limo_platforms")
      .update({
        status: verification.verified ? "active" : "error",
        last_error: verification.verified ? null : verification.details,
      })
      .eq("user_id", user.id)
      .eq("slug", "hackerone");
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "vault.credential_saved",
    severity: "security",
    entityType: "vault_credential",
    entityId: saved.id,
    summary: `Stored encrypted ${provider_slug} credential (${encrypted.keyHint}): ${verification.details}`,
    metadata: {
      provider_slug,
      verified: verification.verified,
      is_sandbox,
    },
  });

  metric("limo.vault.save", 1, {
    outcome: verification.verified ? "verified" : "unverified",
    provider: provider_slug,
  });
  metric("limo.vault.duration_ms", performance.now() - startedAt);

  return NextResponse.json({
    credential: saved,
    verification,
  });
}

export async function DELETE(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const parsedProvider = VaultProviderEnum.safeParse(searchParams.get("provider"));
  if (!parsedProvider.success) {
    return NextResponse.json({ error: "Invalid or missing provider query parameter" }, { status: 400 });
  }
  const provider = parsedProvider.data;

  const { error } = await supabase
    .from("limo_vault_credentials")
    .delete()
    .eq("user_id", user.id)
    .eq("provider_slug", provider);

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "vault.credential_revoked",
    severity: "security",
    entityType: "vault_credential",
    entityId: provider,
    summary: `Deleted encrypted credential for ${provider}`,
  });

  return NextResponse.json({ ok: true });
}
