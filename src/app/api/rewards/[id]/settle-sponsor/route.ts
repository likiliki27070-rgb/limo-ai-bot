import { NextResponse } from "next/server";
import { z } from "zod";
import { metric } from "@vercel/functions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  appendAuditLog,
  ensureWorkspaceInitialized,
} from "@/lib/workspace/bootstrap";
import type { Json } from "@/types/database";

const SettleSponsorSchema = z.object({
  sponsor_receipt_ref: z.string().min(4).max(300),
  payout_rail: z.string().min(2).max(120),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: rewardId } = await context.params;
  const workspace = await ensureWorkspaceInitialized(supabase, user);

  if (workspace.emergency_stop) {
    return NextResponse.json(
      { error: "Emergency Stop is active. Financial settlements are halted." },
      { status: 409 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = SettleSponsorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Valid sponsor payout receipt reference and payout rail are required.",
        issues: parsed.error.issues,
      },
      { status: 400 }
    );
  }

  const { data: reward, error: rewErr } = await supabase
    .from("limo_rewards")
    .select("*")
    .eq("id", rewardId)
    .eq("user_id", user.id)
    .single();

  if (rewErr || !reward) {
    return NextResponse.json({ error: "Reward not found" }, { status: 404 });
  }

  if (reward.status === "paid") {
    return NextResponse.json(
      { error: "Reward is already marked settled." },
      { status: 409 }
    );
  }
  if (reward.status === "rejected") {
    return NextResponse.json(
      { error: "Rejected rewards cannot be settled." },
      { status: 409 }
    );
  }

  const existingPayload =
    (reward.confirmation_payload as Record<string, unknown> | null) ?? {};

  const { data: updated, error: updErr } = await supabase
    .from("limo_rewards")
    .update({
      status: "paid",
      confirmation_payload: {
        ...existingPayload,
        settled_via: "sponsor_direct",
        payout_rail: parsed.data.payout_rail.trim(),
        sponsor_receipt_ref: parsed.data.sponsor_receipt_ref.trim(),
        settled_at: new Date().toISOString(),
      } as Json,
    })
    .eq("id", reward.id)
    .select("*")
    .single();

  if (updErr || !updated) {
    return NextResponse.json(
      { error: updErr?.message || "Failed to record direct sponsor settlement" },
      { status: 500 }
    );
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "reward.sponsor_settled",
    severity: "info",
    entityType: "reward",
    entityId: reward.id,
    summary: `Settled ${reward.currency} ${reward.gross_amount} (INR ${reward.inr_equivalent}) directly via ${parsed.data.payout_rail.trim()} (ref: ${parsed.data.sponsor_receipt_ref.trim()})`,
    metadata: {
      settled_via: "sponsor_direct",
      payout_rail: parsed.data.payout_rail.trim(),
      sponsor_receipt_ref: parsed.data.sponsor_receipt_ref.trim(),
    },
  });

  metric("limo.payouts.processed", 1, {
    mode: "sponsor_direct",
    outcome: "processed",
  });

  return NextResponse.json({ reward: updated });
}
