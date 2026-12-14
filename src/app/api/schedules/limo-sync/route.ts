import { NextResponse } from "next/server";
import { metric } from "@vercel/functions";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  runDiscoveryForUser,
  runSolveQueueForUser,
  syncSubmissionsAndPayoutsForUser,
} from "@/lib/automation/engine";

export async function POST(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = request.headers.get("authorization");

  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const admin = createSupabaseAdminClient();
  if (!admin) {
    return NextResponse.json(
      {
        ok: false,
        skipped: true,
        reason: "SUPABASE_SERVICE_ROLE_KEY not configured for headless schedule runs.",
      },
      { status: 200 }
    );
  }

  const { data: workspaces } = await admin
    .from("limo_workspaces")
    .select("*")
    .eq("emergency_stop", false)
    .eq("auto_discover_enabled", true);

  let processedWorkspaces = 0;
  for (const ws of workspaces ?? []) {
    await runDiscoveryForUser({
      supabase: admin,
      userId: ws.user_id,
      workspace: ws,
      triggerType: "schedule",
    });

    if (ws.auto_solve_enabled) {
      await runSolveQueueForUser({
        supabase: admin,
        userId: ws.user_id,
        workspace: ws,
        maxTasks: ws.max_concurrent_tasks,
      });
    }

    await syncSubmissionsAndPayoutsForUser({
      supabase: admin,
      userId: ws.user_id,
      workspace: ws,
    });

    processedWorkspaces += 1;
  }

  metric("limo.schedule.sync", 1, { outcome: "ok" });
  return NextResponse.json({ ok: true, processedWorkspaces });
}
