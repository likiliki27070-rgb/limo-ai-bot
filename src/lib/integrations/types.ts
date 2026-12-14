import { sha256Hex } from "@/lib/security/vault";
import type { OpportunityRow, PlatformSlug } from "@/types/limo";
import type { Json } from "@/types/database";

export interface DiscoveredOpportunityInput {
  platform_slug: PlatformSlug;
  external_id: string;
  external_url: string;
  title: string;
  description: string;
  problem_statement: string;
  category: OpportunityRow["category"];
  difficulty: OpportunityRow["difficulty"];
  eligibility_status: OpportunityRow["eligibility_status"];
  eligibility_notes: string | null;
  reward_amount: number;
  reward_currency: string;
  estimated_minutes: number;
  deadline_at: string | null;
  submission_rules: Record<string, unknown>;
  tags: string[];
  raw_payload: Record<string, unknown>;
}

export function computeOpportunityDedupeHash(
  platformSlug: PlatformSlug,
  externalId: string,
  externalUrl: string
): string {
  const normalizedUrl = externalUrl.trim().toLowerCase().replace(/\/+$/, "");
  return sha256Hex(`${platformSlug}::${externalId.trim()}::${normalizedUrl}`);
}

export function estimateRewardInr(
  amount: number,
  currency: string,
  inrPerUsd = 84.5
): number {
  const c = currency.toUpperCase();
  if (c === "INR") return Number(amount.toFixed(2));
  if (c === "EUR") return Number((amount * inrPerUsd * 1.08).toFixed(2));
  if (c === "GBP") return Number((amount * inrPerUsd * 1.26).toFixed(2));
  return Number((amount * inrPerUsd).toFixed(2));
}

export function computePriorityScore(params: {
  rewardInr: number;
  difficulty: OpportunityRow["difficulty"];
  estimatedMinutes: number;
  deadlineAt: string | null;
  eligibilityStatus: OpportunityRow["eligibility_status"];
}): number {
  if (
    params.eligibilityStatus === "expired" ||
    params.eligibilityStatus === "ineligible"
  ) {
    return 0;
  }

  const rewardScore = Math.min(60, Math.log10(Math.max(params.rewardInr, 100)) * 12);
  const difficultyBonus =
    params.difficulty === "easy"
      ? 22
      : params.difficulty === "medium"
        ? 16
        : params.difficulty === "hard"
          ? 10
          : 5;
  const speedBonus = Math.max(0, 18 - params.estimatedMinutes / 10);

  let urgencyBonus = 0;
  if (params.deadlineAt) {
    const hoursLeft =
      (new Date(params.deadlineAt).getTime() - Date.now()) / (1000 * 60 * 60);
    if (hoursLeft <= 0) return 0;
    if (hoursLeft <= 48) urgencyBonus = 12;
    else if (hoursLeft <= 168) urgencyBonus = 6;
  }

  const authPenalty = params.eligibilityStatus === "needs_auth" ? -15 : 0;
  return Number(
    Math.max(
      1,
      Math.min(100, rewardScore + difficultyBonus + speedBonus + urgencyBonus + authPenalty)
    ).toFixed(2)
  );
}

export function inferCategoryAndDifficulty(
  title: string,
  body: string,
  tags: string[]
): {
  category: OpportunityRow["category"];
  difficulty: OpportunityRow["difficulty"];
  estimatedMinutes: number;
} {
  const haystack = `${title} ${body} ${tags.join(" ")}`.toLowerCase();

  let category: OpportunityRow["category"] = "other";
  if (/bug|fix|error|crash|regression|broken/.test(haystack)) {
    category = "bug_fix";
  } else if (/security|cve|xss|csrf|ssrf|injection|auth/.test(haystack)) {
    category = "security_scope";
  } else if (/perf|latency|memory|optimiz|benchmark/.test(haystack)) {
    category = "optimization";
  } else if (/algorithm|dp|graph|codeforces|greedy/.test(haystack)) {
    category = "algorithm";
  } else if (/feature|implement|support|integration|bounty|algora/.test(haystack)) {
    category = "feature_bounty";
  }

  let difficulty: OpportunityRow["difficulty"] = "medium";
  let estimatedMinutes = 45;
  if (/good first issue|easy|beginner|typo|docs|simple/.test(haystack)) {
    difficulty = "easy";
    estimatedMinutes = 20;
  } else if (/hard|complex|architecture|distributed|kernel|compiler/.test(haystack)) {
    difficulty = "hard";
    estimatedMinutes = 90;
  } else if (/expert|critical|consensus|cryptograph/.test(haystack)) {
    difficulty = "expert";
    estimatedMinutes = 150;
  }

  return { category, difficulty, estimatedMinutes };
}

export function toOpportunityInsertRow(
  userId: string,
  item: DiscoveredOpportunityInput,
  inrPerUsd: number
) {
  const isExpired =
    item.deadline_at !== null &&
    new Date(item.deadline_at).getTime() <= Date.now();
  const eligibilityStatus: OpportunityRow["eligibility_status"] = isExpired
    ? "expired"
    : item.eligibility_status;

  const rewardInr = estimateRewardInr(
    item.reward_amount,
    item.reward_currency,
    inrPerUsd
  );

  const priorityScore = computePriorityScore({
    rewardInr,
    difficulty: item.difficulty,
    estimatedMinutes: item.estimated_minutes,
    deadlineAt: item.deadline_at,
    eligibilityStatus,
  });

  return {
    user_id: userId,
    platform_slug: item.platform_slug,
    external_id: item.external_id,
    external_url: item.external_url,
    dedupe_hash: computeOpportunityDedupeHash(
      item.platform_slug,
      item.external_id,
      item.external_url
    ),
    title: item.title.slice(0, 240),
    description: item.description.slice(0, 4000),
    problem_statement: item.problem_statement.slice(0, 16000),
    category: item.category,
    difficulty: item.difficulty,
    eligibility_status: eligibilityStatus,
    eligibility_notes: item.eligibility_notes,
    reward_amount: item.reward_amount,
    reward_currency: item.reward_currency,
    reward_inr_estimate: rewardInr,
    estimated_minutes: item.estimated_minutes,
    priority_score: priorityScore,
    deadline_at: item.deadline_at,
    submission_rules: item.submission_rules as Json,
    tags: item.tags.slice(0, 12),
    raw_payload: item.raw_payload as Json,
    status: (isExpired ? "expired" : "discovered") as OpportunityRow["status"],
  };
}
