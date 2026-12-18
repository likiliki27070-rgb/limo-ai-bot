import type {
  AuditLogRow,
  PayoutAccountRow,
  PayoutTransactionRow,
  RewardRow,
  WorkspaceRow,
} from "@/types/limo";

const INLINE_UPI_REGEX = /[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}/g;
const INLINE_TX_REF_REGEX =
  /\b(?:pout_[A-Za-z0-9]+|SBX[A-Z0-9]+|cont_[A-Za-z0-9]+|fa_[A-Za-z0-9]+)\b/g;

/** Permanently masks any UPI VPA so handle and provider details stay hidden. */
export function maskUpiVpa(vpa?: string | null): string {
  return (vpa ?? "").trim() ? "••••••••" : "••••••";
}

/** Permanently masks any payout, UTR, or receipt reference ID. */
export function maskTransactionId(id?: string | null): string {
  return (id ?? "").trim() ? "••••••••" : "••••••";
}

/** Redacts inline UPI VPAs and RazorpayX/sandbox transaction IDs in audit summaries. */
export function redactUpiAndTxIds(text: string): string {
  return text
    .replace(INLINE_UPI_REGEX, "••••••••")
    .replace(INLINE_TX_REF_REGEX, "••••••••");
}

export function redactWorkspacePaymentFields(workspace: WorkspaceRow): WorkspaceRow {
  return {
    ...workspace,
    default_upi_vpa: workspace.default_upi_vpa ? "••••••••" : null,
  };
}

export function redactPayoutAccount(account: PayoutAccountRow): PayoutAccountRow {
  return {
    ...account,
    upi_vpa: "••••••••",
    razorpay_contact_id: null,
    razorpay_fund_account_id: null,
  };
}

export function redactPayoutTransaction(
  tx: PayoutTransactionRow
): PayoutTransactionRow {
  return {
    ...tx,
    upi_vpa: "••••••••",
    provider_payout_id: tx.provider_payout_id ? "••••••••" : null,
    utr_reference: tx.utr_reference ? "••••••••" : null,
    idempotency_key: "••••••••",
    provider_response: null,
  };
}

export function redactReward(reward: RewardRow): RewardRow {
  const payload = (reward.confirmation_payload ?? {}) as Record<string, unknown>;
  if (typeof payload.sponsor_receipt_ref === "string") {
    return {
      ...reward,
      confirmation_payload: {
        ...payload,
        sponsor_receipt_ref: "••••••••",
      },
    };
  }
  return reward;
}

export function redactAuditLog(log: AuditLogRow): AuditLogRow {
  return {
    ...log,
    summary: redactUpiAndTxIds(log.summary),
    metadata: {},
  };
}
