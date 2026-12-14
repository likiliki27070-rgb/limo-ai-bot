import { FatalError, RetryableError } from "workflow";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { runDiscoveryForUser, syncSubmissionsAndPayoutsForUser } from "@/lib/automation/engine";
import { solveTaskWithVerification } from "@/lib/solver/engine";

async function stepDiscoverOpportunities(userId: string) {
  "use step";
  console.log(`[LIMO Workflow] Running scheduled discovery for user ${userId}`);
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new FatalError("SUPABASE_SERVICE_ROLE_KEY is required for background workflow steps.");
  }

  const { data: workspace } = await admin
    .from("limo_workspaces")
    .select("*")
    .eq("user_id", userId)
    .single();

  if (!workspace) {
    throw new FatalError(`Workspace not found for user ${userId}`);
  }
  if (workspace.emergency_stop) {
    console.warn(`[LIMO Workflow] Halted by Emergency Stop for user ${userId}`);
    return { halted: true, discoveredCount: 0 };
  }

  const res = await runDiscoveryForUser({
    supabase: admin,
    userId,
    workspace,
    triggerType: "workflow",
  });
  return { halted: res.halted, discoveredCount: res.discoveredCount };
}

async function stepSolveTask(userId: string, taskId: string) {
  "use step";
  console.log(`[LIMO Workflow] Solving task ${taskId} for user ${userId}`);
  const admin = createSupabaseAdminClient();
  if (!admin) {
    throw new FatalError("SUPABASE_SERVICE_ROLE_KEY is required for workflow task solving.");
  }

  const { data: workspace } = await admin
    .from("limo_workspaces")
    .select("*")
    .eq("user_id", userId)
    .single();

  const { data: task } = await admin
    .from("limo_tasks")
    .select("*")
    .eq("id", taskId)
    .eq("user_id", userId)
    .single();

  if (!workspace || !task) {
    throw new FatalError("Workspace or task missing.");
  }
  if (workspace.emergency_stop) {
    return { status: "halted", submissionId: null };
  }

  const { data: opp } = await admin
    .from("limo_opportunities")
    .select("*")
    .eq("id", task.opportunity_id)
    .single();

  if (!opp) {
    throw new FatalError("Referenced opportunity missing.");
  }

  const result = await solveTaskWithVerification({
    supabase: admin,
    userId,
    workspace,
    task,
    opportunity: opp,
  });

  if (result.task.status === "failed" && result.task.last_error?.includes("rate")) {
    throw new RetryableError(result.task.last_error, { retryAfter: "2m" });
  }

  return {
    status: result.task.status,
    submissionId: result.submissionId,
  };
}

async function stepSyncReceipts(userId: string) {
  "use step";
  console.log(`[LIMO Workflow] Syncing submissions & payouts for user ${userId}`);
  const admin = createSupabaseAdminClient();
  if (!admin) return { syncedSubmissions: 0, syncedPayouts: 0 };

  const { data: workspace } = await admin
    .from("limo_workspaces")
    .select("*")
    .eq("user_id", userId)
    .single();

  if (!workspace) return { syncedSubmissions: 0, syncedPayouts: 0 };
  return syncSubmissionsAndPayoutsForUser({
    supabase: admin,
    userId,
    workspace,
  });
}

export async function limoTaskWorkflow(userId: string, taskId: string) {
  "use workflow";
  console.log(`[LIMO Workflow] Starting durable solve workflow for task ${taskId}`);
  const solveResult = await stepSolveTask(userId, taskId);
  const syncResult = await stepSyncReceipts(userId);
  return { solveResult, syncResult };
}

export async function limoFullCycleWorkflow(userId: string) {
  "use workflow";
  console.log(`[LIMO Workflow] Starting full discovery + sync cycle for user ${userId}`);
  const discovery = await stepDiscoverOpportunities(userId);
  const syncResult = await stepSyncReceipts(userId);
  return { discovery, syncResult };
}
