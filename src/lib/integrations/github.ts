import {
  inferCategoryAndDifficulty,
  type DiscoveredOpportunityInput,
} from "./types";
import { detectSponsorPayoutProfile } from "./sponsor";
import type { SolutionFileArtifact } from "@/types/limo";

interface GitHubSearchIssue {
  id: number;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  repository_url: string;
  state: string;
  locked: boolean;
  comments: number;
  created_at: string;
  updated_at: string;
  labels: Array<{ name?: string }>;
  assignee: unknown | null;
}

function extractBountyAmount(
  title: string,
  body: string,
  labels: string[]
): { amount: number; currency: string } {
  const combined = `${title}\n${labels.join(" ")}\n${body.slice(0, 1200)}`;
  const usdMatch = combined.match(/\$\s?([0-9]{2,6}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?)/);
  if (usdMatch) {
    const val = Number(usdMatch[1].replace(/,/g, ""));
    if (Number.isFinite(val) && val > 0 && val <= 100000) {
      return { amount: val, currency: "USD" };
    }
  }
  const inrMatch = combined.match(/(?:₹|INR\s?)([0-9]{3,7}(?:,[0-9]{3})*)/i);
  if (inrMatch) {
    const val = Number(inrMatch[1].replace(/,/g, ""));
    if (Number.isFinite(val) && val > 0) {
      return { amount: val, currency: "INR" };
    }
  }
  return { amount: 0, currency: "USD" };
}

function parseRepoFromUrl(repoUrl: string): string {
  const marker = "/repos/";
  const idx = repoUrl.indexOf(marker);
  return idx >= 0 ? repoUrl.slice(idx + marker.length) : "";
}

export async function discoverGitHubOpportunities(options: {
  mode: "github_bounties" | "algora";
  token?: string | null;
  limit?: number;
}): Promise<{
  items: DiscoveredOpportunityInput[];
  rateLimitRemaining: string | null;
  error?: string;
}> {
  const perPage = Math.min(options.limit ?? 10, 20);
  const query =
    options.mode === "algora"
      ? 'is:issue is:open ("algora.io/bounties" OR label:"💎 Bounty")'
      : "is:issue is:open label:bounty";

  const url = `https://api.github.com/search/issues?q=${encodeURIComponent(
    query
  )}&sort=updated&order=desc&per_page=${perPage}`;

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "LIMO-Platform/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(12000),
    cache: "no-store",
  });

  const rateLimitRemaining = res.headers.get("x-ratelimit-remaining");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      items: [],
      rateLimitRemaining,
      error: `GitHub API HTTP ${res.status}: ${text.slice(0, 200)}`,
    };
  }

  const payload = (await res.json()) as { items?: GitHubSearchIssue[] };
  const rawItems = payload.items ?? [];

  const items: DiscoveredOpportunityInput[] = rawItems.map((issue) => {
    const labels = (issue.labels || [])
      .map((l) => l.name || "")
      .filter(Boolean);
    const body = issue.body || "No detailed issue body provided.";
    const repoFullName = parseRepoFromUrl(issue.repository_url);
    const { amount, currency } = extractBountyAmount(issue.title, body, labels);
    const { category, difficulty, estimatedMinutes } =
      inferCategoryAndDifficulty(issue.title, body, labels);
    const sponsor = detectSponsorPayoutProfile({
      platformSlug: options.mode,
      title: issue.title,
      body,
      tags: labels,
      externalUrl: issue.html_url,
    });

    const alreadyAssigned = issue.assignee !== null;
    const isEligible = !issue.locked && issue.state === "open" && !alreadyAssigned;

    return {
      platform_slug: options.mode,
      external_id: `${repoFullName}#${issue.number}`,
      external_url: issue.html_url,
      title: issue.title,
      description: `${repoFullName} · #${issue.number} · ${issue.comments} comments`,
      problem_statement: body,
      category,
      difficulty,
      eligibility_status: !isEligible
        ? "ineligible"
        : options.token
          ? "eligible"
          : "eligible",
      eligibility_notes: alreadyAssigned
        ? "Issue already has an assignee on GitHub."
        : issue.locked
          ? "Issue is locked for external contributors."
          : options.token
            ? "Open issue ready for fork + PR submission after verification."
            : "Open issue discovered via public API. Add GitHub PAT in Vault for automated PR submission.",
      reward_amount: amount,
      reward_currency: currency,
      estimated_minutes: estimatedMinutes,
      deadline_at: null,
      submission_rules: {
        submission_mode: "github_pr",
        repository: repoFullName,
        issue_number: issue.number,
        requires_human_approval: true,
        requires_passing_tests: true,
        labels,
        sponsor_platform: sponsor.sponsorPlatform,
        sponsor_payout_rail: sponsor.payoutRail,
        sponsor_dashboard_url: sponsor.payoutSetupUrl,
      },
      tags: [repoFullName, ...labels].filter(Boolean).slice(0, 8),
      raw_payload: {
        id: issue.id,
        number: issue.number,
        repository: repoFullName,
        updated_at: issue.updated_at,
        comments: issue.comments,
      },
    };
  });

  return { items, rateLimitRemaining };
}

