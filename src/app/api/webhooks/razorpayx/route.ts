import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { verifyRazorpayWebhookSignature } from "@/lib/payments/razorpayx";
import type { Json } from "@/types/database";

export async function POST(request: Request) {
  const webhookSecret = process.env.RAZORPAYX_WEBHOOK_SECRET;
  const signature = request.headers.get("x-razorpay-signature");

  if (!webhookSecret || !signature) {
    return NextResponse.json({ error: "Missing webhook verification header" }, { status: 400 });
  }

  const rawBody = await request.text();
  if (!verifyRazorpayWebhookSignature(rawBody, signature, webhookSecret)) {
    return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
  }

  const event = JSON.parse(rawBody) as {
    event?: string;
    payload?: {
      payout?: {
        entity?: {
          id?: string;
          status?: string;
          utr?: string | null;
          failure_reason?: string | null;
        };
      };
    };
  };

  const payoutEntity = event.payload?.payout?.entity;
  if (!payoutEntity?.id) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json({ error: "Service role client unconfigured" }, { status: 500 });
  }

  const s = payoutEntity.status || "processing";
  const mappedStatus =
    s === "processed"
      ? "processed"
      : s === "reversed"
        ? "reversed"
        : s === "rejected" || s === "cancelled" || s === "failed"
          ? "failed"
          : s === "queued"
            ? "queued"
            : "processing";

  await admin
    .from("limo_payout_transactions")
    .update({
      status: mappedStatus,
      utr_reference: payoutEntity.utr ?? undefined,
      failure_reason: payoutEntity.failure_reason ?? undefined,
      provider_response: event as unknown as Json,
      processed_at: mappedStatus === "processed" ? new Date().toISOString() : undefined,
    })
    .eq("provider_payout_id", payoutEntity.id);

  return NextResponse.json({ ok: true });
}
