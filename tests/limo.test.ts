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
  redactUpiAndTxIds,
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

test("UPI VPA validation accepts likithanr640-1@oksbi and rejects malformed strings", () => {
  assert.equal(isValidUpiVpa("likithanr640-1@oksbi"), true);
  assert.equal(normalizeUpiVpa("  LikithaNR640-1@OKSBI "), "likithanr640-1@oksbi");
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
    upiVpa: "likithanr640-1@oksbi",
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

test("UI masking helpers hide UPI VPA and transaction IDs cleanly", () => {
  assert.equal(maskUpiVpa("likithanr640-1@oksbi"), "li••••••@oksbi");
  assert.equal(maskTransactionId("pout_SBX1234567890"), "••••••7890");
  const redacted = redactUpiAndTxIds(
    "Initialized default UPI likithanr640-1@oksbi ref pout_ABC12345 SBXUTR9988"
  );
  assert.equal(redacted.includes("likithanr640-1@oksbi"), false);
  assert.equal(redacted.includes("pout_ABC12345"), false);
  assert.equal(redacted.includes("SBXUTR9988"), false);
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
