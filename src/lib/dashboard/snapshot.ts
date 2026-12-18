import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type {
  DashboardSnapshot,
  PlatformPerformanceMetric,
  PlatformSlug,
  SolutionRow,
  VaultCredentialSummary,
} from "@/types/limo";
import { ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import {
  redactAuditLog,
  redactPayoutAccount,
  redactPayoutTransaction,
  redactReward,
  redactWorkspacePaymentFields,
} from "@/lib/security/mask";

export async function loadDashboardSnapshot(
  supabase: SupabaseClient<Database>,
  user: User
): Promise<DashboardSnapshot> {
  const workspace = await ensureWorkspaceInitialized(supabase, user);

  const [
    platformsRes,
    opportunitiesRes,
    tasksRes,
    solutionsRes,
    submissionsRes,
    rewardsRes,
    payoutAccountsRes,
    payoutTxRes,
    vaultRes,
    runsRes,
    auditRes,
  ] = await Promise.all([
    supabase
      .from("limo_platforms")
      .select("*")
      .eq("user_id", user.id)
      .order("slug"),
    supabase
      .from("limo_opportunities")
      .select("*")
      .eq("user_id", user.id)
      .order("priority_score", { ascending: false })
      .order("discovered_at", { ascending: false })
      .limit(100),
    supabase
      .from("limo_tasks")
      .select("*")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(100),
    supabase
      .from("limo_solutions")
      .select("*")
      .eq("user_id", user.id)
      .order("version", { ascending: false })
      .limit(200),
    supabase
      .from("limo_submissions")
      .select("*")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false })
      .limit(100),
    supabase
      .from("limo_rewards")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("limo_payout_accounts")
      .select("*")
      .eq("user_id", user.id)
      .order("is_default", { ascending: false }),
    supabase
      .from("limo_payout_transactions")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("limo_vault_credentials")
      .select(
        "id, provider_slug, label, key_hint, metadata, is_sandbox, status, last_verified_at, updated_at"
      )
      .eq("user_id", user.id),
    supabase
      .from("limo_automation_runs")
      .select("*")
      .eq("user_id", user.id)
      .order("started_at", { ascending: false })
      .limit(25),
    supabase
      .from("limo_audit_logs")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  const platforms = platformsRes.data ?? [];
  const opportunities = opportunitiesRes.data ?? [];
  const rawTasks = tasksRes.data ?? [];
  const solutions = solutionsRes.data ?? [];
  const rawSubmissions = submissionsRes.data ?? [];
  const rewards = rewardsRes.data ?? [];
  const payoutAccounts = payoutAccountsRes.data ?? [];
  const payoutTransactions = payoutTxRes.data ?? [];
  const vaultCredentials = (vaultRes.data ?? []) as unknown as VaultCredentialSummary[];
  const automationRuns = runsRes.data ?? [];
  const auditLogs = auditRes.data ?? [];

  const oppMap = new Map(opportunities.map((o) => [o.id, o]));
  const solutionsByTask = new Map<string, SolutionRow[]>();
  for (const sol of solutions) {
    const arr = solutionsByTask.get(sol.task_id) ?? [];
    arr.push(sol);
    solutionsByTask.set(sol.task_id, arr);
  }
  const solutionMap = new Map(solutions.map((s) => [s.id, s]));

  const tasks = rawTasks.map((t) => {
    const taskSolutions = (solutionsByTask.get(t.id) ?? []).sort(
      (a, b) => b.version - a.version
    );
    return {
      ...t,
      opportunity: oppMap.get(t.opportunity_id) ?? null,
      latestSolution: taskSolutions[0] ?? null,
      solutions: taskSolutions,
    };
  });

  const submissions = rawSubmissions.map((s) => ({
    ...s,
    opportunity: oppMap.get(s.opportunity_id) ?? null,
    solution: solutionMap.get(s.solution_id) ?? null,
  }));

  const confirmedRewards = rewards.filter(
    (r) =>
      r.status === "confirmed" ||
      r.status === "payout_queued" ||
      r.status === "paid"
  );

  const confirmedRewardsUsd = confirmedRewards
    .filter((r) => r.currency === "USD")
    .reduce((acc, r) => acc + Number(r.gross_amount), 0);

  const confirmedRewardsInr = confirmedRewards.reduce(
    (acc, r) => acc + Number(r.inr_equivalent),
    0
  );

  const sponsorSettledInr = confirmedRewards
    .filter((r) => {
      if (r.status !== "paid") return false;
      const payload = (r.confirmation_payload ?? {}) as Record<string, unknown>;
      return payload.settled_via === "sponsor_direct";
    })
    .reduce((acc, r) => acc + Number(r.inr_equivalent), 0);

  const liveBankSettledInr = payoutTransactions
    .filter((tx) => tx.status === "processed" && tx.provider_mode === "live")
    .reduce((acc, tx) => acc + Number(tx.amount_inr), 0);

  const sandboxSimulatedInr = payoutTransactions
    .filter((tx) => tx.status === "processed" && tx.provider_mode === "sandbox")
    .reduce((acc, tx) => acc + Number(tx.amount_inr), 0);

  const completedPaymentsInr = payoutTransactions
    .filter((tx) => tx.status === "processed")
    .reduce((acc, tx) => acc + Number(tx.amount_inr), 0);

  const pendingPaymentsInr = payoutTransactions
    .filter(
      (tx) =>
        tx.status === "initiated" ||
        tx.status === "queued" ||
        tx.status === "processing"
    )
    .reduce((acc, tx) => acc + Number(tx.amount_inr), 0);

  const availableBalanceInr = Math.max(
    0,
    Number(
      (
        confirmedRewardsInr -
        completedPaymentsInr -
        pendingPaymentsInr -
        sponsorSettledInr
      ).toFixed(2)
    )
  );

  const metrics = {
    availableOpportunities: opportunities.filter(
      (o) => o.eligibility_status === "eligible" && o.status === "discovered"
    ).length,
    activeTasks: rawTasks.filter((t) =>
      ["queued", "analyzing", "developing", "testing"].includes(t.status)
    ).length,
    completedTasks: rawTasks.filter((t) => t.status === "verified").length,
    pendingSubmissions: rawSubmissions.filter((s) =>
      ["awaiting_approval", "ready", "submitted"].includes(s.submission_status)
    ).length,
    acceptedSubmissions: rawSubmissions.filter(
      (s) => s.submission_status === "accepted"
    ).length,
    rejectedSubmissions: rawSubmissions.filter(
      (s) =>
        s.submission_status === "rejected" ||
        s.approval_status === "rejected_by_user"
    ).length,
    confirmedRewardsUsd: Number(confirmedRewardsUsd.toFixed(2)),
    confirmedRewardsInr: Number(confirmedRewardsInr.toFixed(2)),
    availableBalanceInr,
    pendingPaymentsInr: Number(pendingPaymentsInr.toFixed(2)),
    completedPaymentsInr: Number(completedPaymentsInr.toFixed(2)),
    sponsorSettledInr: Number(sponsorSettledInr.toFixed(2)),
    liveBankSettledInr: Number(liveBankSettledInr.toFixed(2)),
    sandboxSimulatedInr: Number(sandboxSimulatedInr.toFixed(2)),
  };

  const platformPerformance: PlatformPerformanceMetric[] = platforms.map((p) => {
    const slug = p.slug as PlatformSlug;
    const pOpps = opportunities.filter((o) => o.platform_slug === slug);
    const pSubs = rawSubmissions.filter((s) => s.platform_slug === slug);
    const pRew = confirmedRewards.filter((r) => r.platform_slug === slug);
    return {
      platform_slug: slug,
      display_name: p.display_name,
      status: p.status,
      discovered_count: pOpps.length,
      eligible_count: pOpps.filter((o) => o.eligibility_status === "eligible")
        .length,
      solved_count: pOpps.filter((o) =>
        ["solved", "submitted", "accepted"].includes(o.status)
      ).length,
      submitted_count: pSubs.filter((s) =>
        ["submitted", "accepted", "rejected"].includes(s.submission_status)
      ).length,
      accepted_count: pSubs.filter((s) => s.submission_status === "accepted")
        .length,
      rejected_count: pSubs.filter((s) => s.submission_status === "rejected")
        .length,
      confirmed_inr: Number(
        pRew.reduce((acc, r) => acc + Number(r.inr_equivalent), 0).toFixed(2)
      ),
    };
  });

  return {
    workspace: redactWorkspacePaymentFields(workspace),
    metrics,
    platforms,
    platformPerformance,
    opportunities,
    tasks,
    submissions,
    rewards: rewards.map(redactReward),
    payoutAccounts: payoutAccounts.map(redactPayoutAccount),
    payoutTransactions: payoutTransactions.map(redactPayoutTransaction),
    vaultCredentials,
    automationRuns,
    auditLogs: auditLogs.map(redactAuditLog),
  };
}
