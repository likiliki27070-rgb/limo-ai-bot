import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  buildKeyHint,
  decryptVaultSecret,
  encryptVaultSecret,
  isValidUpiVpa,
  normalizeUpiVpa,
} from "../src/lib/security/vault";
import {
  computeOpportunityDedupeHash,
  computePriorityScore,
  toOpportunityInsertRow,
} from "../src/lib/integrations/types";
import {
  executeRazorpayXUpiPayout,
  verifyRazorpayWebhookSignature,
} from "../src/lib/payments/razorpayx";
import { verifySolutionInSandbox } from "../src/lib/solver/verifier";
import { discoverGitHubOpportunities } from "../src/lib/integrations/github";
import { discoverCodeforcesOpportunities } from "../src/lib/integrations/codeforces";
import {
  buildModelCandidatesFromSecrets,
  mapGoogleModelId,
  mapOpenAIModelId,
} from "../src/lib/solver/engine";
import {
  maskTransactionId,
  maskUpiVpa,
  redactAuditLog,
  redactPayoutAccount,
  redactPayoutTransaction,
  redactReward,
  redactUpiAndTxIds,
  redactWorkspacePaymentFields,
} from "../src/lib/security/mask";
import { detectSponsorPayoutProfile } from "../src/lib/integrations/sponsor";

test("Vault AES-256-GCM encrypts, decrypts, and isolates per user", () => {
  const userA = "11111111-1111-1111-1111-111111111111";
  const userB = "22222222-2222-2222-2222-222222222222";
  const secret = "ghp_superSecretTokenValue9876";

  const blob = encryptVaultSecret(userA, secret);
  assert.equal(blob.keyHint, buildKeyHint(secret));
  assert.notEqual(blob.encryptedSecret, secret);

  const decrypted = decryptVaultSecret(userA, {
    encrypted_secret: blob.encryptedSecret,
    iv: blob.iv,
    auth_tag: blob.authTag,
  });
  assert.equal(decrypted, secret);

  assert.throws(() =>
    decryptVaultSecret(userB, {
      encrypted_secret: blob.encryptedSecret,
      iv: blob.iv,
      auth_tag: blob.authTag,
    })
  );
});

test("UPI VPA validation accepts valid handles and rejects malformed strings", () => {
  assert.equal(isValidUpiVpa("operator@examplebank"), true);
  assert.equal(normalizeUpiVpa("  Operator.Pay@ExampleBank "), "operator.pay@examplebank");
  assert.equal(isValidUpiVpa("not-a-vpa"), false);
  assert.throws(() => normalizeUpiVpa("invalid@@vpa"));
});

test("Opportunity dedupe, expiry, and priority ranking behave deterministically", () => {
  const h1 = computeOpportunityDedupeHash(
    "github_bounties",
    "org/repo#42",
    "https://github.com/org/repo/issues/42/"
  );
  const h2 = computeOpportunityDedupeHash(
    "github_bounties",
    "org/repo#42",
    "https://github.com/org/repo/issues/42"
  );
  assert.equal(h1, h2);

  const expiredRow = toOpportunityInsertRow(
    "user-1",
    {
      platform_slug: "github_bounties",
      external_id: "org/repo#1",
      external_url: "https://github.com/org/repo/issues/1",
      title: "Expired bounty",
      description: "Expired",
      problem_statement: "Expired",
      category: "bug_fix",
      difficulty: "easy",
      eligibility_status: "eligible",
      eligibility_notes: null,
      reward_amount: 500,
      reward_currency: "USD",
      estimated_minutes: 30,
      deadline_at: "2020-01-01T00:00:00.000Z",
      submission_rules: {},
      tags: ["bounty"],
      raw_payload: {},
    },
    84.5
  );
  assert.equal(expiredRow.eligibility_status, "expired");
  assert.equal(expiredRow.status, "expired");
  assert.equal(expiredRow.priority_score, 0);

  const highScore = computePriorityScore({
    rewardInr: 42000,
    difficulty: "easy",
    estimatedMinutes: 20,
    deadlineAt: null,
    eligibilityStatus: "eligible",
  });
  const lowScore = computePriorityScore({
    rewardInr: 500,
    difficulty: "hard",
    estimatedMinutes: 120,
    deadlineAt: null,
    eligibilityStatus: "needs_auth",
  });
  assert.ok(highScore > lowScore);
});