export async function submitGitHubPullRequest(params: {
  token: string;
  repository: string;
  issueNumber: number;
  title: string;
  summary: string;
  verificationHash: string;
  files: SolutionFileArtifact[];
}): Promise<{
  prNumber: number;
  prUrl: string;
  prState: string;
  headBranch: string;
  receiptPayload: Record<string, unknown>;
}> {
  const [owner, repo] = params.repository.split("/");
  if (!owner || !repo) {
    throw new Error(`Invalid GitHub repository "${params.repository}".`);
  }

  const headers = {
    Authorization: `Bearer ${params.token}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "User-Agent": "LIMO-Platform/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  // 1. Identify authenticated GitHub user & validate classic PAT scope
  const meRes = await fetch("https://api.github.com/user", {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!meRes.ok) {
    throw new Error(`GitHub authentication check failed (${meRes.status}).`);
  }
  const oauthScopes = meRes.headers.get("x-oauth-scopes");
  if (oauthScopes !== null) {
    const scopeList = oauthScopes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!scopeList.includes("repo") && !scopeList.includes("public_repo")) {
      throw new Error(
        "GitHub token is missing `public_repo` (or `repo`) scope required to fork repositories and open PRs."
      );
    }
  }
  const me = (await meRes.json()) as { login: string };

  // 2. Inspect target repository default branch
  const repoRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
    headers,
    signal: AbortSignal.timeout(10000),
  });
  if (!repoRes.ok) {
    throw new Error(
      `Unable to inspect repository ${params.repository} (${repoRes.status}).`
    );
  }
  const repoInfo = (await repoRes.json()) as {
    default_branch: string;
    permissions?: { push?: boolean };
  };
  const baseBranch = repoInfo.default_branch || "main";

  // 3. Ensure fork exists if user lacks direct push access
  let targetOwner = owner;
  if (!repoInfo.permissions?.push && me.login.toLowerCase() !== owner.toLowerCase()) {
    const forkRes = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/forks`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ default_branch_only: true }),
        signal: AbortSignal.timeout(12000),
      }
    );
    if (!forkRes.ok) {
      throw new Error(
        `Failed to fork ${params.repository} for PR submission (${forkRes.status}).`
      );
    }
    const forkData = (await forkRes.json()) as { owner: { login: string } };
    targetOwner = forkData.owner.login;
  }

  // 4. Resolve base commit SHA (retry briefly if GitHub is still provisioning a fresh fork)
  let refRes: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    refRes = await fetch(
      `https://api.github.com/repos/${targetOwner}/${repo}/git/ref/heads/${baseBranch}`,
      { headers, signal: AbortSignal.timeout(10000) }
    );
    if (refRes.ok) break;
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (!refRes || !refRes.ok) {
    throw new Error(
      `Fork branch ${targetOwner}/${repo}:${baseBranch} not ready yet (${refRes?.status ?? "timeout"}). Retry in a few seconds.`
    );
  }
  const refData = (await refRes.json()) as { object: { sha: string } };
  const branchName = `limo/fix-${params.issueNumber}-${Date.now().toString(36)}`;

  const createRefRes = await fetch(
    `https://api.github.com/repos/${targetOwner}/${repo}/git/refs`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        ref: `refs/heads/${branchName}`,
        sha: refData.object.sha,
      }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!createRefRes.ok) {
    const errText = await createRefRes.text();
    throw new Error(`Failed to create PR branch: ${errText.slice(0, 200)}`);
  }

  // 5. Commit verified solution artifacts (passing existing sha if updating an existing path)
  for (const file of params.files.slice(0, 5)) {
    const safePath = file.path.replace(/^\/+/, "");
    let existingSha: string | undefined;
    const checkRes = await fetch(
      `https://api.github.com/repos/${targetOwner}/${repo}/contents/${safePath}?ref=${encodeURIComponent(
        branchName
      )}`,
      { headers, signal: AbortSignal.timeout(8000) }
    );
    if (checkRes.ok) {
      const existing = (await checkRes.json()) as { sha?: string };
      if (existing.sha) existingSha = existing.sha;
    }

    const putRes = await fetch(
      `https://api.github.com/repos/${targetOwner}/${repo}/contents/${safePath}`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({
          message: `chore(limo): verified solution for #${params.issueNumber}`,
          content: Buffer.from(file.content, "utf8").toString("base64"),
          branch: branchName,
          ...(existingSha ? { sha: existingSha } : {}),
        }),
        signal: AbortSignal.timeout(10000),
      }
    );
    if (!putRes.ok) {
      const errText = await putRes.text();
      throw new Error(
        `Failed committing ${safePath} to PR branch (${putRes.status}): ${errText.slice(0, 180)}`
      );
    }
  }

  // 6. Open Draft Pull Request for maintainer review
  const headRef =
    targetOwner === owner ? branchName : `${targetOwner}:${branchName}`;
  const prRes = await fetch(
    `https://api.github.com/repos/${owner}/${repo}/pulls`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: `[LIMO Verified] Fix #${params.issueNumber}: ${params.title.slice(0, 120)}`,
        head: headRef,
        base: baseBranch,
        draft: true,
        body: [
          `Fixes #${params.issueNumber}`,
          "",
          "### Verified Solution Summary",
          params.summary,
          "",
          `- **Verification SHA-256**: \`${params.verificationHash}\``,
          "- **Submitted via**: LIMO Automated Task Solver (Owner Approved)",
        ].join("\n"),
      }),
      signal: AbortSignal.timeout(12000),
    }
  );

  if (!prRes.ok) {
    const errText = await prRes.text();
    throw new Error(`GitHub PR creation failed (${prRes.status}): ${errText.slice(0, 250)}`);
  }

  const prData = (await prRes.json()) as {
    number: number;
    html_url: string;
    state: string;
    id: number;
  };

  return {
    prNumber: prData.number,
    prUrl: prData.html_url,
    prState: prData.state,
    headBranch: headRef,
    receiptPayload: {
      github_pr_id: prData.id,
      pr_number: prData.number,
      repository: params.repository,
      head: headRef,
      draft: true,
    },
  };
}

