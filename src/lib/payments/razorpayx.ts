import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { normalizeUpiVpa } from "@/lib/security/vault";
import { getDecryptedVaultSecret } from "@/lib/workspace/bootstrap";

export interface RazorpayXCredentials {
  keyId: string;
  keySecret: string;
  accountNumber: string;
  isSandbox: boolean;
}

export async function resolveRazorpayXCredentials(
  supabase: SupabaseClient<Database>,
  userId: string
): Promise<RazorpayXCredentials | null> {
  const vaultCred = await getDecryptedVaultSecret(supabase, userId, "razorpayx");
  if (vaultCred) {
    const keyId = String(vaultCred.metadata.key_id || "").trim();
    const accountNumber = String(vaultCred.metadata.account_number || "").trim();
    if (keyId && accountNumber && vaultCred.secret) {
      return {
        keyId,
        keySecret: vaultCred.secret,
        accountNumber,
        isSandbox: vaultCred.isSandbox || keyId.startsWith("rzp_test_"),
      };
    }
  }

  const envKeyId = process.env.RAZORPAYX_KEY_ID?.trim();
  const envKeySecret = process.env.RAZORPAYX_KEY_SECRET?.trim();
  const envAccount = process.env.RAZORPAYX_ACCOUNT_NUMBER?.trim();
  if (envKeyId && envKeySecret && envAccount) {
    return {
      keyId: envKeyId,
      keySecret: envKeySecret,
      accountNumber: envAccount,
      isSandbox: envKeyId.startsWith("rzp_test_"),
    };
  }

  return null;
}

function razorpayAuthHeader(keyId: string, keySecret: string): string {
  return `Basic ${Buffer.from(`${keyId}:${keySecret}`, "utf8").toString("base64")}`;
}