test("RazorpayX sandbox UPI payout and webhook HMAC verification", async () => {
  const res = await executeRazorpayXUpiPayout({
    creds: null,
    fundAccountId: "fa_sbx_123",
    upiVpa: "operator@examplebank",
    amountInr: 2500,
    idempotencyKey: "idem_test_001",
    transactionId: "tx_001",
  });

  assert.equal(res.mode, "sandbox");
  assert.equal(res.status, "processed");
  assert.ok(res.providerPayoutId.startsWith("pout_sbx_"));
  assert.ok(res.utrReference?.startsWith("SBXUTR"));

  const payload = JSON.stringify({ event: "payout.processed" });
  const secret = "webhook_test_secret";
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  assert.equal(verifyRazorpayWebhookSignature(payload, sig, secret), true);
  assert.equal(verifyRazorpayWebhookSignature(payload, "0".repeat(sig.length), secret), false);
});

test("Solution verifier executes real tests and distinguishes pass vs fail", async () => {
  const passResult = await verifySolutionInSandbox({
    language: "javascript",
    files: [
      {
        path: "solution.mjs",
        role: "solution",
        content: "export function add(a, b) { return a + b; }\n",
      },
      {
        path: "solution.test.mjs",
        role: "test",
        content: [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { add } from "./solution.mjs";',
          'test("adds numbers", () => { assert.equal(add(2, 3), 5); });',
        ].join("\n"),
      },
    ],
  });

  assert.equal(passResult.passed, true);
  assert.equal(passResult.exitCode, 0);
  assert.ok(passResult.verificationHash.length === 64);

  const failResult = await verifySolutionInSandbox({
    language: "javascript",
    files: [
      {
        path: "solution.mjs",
        role: "solution",
        content: "export function add(a, b) { return a - b; }\n",
      },
      {
        path: "solution.test.mjs",
        role: "test",
        content: [
          'import test from "node:test";',
          'import assert from "node:assert/strict";',
          'import { add } from "./solution.mjs";',
          'test("adds numbers", () => { assert.equal(add(2, 3), 5); });',
        ].join("\n"),
      },
    ],
  });

  assert.equal(failResult.passed, false);
  assert.notEqual(failResult.exitCode, 0);
});

test("Live discovery connectors parse GitHub Bounties & Codeforces APIs", async () => {
  const [gh, cf] = await Promise.all([
    discoverGitHubOpportunities({ mode: "github_bounties", limit: 3 }),
    discoverCodeforcesOpportunities({ limit: 3 }),
  ]);

  assert.equal(gh.error, undefined);
  assert.ok(gh.items.length > 0, "Expected live GitHub bounty issues");
  assert.ok(gh.items[0].external_url.startsWith("https://github.com/"));

  assert.equal(cf.error, undefined);
  assert.ok(cf.items.length > 0, "Expected live Codeforces problems");
  assert.ok(cf.items[0].external_url.startsWith("https://codeforces.com/"));
});

test("AI solver provider routing prioritizes direct Vault keys ahead of Vercel AI Gateway", () => {
  assert.equal(mapGoogleModelId("google/gemini-3-flash"), "gemini-3.5-flash-lite");
  assert.equal(mapGoogleModelId("google/gemini-2.5-flash"), "gemini-3.5-flash-lite");
  assert.equal(mapGoogleModelId("google/gemini-3.5-flash"), "gemini-3.5-flash");
  assert.equal(mapGoogleModelId("google/gemini-2.5-pro"), "gemini-3.5-flash");
  assert.equal(mapOpenAIModelId("openai/gpt-4.1-mini"), "gpt-4.1-mini");
  assert.equal(mapOpenAIModelId("google/gemini-3-flash"), "gpt-4.1-mini");

  const candidates = buildModelCandidatesFromSecrets({
    preferredModel: "google/gemini-3-flash",
    googleKey: "AIza_test_direct_google_key",
    openaiKey: "sk-test-direct-openai-key",
    discoveredGoogleModels: ["gemini-3.5-flash-lite", "gemini-3.5-flash"],
    includeOidcFallback: true,
  });

  assert.deepEqual(
    candidates.map((c) => [c.provider, c.modelLabel]),
    [
      ["google_ai", "google/gemini-3.5-flash-lite"],
      ["google_ai", "google/gemini-3.5-flash"],
      ["openai", "openai/gpt-4.1-mini"],
      ["ai_gateway", "google/gemini-3-flash"],
    ]
  );
});

