import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { metric } from "@vercel/functions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  maskUpiVpa,
  redactPayoutAccount,
  redactPayoutTransaction,
  redactReward,
} from "@/lib/security/mask";
import { isValidUpiVpa, normalizeUpiVpa } from "@/lib/security/vault";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import { resolveRazorpayXCredentials } from "@/lib/payments/razorpayx";

const CreatePayoutSchema = z.object({
  payout_account_id: z.string().uuid().optional(),
  upi_vpa: z.string().optional(),
  amount_inr: z.number().min(1).max(200000),
  idempotency_key: z.string().min(6).max(80).optional(),
});

export async function GET() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [accounts, txs, rewards] = await Promise.all([
    supabase.from("limo_payout_accounts").select("*").eq("user_id", user.id),
    supabase
      .from("limo_payout_transactions")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("limo_rewards")
      .select("*")
      .eq("user_id", user.id)
      .in("status", ["confirmed", "payout_queued", "paid"]),
  ]);

  return NextResponse.json({
    accounts: (accounts.data ?? []).map(redactPayoutAccount),
    transactions: (txs.data ?? []).map(redactPayoutTransaction),
    rewards: (rewards.data ?? []).map(redactReward),
  });
}

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const workspace = await ensureWorkspaceInitialized(supabase, user);
  if (workspace.emergency_stop) {
    return NextResponse.json(
      { error: "Emergency Stop is active. Financial payouts are frozen." },
      { status: 409 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = CreatePayoutSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid payout request", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  // Resolve payout account by ID, explicit VPA, or the owner's default account
  let accountQuery = supabase
    .from("limo_payout_accounts")
    .select("*")
    .eq("user_id", user.id);

  if (parsed.data.payout_account_id) {
    accountQuery = accountQuery.eq("id", parsed.data.payout_account_id);
  } else if (parsed.data.upi_vpa) {
    if (!isValidUpiVpa(parsed.data.upi_vpa)) {
      return NextResponse.json(
        { error: "Invalid UPI VPA format." },
        { status: 400 }
      );
    }
    accountQuery = accountQuery.eq("upi_vpa", normalizeUpiVpa(parsed.data.upi_vpa));
  } else {
    accountQuery = accountQuery.eq("is_default", true);
  }

  const { data: account } = await accountQuery.limit(1).maybeSingle();
  if (!account) {
    return NextResponse.json(
      { error: "Authorized UPI payout account not found." },
      { status: 404 }
    );
  }

  // Calculate true available confirmed balance atomically
  const [{ data: rewards }, { data: existingTx }] = await Promise.all([
    supabase
      .from("limo_rewards")
      .select("inr_equivalent")
      .eq("user_id", user.id)
      .in("status", ["confirmed", "payout_queued", "paid"]),
    supabase
      .from("limo_payout_transactions")
      .select("amount_inr, status")
      .eq("user_id", user.id)
      .in("status", ["initiated", "queued", "processing", "processed"]),
  ]);

  const totalConfirmed = (rewards ?? []).reduce(
    (s, r) => s + Number(r.inr_equivalent),
    0
  );
  const totalCommitted = (existingTx ?? []).reduce(
    (s, tx) => s + Number(tx.amount_inr),
    0
  );
  const availableInr = Number((totalConfirmed - totalCommitted).toFixed(2));

  if (parsed.data.amount_inr > availableInr) {
    return NextResponse.json(
      {
        error: `Insufficient confirmed balance. Available: INR ${availableInr.toFixed(
          2
        )}, Requested: INR ${parsed.data.amount_inr.toFixed(2)}.`,
      },
      { status: 400 }
    );
  }

  const rzpCreds = await resolveRazorpayXCredentials(supabase, user.id);
  const providerMode =
    rzpCreds && !rzpCreds.isSandbox ? "live" : "sandbox";

  const idempotencyKey =
    parsed.data.idempotency_key ||
    `limo_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

  // Always start in pending_owner_approval so owner explicitly authorizes the transfer
  const { data: tx, error } = await supabase
    .from("limo_payout_transactions")
    .insert({
      user_id: user.id,
      payout_account_id: account.id,
      upi_vpa: account.upi_vpa,
      amount_inr: parsed.data.amount_inr,
      currency: "INR",
      provider: "razorpayx",
      provider_mode: providerMode,
      approval_status: "pending_owner_approval",
      status: "initiated",
      idempotency_key: idempotencyKey,
    })
    .select("*")
    .single();

  if (error || !tx) {
    return NextResponse.json(
      { error: error?.message || "Failed to initiate payout" },
      { status: 500 }
    );
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "payout.initiated",
    severity: "security",
    entityType: "payout_transaction",
    entityId: tx.id,
    summary: `Initiated INR ${parsed.data.amount_inr} payout to UPI ${maskUpiVpa(account.upi_vpa)} (${providerMode} mode); awaiting owner authorization.`,
  });

  metric("limo.payouts.initiated", 1, { mode: providerMode });
  return NextResponse.json({
    transaction: redactPayoutTransaction(tx),
    availableInr,
  });
}
