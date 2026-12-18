import { NextResponse } from "next/server";
import { redactReward } from "@/lib/security/mask";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";

const ConfirmRewardSchema = z.object({
  submission_id: z.string().uuid(),
  official_reference: z.string().min(4).max(300),
  gross_amount: z.number().positive(),
  currency: z.enum(["USD", "INR", "EUR", "GBP"]).default("USD"),
});

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const workspace = await ensureWorkspaceInitialized(supabase, user);
  const body = await request.json().catch(() => null);
  const parsed = ConfirmRewardSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid reward confirmation payload", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const { submission_id, official_reference, gross_amount, currency } = parsed.data;

  const { data: sub, error: subErr } = await supabase
    .from("limo_submissions")
    .select("*")
    .eq("id", submission_id)
    .eq("user_id", user.id)
    .single();

  if (subErr || !sub) {
    return NextResponse.json({ error: "Submission not found" }, { status: 404 });
  }

  if (sub.approval_status !== "approved") {
    return NextResponse.json(
      { error: "Submission must be approved and submitted before recording an official reward." },
      { status: 400 }
    );
  }

  const rate = Number(workspace.inr_per_usd) || 84.5;
  const inrEquivalent =
    currency === "INR"
      ? gross_amount
      : currency === "EUR"
        ? Number((gross_amount * rate * 1.08).toFixed(2))
        : currency === "GBP"
          ? Number((gross_amount * rate * 1.26).toFixed(2))
          : Number((gross_amount * rate).toFixed(2));

  await supabase
    .from("limo_submissions")
    .update({ submission_status: "accepted" })
    .eq("id", sub.id);

  await supabase
    .from("limo_opportunities")
    .update({ status: "accepted" })
    .eq("id", sub.opportunity_id);

  const { data: reward, error: rewErr } = await supabase
    .from("limo_rewards")
    .upsert(
      {
        user_id: user.id,
        submission_id: sub.id,
        opportunity_id: sub.opportunity_id,
        platform_slug: sub.platform_slug,
        gross_amount,
        currency,
        inr_equivalent: inrEquivalent,
        status: "confirmed",
        official_reference,
        confirmation_payload: {
          recorded_by: "operator_confirmation",
          official_reference,
          exchange_rate: rate,
        },
        confirmed_at: new Date().toISOString(),
      },
      { onConflict: "submission_id" }
    )
    .select("*")
    .single();

  if (rewErr || !reward) {
    return NextResponse.json(
      { error: rewErr?.message || "Failed to record confirmed reward" },
      { status: 500 }
    );
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "reward.confirmed",
    severity: "info",
    entityType: "reward",
    entityId: reward.id,
    summary: `Confirmed reward ${currency} ${gross_amount} (INR ${inrEquivalent}) with reference ${official_reference}`,
  });

  return NextResponse.json({ reward: redactReward(reward) });
}