export async function ensureRazorpayXVpaFundAccount(params: {
  creds: RazorpayXCredentials | null;
  userId: string;
  beneficiaryName: string;
  upiVpa: string;
  existingContactId?: string | null;
  existingFundAccountId?: string | null;
}): Promise<{
  contactId: string;
  fundAccountId: string;
  mode: "live" | "sandbox";
}> {
  const validVpa = normalizeUpiVpa(params.upiVpa);

  if (!params.creds) {
    return {
      contactId: params.existingContactId || `cont_sbx_${params.userId.slice(0, 8)}`,
      fundAccountId:
        params.existingFundAccountId ||
        `fa_sbx_${crypto
          .createHash("sha256")
          .update(validVpa)
          .digest("hex")
          .slice(0, 12)}`,
      mode: "sandbox",
    };
  }

  const auth = razorpayAuthHeader(params.creds.keyId, params.creds.keySecret);
  let contactId = params.existingContactId || "";

  if (!contactId) {
    const contactRes = await fetch("https://api.razorpay.com/v1/contacts", {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: params.beneficiaryName || "LIMO Beneficiary",
        type: "vendor",
        reference_id: `limo_${params.userId.slice(0, 20)}`,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!contactRes.ok) {
      const errText = await contactRes.text();
      throw new Error(`RazorpayX contact creation failed: ${errText.slice(0, 200)}`);
    }
    const contactData = (await contactRes.json()) as { id: string };
    contactId = contactData.id;
  }

  let fundAccountId = params.existingFundAccountId || "";
  if (!fundAccountId) {
    const faRes = await fetch("https://api.razorpay.com/v1/fund_accounts", {
      method: "POST",
      headers: {
        Authorization: auth,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contact_id: contactId,
        account_type: "vpa",
        vpa: {
          address: validVpa,
        },
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!faRes.ok) {
      const errText = await faRes.text();
      throw new Error(`RazorpayX VPA fund account creation failed: ${errText.slice(0, 200)}`);
    }
    const faData = (await faRes.json()) as { id: string };
    fundAccountId = faData.id;
  }

  return {
    contactId,
    fundAccountId,
    mode: params.creds.isSandbox ? "sandbox" : "live",
  };
}

export async function executeRazorpayXUpiPayout(params: {
  creds: RazorpayXCredentials | null;
  fundAccountId: string;
  upiVpa: string;
  amountInr: number;
  idempotencyKey: string;
  transactionId: string;
}): Promise<{
  mode: "live" | "sandbox";
  status: "queued" | "processing" | "processed" | "failed";
  providerPayoutId: string;
  utrReference: string | null;
  rawResponse: Record<string, unknown>;
  failureReason?: string;
}> {
  const validVpa = normalizeUpiVpa(params.upiVpa);
  const amountPaise = Math.round(params.amountInr * 100);
  if (amountPaise < 100) {
    throw new Error("Minimum UPI payout amount is INR 1.00.");
  }

  if (!params.creds) {
    // Explicit Sandbox Execution when merchant keys are not configured
    const suffix = crypto
      .createHash("sha256")
      .update(`${params.idempotencyKey}:${validVpa}`)
      .digest("hex")
      .slice(0, 12)
      .toUpperCase();
    return {
      mode: "sandbox",
      status: "processed",
      providerPayoutId: `pout_sbx_${suffix.toLowerCase()}`,
      utrReference: `SBXUTR${suffix}`,
      rawResponse: {
        sandbox: true,
        entity: "payout",
        mode: "UPI",
        purpose: "payout",
        vpa: validVpa,
        amount_paise: amountPaise,
        currency: "INR",
        status: "processed",
        note: "Executed in RazorpayX Sandbox verification mode. Add live RazorpayX API keys & account number in Settings -> Encrypted Vault for real bank settlement.",
      },
    };
  }

  const auth = razorpayAuthHeader(params.creds.keyId, params.creds.keySecret);
  const res = await fetch("https://api.razorpay.com/v1/payouts", {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
      "X-Payout-Idempotency": params.idempotencyKey,
    },
    body: JSON.stringify({
      account_number: params.creds.accountNumber,
      fund_account_id: params.fundAccountId,
      amount: amountPaise,
      currency: "INR",
      mode: "UPI",
      purpose: "payout",
      queue_if_low_balance: true,
      reference_id: params.transactionId.slice(0, 40),
      narration: "LIMO Task Reward Payout",
    }),
    signal: AbortSignal.timeout(12000),
  });

  const payload = (await res.json().catch(() => ({}))) as {
    id?: string;
    status?: string;
    utr?: string | null;
    failure_reason?: string | null;
    error?: { description?: string };
  };

  if (!res.ok || !payload.id) {
    return {
      mode: params.creds.isSandbox ? "sandbox" : "live",
      status: "failed",
      providerPayoutId: "",
      utrReference: null,
      rawResponse: payload as Record<string, unknown>,
      failureReason:
        payload.error?.description ||
        payload.failure_reason ||
        `RazorpayX returned HTTP ${res.status}`,
    };
  }

  const normalizedStatus =
    payload.status === "processed"
      ? "processed"
      : payload.status === "processing"
        ? "processing"
        : payload.status === "rejected" || payload.status === "cancelled"
          ? "failed"
          : "queued";

  return {
    mode: params.creds.isSandbox ? "sandbox" : "live",
    status: normalizedStatus,
    providerPayoutId: payload.id,
    utrReference: payload.utr ?? null,
    rawResponse: payload as Record<string, unknown>,
    failureReason: payload.failure_reason ?? undefined,
  };
}

export async function fetchRazorpayXPayoutStatus(params: {
  creds: RazorpayXCredentials;
  providerPayoutId: string;
}): Promise<{
  status: "queued" | "processing" | "processed" | "reversed" | "failed";
  utrReference: string | null;
  rawResponse: Record<string, unknown>;
}> {
  const auth = razorpayAuthHeader(params.creds.keyId, params.creds.keySecret);
  const res = await fetch(
    `https://api.razorpay.com/v1/payouts/${encodeURIComponent(params.providerPayoutId)}`,
    {
      headers: { Authorization: auth, Accept: "application/json" },
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    }
  );
  if (!res.ok) {
    throw new Error(`RazorpayX payout status HTTP ${res.status}`);
  }
  const payload = (await res.json()) as {
    status?: string;
    utr?: string | null;
  };
  const s = payload.status || "processing";
  const mapped =
    s === "processed"
      ? "processed"
      : s === "reversed"
        ? "reversed"
        : s === "rejected" || s === "cancelled" || s === "failed"
          ? "failed"
          : s === "queued"
            ? "queued"
            : "processing";

  return {
    status: mapped,
    utrReference: payload.utr ?? null,
    rawResponse: payload as Record<string, unknown>,
  };
}

export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signature: string,
  webhookSecret: string
): boolean {
  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody, "utf8")
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
