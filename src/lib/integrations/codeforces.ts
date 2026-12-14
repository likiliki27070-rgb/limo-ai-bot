import type { DiscoveredOpportunityInput } from "./types";

interface CodeforcesProblem {
  contestId?: number;
  index: string;
  name: string;
  type: string;
  points?: number;
  rating?: number;
  tags: string[];
}

interface CodeforcesContest {
  id: number;
  name: string;
  phase: string;
  durationSeconds: number;
  startTimeSeconds?: number;
}

export async function discoverCodeforcesOpportunities(options?: {
  limit?: number;
}): Promise<{
  items: DiscoveredOpportunityInput[];
  error?: string;
}> {
  const limit = Math.min(options?.limit ?? 8, 15);

  const [problemsRes, contestsRes] = await Promise.all([
    fetch("https://codeforces.com/api/problemset.problems", {
      signal: AbortSignal.timeout(12000),
      cache: "no-store",
    }),
    fetch("https://codeforces.com/api/contest.list?gym=false", {
      signal: AbortSignal.timeout(12000),
      cache: "no-store",
    }),
  ]);

  if (!problemsRes.ok) {
    return {
      items: [],
      error: `Codeforces API HTTP ${problemsRes.status}`,
    };
  }

  const probPayload = (await problemsRes.json()) as {
    status: string;
    result?: { problems: CodeforcesProblem[] };
    comment?: string;
  };

  if (probPayload.status !== "OK" || !probPayload.result?.problems) {
    return {
      items: [],
      error: probPayload.comment || "Codeforces returned non-OK status",
    };
  }

  let activeContests: CodeforcesContest[] = [];
  if (contestsRes.ok) {
    const contestPayload = (await contestsRes.json()) as {
      status: string;
      result?: CodeforcesContest[];
    };
    if (contestPayload.status === "OK" && contestPayload.result) {
      activeContests = contestPayload.result.filter(
        (c) => c.phase === "BEFORE" || c.phase === "CODING"
      );
    }
  }

  const contestNameMap = new Map<number, string>();
  activeContests.forEach((c) => contestNameMap.set(c.id, c.name));

  // Filter rated algorithmic tasks (800 - 1600) with clear tags
  const candidates = probPayload.result.problems
    .filter(
      (p) =>
        typeof p.contestId === "number" &&
        typeof p.rating === "number" &&
        p.rating >= 800 &&
        p.rating <= 1600 &&
        p.tags.length > 0
    )
    .slice(0, limit);

  const items: DiscoveredOpportunityInput[] = candidates.map((problem) => {
    const contestId = problem.contestId!;
    const externalId = `${contestId}${problem.index}`;
    const url = `https://codeforces.com/problemset/problem/${contestId}/${problem.index}`;
    const rating = problem.rating ?? 1000;
    const difficulty =
      rating <= 1000
        ? "easy"
        : rating <= 1400
          ? "medium"
          : rating <= 1800
            ? "hard"
            : "expert";

    return {
      platform_slug: "codeforces",
      external_id: externalId,
      external_url: url,
      title: `Codeforces ${externalId}: ${problem.name}`,
      description: `Competitive algorithmic challenge · Rating ${rating} · Tags: ${problem.tags.join(", ")}`,
      problem_statement: [
        `Platform: Codeforces Problemset (${externalId})`,
        `Problem Name: ${problem.name}`,
        `Official URL: ${url}`,
        `Difficulty Rating: ${rating}`,
        `Algorithmic Tags: ${problem.tags.join(", ")}`,
        `Contest Reference: ${contestNameMap.get(contestId) || `Contest #${contestId}`}`,
        "",
        "Requirements:",
        "- Implement an optimal solution adhering to standard Codeforces stdin/stdout constraints.",
        "- Provide deterministic unit tests verifying sample and boundary cases.",
        "- Note: Codeforces Terms of Service disallow automated bot submissions; LIMO prepares a verified solution bundle for manual submission.",
      ].join("\n"),
      category: "algorithm",
      difficulty,
      eligibility_status: "eligible",
      eligibility_notes:
        "Discovered via Codeforces Official API. Automated sandbox verification enabled; submission exported as ToS-compliant verified bundle.",
      reward_amount: 0,
      reward_currency: "USD",
      estimated_minutes: difficulty === "easy" ? 20 : 35,
      deadline_at: null,
      submission_rules: {
        submission_mode: "manual_verified_bundle",
        contest_id: contestId,
        problem_index: problem.index,
        rating,
        tos_compliant_manual_submit: true,
      },
      tags: ["codeforces", `rating-${rating}`, ...problem.tags].slice(0, 8),
      raw_payload: {
        contestId,
        index: problem.index,
        rating,
        tags: problem.tags,
        type: problem.type,
      },
    };
  });

  return { items };
}