export async function syncGitHubPullRequestStatus(params: {
  token?: string | null;
  repository: string;
  prNumber: number;
}): Promise<{
  status: "submitted" | "accepted" | "rejected";
  merged: boolean;
  detectedRewardUrl: string | null;
  raw: Record<string, unknown>;
}> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "LIMO-Platform/1.0",
  };
  if (params.token) {
    headers.Authorization = `Bearer ${params.token}`;
  }

  const res = await fetch(
    `https://api.github.com/repos/${params.repository}/pulls/${params.prNumber}`,
    { headers, signal: AbortSignal.timeout(10000), cache: "no-store" }
  );

  if (!res.ok) {
    throw new Error(`GitHub PR sync HTTP ${res.status}`);
  }

  const pr = (await res.json()) as {
    state: string;
    merged: boolean;
    merged_at: string | null;
    closed_at: string | null;
    html_url?: string;
  };

  let detectedRewardUrl: string | null = null;
  if (pr.merged) {
    const commentsRes = await fetch(
      `https://api.github.com/repos/${params.repository}/issues/${params.prNumber}/comments?per_page=20`,
      { headers, signal: AbortSignal.timeout(8000), cache: "no-store" }
    ).catch(() => null);
    if (commentsRes?.ok) {
      const comments = (await commentsRes.json()) as Array<{ body?: string }>;
      for (const c of comments) {
        const match = c.body?.match(
          /https:\/\/(?:console\.)?(?:algora\.io|app\.opire\.dev|opire\.dev|polar\.sh)\/[^\s)>"]+/i
        );
        if (match) {
          detectedRewardUrl = match[0];
          break;
        }
      }
    }
    return {
      status: "accepted",
      merged: true,
      detectedRewardUrl: detectedRewardUrl || pr.html_url || null,
      raw: pr,
    };
  }
  if (pr.state === "closed" && !pr.merged) {
    return {
      status: "rejected",
      merged: false,
      detectedRewardUrl: null,
      raw: pr,
    };
  }
  return {
    status: "submitted",
    merged: false,
    detectedRewardUrl: null,
    raw: pr,
  };
}
