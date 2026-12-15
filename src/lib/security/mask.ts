const INLINE_UPI_REGEX = /[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}/g;

/** Masks a UPI VPA so handle details remain hidden on screen. */
export function maskUpiVpa(vpa: string): string {
  const clean = vpa.trim();
  const atIndex = clean.indexOf("@");
  if (atIndex <= 0) return "••••••••";
  const local = clean.slice(0, atIndex);
  const domain = clean.slice(atIndex);
  const prefix = local.length > 2 ? local.slice(0, 2) : local.slice(0, 1);
  return `${prefix}••••••${domain}`;
}

/** Masks a payout, UTR, or idempotency reference ID. */
export function maskTransactionId(id: string | null | undefined): string {
  const clean = (id ?? "").trim();
  if (!clean) return "••••••";
  if (clean.length <= 4) return "••••";
  return `••••••${clean.slice(-4)}`;
}

/** Redacts inline UPI VPAs and RazorpayX/sandbox transaction IDs in audit summaries. */
export function redactUpiAndTxIds(text: string): string {
  return text
    .replace(INLINE_UPI_REGEX, () => "••••••••")
    .replace(/\b(?:pout_[A-Za-z0-9]+|SBX[A-Z0-9]+)\b/g, "••••••••");
}
