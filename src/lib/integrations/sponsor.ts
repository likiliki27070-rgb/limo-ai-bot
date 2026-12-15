import type { PlatformSlug } from "@/types/limo";

export interface SponsorPayoutProfile {
  sponsorPlatform: string;
  payoutRail: string;
  payoutSetupUrl: string;
  claimInstruction: string;
}

/**
 * Infers the direct sponsor bounty platform & real-money payout rail from
 * opportunity/submission metadata (Option A: paid directly by sponsor via Stripe/Wise/bank).
 */
export function detectSponsorPayoutProfile(params: {
  platformSlug: PlatformSlug | string;
  title?: string | null;
  body?: string | null;
  tags?: string[] | null;
  externalUrl?: string | null;
  submissionRules?: Record<string, unknown> | null;
}): SponsorPayoutProfile {
  const rules = params.submissionRules ?? {};
  const explicitPlatform =
    typeof rules.sponsor_platform === "string" ? rules.sponsor_platform : "";
  const explicitRail =
    typeof rules.sponsor_payout_rail === "string"
      ? rules.sponsor_payout_rail
      : "";
  const explicitUrl =
    typeof rules.sponsor_dashboard_url === "string"
      ? rules.sponsor_dashboard_url
      : "";

  if (explicitPlatform && explicitRail && explicitUrl) {
    return {
      sponsorPlatform: explicitPlatform,
      payoutRail: explicitRail,
      payoutSetupUrl: explicitUrl,
      claimInstruction:
        "Once your submission is accepted/merged, collect payout directly on the sponsor platform.",
    };
  }

  const haystack = [
    params.platformSlug,
    params.title ?? "",
    params.body ?? "",
    (params.tags ?? []).join(" "),
    params.externalUrl ?? "",
    JSON.stringify(rules),
  ]
    .join(" ")
    .toLowerCase();

  if (params.platformSlug === "hackerone") {
    return {
      sponsorPlatform: "HackerOne",
      payoutRail: "HackerOne Payouts (Bank / Wise / PayPal)",
      payoutSetupUrl: "https://hackerone.com/settings/bounties",
      claimInstruction:
        "Triaged and rewarded reports disburse directly via your HackerOne Payout Settings.",
    };
  }

  if (params.platformSlug === "algora" || haystack.includes("algora.io")) {
    return {
      sponsorPlatform: "Algora",
      payoutRail: "Stripe Connect / Wise (Bank or UPI)",
      payoutSetupUrl: "https://console.algora.io/earnings",
      claimInstruction:
        "After the PR merges, claim on Algora to receive payout directly via Stripe Connect / Wise.",
    };
  }

  if (haystack.includes("opire.dev") || haystack.includes("opire")) {
    return {
      sponsorPlatform: "Opire",
      payoutRail: "Stripe / Wise / Direct Bank Payout",
      payoutSetupUrl: "https://app.opire.dev",
      claimInstruction:
        "Reference the issue (`Fixes #...`) or `/claim`; Opire disburses directly once maintainer approves.",
    };
  }

  if (haystack.includes("polar.sh")) {
    return {
      sponsorPlatform: "Polar.sh",
      payoutRail: "Stripe Connect",
      payoutSetupUrl: "https://polar.sh/finance",
      claimInstruction:
        "Link Stripe in Polar Finance to receive direct sponsor settlement upon PR merge.",
    };
  }

  if (params.platformSlug === "codeforces") {
    return {
      sponsorPlatform: "Codeforces",
      payoutRail: "Practice / Rated Contest Prize Only",
      payoutSetupUrl: "https://codeforces.com",
      claimInstruction:
        "Standard Codeforces practice problems have no cash payout; only sponsored contest winners receive prizes.",
    };
  }

  return {
    sponsorPlatform: "GitHub Repository Sponsor",
    payoutRail: "GitHub Sponsors / Stripe / Direct Maintainer Transfer",
    payoutSetupUrl: params.externalUrl || "https://github.com/sponsors/dashboard",
    claimInstruction:
      "Once your Draft PR is reviewed and merged, coordinate payout directly with the repository sponsor.",
  };
}
