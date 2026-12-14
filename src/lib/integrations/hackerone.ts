import type { DiscoveredOpportunityInput } from "./types";

interface HackerOneProgram {
  id: string;
  attributes: {
    handle: string;
    name: string;
    currency: string;
    offers_bounties: boolean;
    submission_state: string;
    state: string;
    policy?: string;
    started_accepting_at?: string;
  };
}

interface HackerOneScope {
  id: string;
  attributes: {
    asset_identifier: string;
    asset_type: string;
    eligible_for_bounty: boolean;
    eligible_for_submission: boolean;
    instruction?: string;
    max_severity?: string;
  };
}

export async function discoverHackerOneOpportunities(options: {
  username: string;
  apiToken: string;
  limit?: number;
}): Promise<{
  items: DiscoveredOpportunityInput[];
  error?: string;
}> {
  const auth = Buffer.from(
    `${options.username}:${options.apiToken}`,
    "utf8"
  ).toString("base64");
  const headers = {
    Authorization: `Basic ${auth}`,
    Accept: "application/json",
    "User-Agent": "LIMO-Platform/1.0",
  };

  const size = Math.min(options.limit ?? 6, 15);
  const res = await fetch(
    `https://api.hackerone.com/v1/hackers/programs?page[size]=${size}`,
    { headers, signal: AbortSignal.timeout(12000), cache: "no-store" }
  );

  if (!res.ok) {
    return {
      items: [],
      error: `HackerOne API HTTP ${res.status}`,
    };
  }

  const data = (await res.json()) as { data?: HackerOneProgram[] };
  const openPrograms = (data.data ?? []).filter(
    (p) => p.attributes.submission_state === "open"
  );

  const items: DiscoveredOpportunityInput[] = [];

  for (const program of openPrograms) {
    const scopeRes = await fetch(
      `https://api.hackerone.com/v1/hackers/programs/${encodeURIComponent(
        program.attributes.handle
      )}/structured_scopes?page[size]=25`,
      { headers, signal: AbortSignal.timeout(10000), cache: "no-store" }
    ).catch(() => null);

    let authorizedAssets: Array<{
      asset: string;
      type: string;
      maxSeverity: string;
      bountyEligible: boolean;
    }> = [];

    if (scopeRes?.ok) {
      const scopeJson = (await scopeRes.json()) as { data?: HackerOneScope[] };
      authorizedAssets = (scopeJson.data ?? [])
        .filter((s) => s.attributes.eligible_for_submission)
        .map((s) => ({
          asset: s.attributes.asset_identifier,
          type: s.attributes.asset_type,
          maxSeverity: s.attributes.max_severity || "high",
          bountyEligible: Boolean(s.attributes.eligible_for_bounty),
        }));
    }

    const currency = (program.attributes.currency || "USD").toUpperCase();
    const hasScope = authorizedAssets.length > 0;

    items.push({
      platform_slug: "hackerone",
      external_id: program.attributes.handle,
      external_url: `https://hackerone.com/${program.attributes.handle}`,
      title: `HackerOne Scope: ${program.attributes.name}`,
      description: `${
        program.attributes.offers_bounties ? "Paid Bounty Program" : "VDP"
      } · ${authorizedAssets.length} authorized in-scope asset(s)`,
      problem_statement: [
        `Authorized Program: ${program.attributes.name} (@${program.attributes.handle})`,
        `Offers Bounties: ${program.attributes.offers_bounties ? "Yes" : "No"}`,
        `In-Scope Authorized Assets:`,
        ...authorizedAssets.map(
          (a) =>
            `- [${a.type}] ${a.asset} (max_severity=${a.maxSeverity}, bounty=${a.bountyEligible})`
        ),
        "",
        "Strict Security Constraint: Perform security verification ONLY on explicitly listed in-scope assets and submit reports only after operator approval.",
      ].join("\n"),
      category: "security_scope",
      difficulty: "hard",
      eligibility_status: hasScope ? "eligible" : "needs_auth",
      eligibility_notes: hasScope
        ? "Authorized scope retrieved from HackerOne API. Human approval required before report submission."
        : "Program open, but no structured in-scope assets returned.",
      reward_amount: program.attributes.offers_bounties ? 500 : 0,
      reward_currency: currency,
      estimated_minutes: 120,
      deadline_at: null,
      submission_rules: {
        submission_mode: "hackerone_report",
        program_handle: program.attributes.handle,
        authorized_scope: authorizedAssets,
        requires_human_approval: true,
        strict_scope_only: true,
      },
      tags: ["hackerone", "authorized-scope", program.attributes.handle],
      raw_payload: {
        id: program.id,
        handle: program.attributes.handle,
        offers_bounties: program.attributes.offers_bounties,
      },
    });
  }

  return { items };
}

export async function submitHackerOneReportDraft(params: {
  username: string;
  apiToken: string;
  teamHandle: string;
  title: string;
  vulnerabilityInformation: string;
  impact: string;
}): Promise<{
  reportId: string;
  reportUrl: string;
  receiptPayload: Record<string, unknown>;
}> {
  const auth = Buffer.from(
    `${params.username}:${params.apiToken}`,
    "utf8"
  ).toString("base64");

  const res = await fetch("https://api.hackerone.com/v1/hackers/reports", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": "LIMO-Platform/1.0",
    },
    body: JSON.stringify({
      data: {
        type: "report",
        attributes: {
          team_handle: params.teamHandle,
          title: params.title,
          vulnerability_information: params.vulnerabilityInformation,
          impact: params.impact,
          severity_rating: "medium",
        },
      },
    }),
    signal: AbortSignal.timeout(12000),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `HackerOne report submission failed (${res.status}): ${text.slice(0, 250)}`
    );
  }

  const payload = (await res.json()) as {
    data: { id: string; attributes?: { state?: string } };
  };

  return {
    reportId: payload.data.id,
    reportUrl: `https://hackerone.com/reports/${payload.data.id}`,
    receiptPayload: {
      hackerone_report_id: payload.data.id,
      team_handle: params.teamHandle,
      state: payload.data.attributes?.state || "new",
    },
  };
}
