import { NextResponse } from "next/server";
import { z } from "zod";
import { metric } from "@vercel/functions";
import {
  maskTransactionId,
  maskUpiVpa,
  redactPayoutTransaction,
} from "@/lib/security/mask";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import {
  ensureRazorpayXVpaFundAccount,
  executeRazorpayXUpiPayout,
  resolveRazorpayXCredentials,
} from "@/lib/payments/razorpayx";
import type { Json } from "@/types/database";

const AuthorizeSchema = z.object({
  decision: z.enum(["approve", "cancel"]),
  confirm_upi_vpa: z.string().min(4).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const startedAt = performance.now();
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: txId } = await context.params;
  const workspace = await ensureWorkspaceInitialized(supabase, user);

  const body = await request.json().catch(() => null);
  const parsed = AuthorizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid authorization request", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const { data: tx, error: txErr } = await supabase
    .from("limo_payout_transactions")
    .select("*")
    .eq("id", txId)
    .eq("user_id", user.id)
    .single();

  if (txErr || !tx) {
    return NextResponse.json({ error: "Payout transaction not found" }, { status: 404 });
  }

  if (tx.approval_status !== "pending_owner_approval") {
    return NextResponse.json(
      { error: `Transaction already ${tx.approval_status}.` },
      { status: 409 }
    );
  }

  if (parsed.data.decision === "cancel") {
    const { data: cancelled } = await supabase
      .from("limo_payout_transactions")
      .update({
        approval_status: "cancelled",
        status: "failed",
        failure_reason: "Cancelled by account owner",
      })
      .eq("id", tx.id)
      .select("*")
      .single();

    await appendAuditLog(supabase, {
      userId: user.id,
      eventType: "payout.cancelled",
      severity: "info",
      entityType: "payout_transaction",
      entityId: tx.id,
      summary: `Owner cancelled payout ${tx.id} to ${maskUpiVpa(tx.upi_vpa)}`,
    });

    return NextResponse.json({
      transaction: cancelled ? redactPayoutTransaction(cancelled) : null,
    });
  }

  if (workspace.emergency_stop) {
    return NextResponse.json(
      { error: "Emergency Stop is active. Financial authorization blocked." },
      { status: 409 }
    );
  }

  const confirmationInput = (parsed.data.confirm_upi_vpa ?? "").trim();
  const matchesStoredVpa =
    confirmationInput.toLowerCase() === tx.upi_vpa.trim().toLowerCase();
  const explicitKeywordConfirm = confirmationInput.toUpperCase() === "AUTHORIZE";

  if (!matchesStoredVpa && !explicitKeywordConfirm) {
    return NextResponse.json(
      {
        error:
          "Authorization confirmation failed. Re-enter your authorized UPI VPA or type AUTHORIZE.",
      },
      { status: 400 }
    );
  }

  const { data: account } = await supabase
    .from("limo_payout_accounts")
    .select("*")
    .eq("id", tx.payout_account_id)
    .eq("user_id", user.id)
    .single();

  if (!account) {
    return NextResponse.json({ error: "Linked payout account missing" }, { status: 404 });
  }

  const creds = await resolveRazorpayXCredentials(supabase, user.id);

  try {
    const fund = await ensureRazorpayXVpaFundAccount({
      creds,
      userId: user.id,
      beneficiaryName: account.beneficiary_name,
      upiVpa: account.upi_vpa,
      existingContactId: account.razorpay_contact_id,
      existingFundAccountId: account.razorpay_fund_account_id,
    });

    await supabase
      .from("limo_payout_accounts")
      .update({
        razorpay_contact_id: fund.contactId,
        razorpay_fund_account_id: fund.fundAccountId,
      })
      .eq("id", account.id);

    const execResult = await executeRazorpayXUpiPayout({
      creds,
      fundAccountId: fund.fundAccountId,
      upiVpa: account.upi_vpa,
      amountInr: Number(tx.amount_inr),
      idempotencyKey: tx.idempotency_key,
      transactionId: tx.id,
    });

    const { data: updatedTx } = await supabase
      .from("limo_payout_transactions")
      .update({
        approval_status: "approved",
        provider_mode: execResult.mode,
        status: execResult.status,
        provider_payout_id: execResult.providerPayoutId || null,
        utr_reference: execResult.utrReference,
        provider_response: execResult.rawResponse as Json,
        failure_reason: execResult.failureReason || null,
        approved_at: new Date().toISOString(),
        processed_at:
          execResult.status === "processed" ? new Date().toISOString() : null,
      })
      .eq("id", tx.id)
      .select("*")
      .single();

    await appendAuditLog(supabase, {
      userId: user.id,
      eventType:
        execResult.status === "failed"
          ? "payout.execution_failed"
          : "payout.authorized_and_dispatched",
      severity: "security",
      entityType: "payout_transaction",
      entityId: tx.id,
      summary: `Owner authorized INR ${tx.amount_inr} UPI transfer to ${maskUpiVpa(account.upi_vpa)} (${execResult.mode}): status=${execResult.status}`,
      metadata: {
        mode: execResult.mode,
        masked_ref: maskTransactionId(execResult.providerPayoutId),
        masked_utr: maskTransactionId(execResult.utrReference),
      },
    });

    metric("limo.payouts.processed", 1, {
      mode: execResult.mode,
      outcome: execResult.status,
    });
    metric("limo.payouts.duration_ms", performance.now() - startedAt);

    return NextResponse.json({
      transaction: updatedTx ? redactPayoutTransaction(updatedTx) : null,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Payout execution failed";
    metric("limo.payouts.processed", 1, { outcome: "error" });
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