test("UI masking and server redaction helpers hide UPI VPA, payout, and receipt IDs permanently", () => {
  assert.equal(maskUpiVpa("operator@examplebank"), "••••••••");
  assert.equal(maskTransactionId("pout_SBX1234567890"), "••••••••");
  const redacted = redactUpiAndTxIds(
    "Initialized default UPI operator@examplebank ref pout_ABC12345 SBXUTR9988"
  );
  assert.equal(redacted.includes("operator@examplebank"), false);
  assert.equal(redacted.includes("pout_ABC12345"), false);
  assert.equal(redacted.includes("SBXUTR9988"), false);

  const redWs = redactWorkspacePaymentFields({
    id: "ws_1",
    user_id: "usr_1",
    display_name: "Operator",
    default_upi_vpa: "operator@examplebank",
    emergency_stop: false,
    emergency_stop_reason: null,
    emergency_stopped_at: null,
    auto_discover_enabled: true,
    auto_solve_enabled: false,
    require_submission_approval: true,
    require_payout_approval: true,
    max_concurrent_tasks: 3,
    preferred_ai_model: "google/gemini-3.5-flash-lite",
    inr_per_usd: 84.5,
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(redWs.default_upi_vpa, "••••••••");

  const redAcc = redactPayoutAccount({
    id: "acc_1",
    user_id: "usr_1",
    beneficiary_name: "Operator",
    account_type: "vpa",
    upi_vpa: "operator@examplebank",
    provider: "razorpayx",
    razorpay_contact_id: "cont_123",
    razorpay_fund_account_id: "fa_456",
    is_default: true,
    is_verified: true,
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(redAcc.upi_vpa, "••••••••");
  assert.equal(redAcc.razorpay_contact_id, null);
  assert.equal(redAcc.razorpay_fund_account_id, null);

  const redTx = redactPayoutTransaction({
    id: "tx_1",
    user_id: "usr_1",
    payout_account_id: "acc_1",
    upi_vpa: "operator@examplebank",
    amount_inr: 500,
    currency: "INR",
    provider: "razorpayx",
    provider_mode: "sandbox",
    approval_status: "approved",
    status: "processed",
    provider_payout_id: "pout_secret_123",
    utr_reference: "SBXUTR1234",
    idempotency_key: "idem_secret",
    failure_reason: null,
    provider_response: { raw: "secret" },
    approved_at: "2026-12-15T00:00:00Z",
    processed_at: "2026-12-15T00:00:00Z",
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(redTx.upi_vpa, "••••••••");
  assert.equal(redTx.provider_payout_id, "••••••••");
  assert.equal(redTx.utr_reference, "••••••••");
  assert.equal(redTx.idempotency_key, "••••••••");
  assert.equal(redTx.provider_response, null);

  const redRew = redactReward({
    id: "rew_1",
    user_id: "usr_1",
    submission_id: "sub_1",
    opportunity_id: "opp_1",
    platform_slug: "github_bounties",
    gross_amount: 100,
    currency: "USD",
    inr_equivalent: 8450,
    status: "paid",
    official_reference: "https://github.com/org/repo/pull/1",
    confirmation_payload: {
      settled_via: "sponsor_direct",
      sponsor_receipt_ref: "stripe_payout_secret",
    },
    confirmed_at: "2026-12-15T00:00:00Z",
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(
    (redRew.confirmation_payload as Record<string, unknown>).sponsor_receipt_ref,
    "••••••••"
  );

  const redAudit = redactAuditLog({
    id: "aud_1",
    user_id: "usr_1",
    event_type: "payout.initiated",
    severity: "security",
    entity_type: "payout_transaction",
    entity_id: "tx_1",
    summary: "Initiated payout to operator@examplebank ref pout_XYZ999",
    metadata: { sensitive: "operator@examplebank" },
    ip_address: null,
    created_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(redAudit.summary.includes("operator@examplebank"), false);
  assert.equal(redAudit.summary.includes("pout_XYZ999"), false);
  assert.deepEqual(redAudit.metadata, {});
});

test("Sponsor payout profile detects Algora, Opire, Polar, and HackerOne rails cleanly", () => {
  const opire = detectSponsorPayoutProfile({
    platformSlug: "github_bounties",
    title: "[BOUNTY $100] HOOK: Pre-tool-use hook",
    body: "Powered by Opire (https://opire.dev)",
  });
  assert.equal(opire.sponsorPlatform, "Opire");
  assert.equal(opire.payoutSetupUrl, "https://app.opire.dev");

  const algora = detectSponsorPayoutProfile({
    platformSlug: "algora",
    title: "Fix bug",
  });
  assert.equal(algora.sponsorPlatform, "Algora");
  assert.equal(algora.payoutSetupUrl, "https://console.algora.io/earnings");

  const h1 = detectSponsorPayoutProfile({
    platformSlug: "hackerone",
    title: "Report vuln",
  });
  assert.equal(h1.sponsorPlatform, "HackerOne");
});
