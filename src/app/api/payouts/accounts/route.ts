import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { maskUpiVpa, redactPayoutAccount } from "@/lib/security/mask";
import { isValidUpiVpa, normalizeUpiVpa } from "@/lib/security/vault";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import {
  ensureRazorpayXVpaFundAccount,
  resolveRazorpayXCredentials,
} from "@/lib/payments/razorpayx";

const AddAccountSchema = z.object({
  upi_vpa: z.string().min(4).max(120),
  beneficiary_name: z.string().min(2).max(100),
  set_default: z.boolean().optional().default(true),
});

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureWorkspaceInitialized(supabase, user);

  const body = await request.json().catch(() => null);
  const parsed = AddAccountSchema.safeParse(body);
  if (!parsed.success || !isValidUpiVpa(parsed.data.upi_vpa)) {
    return NextResponse.json(
      { error: "Invalid UPI ID format (expected format like name@bank)." },
      { status: 400 }
    );
  }

  const cleanVpa = normalizeUpiVpa(parsed.data.upi_vpa);
  const creds = await resolveRazorpayXCredentials(supabase, user.id);

  try {
    const rzp = await ensureRazorpayXVpaFundAccount({
      creds,
      userId: user.id,
      beneficiaryName: parsed.data.beneficiary_name,
      upiVpa: cleanVpa,
    });

    if (parsed.data.set_default) {
      await supabase
        .from("limo_payout_accounts")
        .update({ is_default: false })
        .eq("user_id", user.id);

      await supabase
        .from("limo_workspaces")
        .update({ default_upi_vpa: cleanVpa })
        .eq("user_id", user.id);
    }

    const { data: account, error } = await supabase
      .from("limo_payout_accounts")
      .upsert(
        {
          user_id: user.id,
          provider: "razorpayx",
          account_type: "vpa",
          upi_vpa: cleanVpa,
          beneficiary_name: parsed.data.beneficiary_name,
          razorpay_contact_id: rzp.contactId,
          razorpay_fund_account_id: rzp.fundAccountId,
          is_default: parsed.data.set_default,
          is_verified: true,
        },
        { onConflict: "user_id,upi_vpa" }
      )
      .select("*")
      .single();

    if (error || !account) {
      return NextResponse.json(
        { error: error?.message || "Failed to save UPI account" },
        { status: 500 }
      );
    }

    await appendAuditLog(supabase, {
      userId: user.id,
      eventType: "payout.account_linked",
      severity: "security",
      entityType: "payout_account",
      entityId: account.id,
      summary: `Linked authorized UPI account ${maskUpiVpa(cleanVpa)} (${rzp.mode} mode)`,
    });

    return NextResponse.json({
      account: redactPayoutAccount(account),
      mode: rzp.mode,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to link UPI account" },
      { status: 500 }
    );
  }
}
