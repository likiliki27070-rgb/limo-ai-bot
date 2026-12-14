import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import { solveTaskWithVerification } from "@/lib/solver/engine";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: opportunityId } = await context.params;
  const workspace = await ensureWorkspaceInitialized(supabase, user);
  if (workspace.emergency_stop) {
    return NextResponse.json(
      { error: "Emergency Stop is active. Release Emergency Stop before queuing tasks." },
      { status: 409 }
    );
  }

  const { data: opp, error: oppErr } = await supabase
    .from("limo_opportunities")
    .select("*")
    .eq("id", opportunityId)
    .eq("user_id", user.id)
    .single();

  if (oppErr || !opp) {
    return NextResponse.json({ error: "Opportunity not found" }, { status: 404 });
  }

  if (opp.eligibility_status === "expired" || opp.eligibility_status === "ineligible") {
    return NextResponse.json(
      { error: `Cannot queue ${opp.eligibility_status} opportunity.` },
      { status: 400 }
    );
  }

  const body = (await request.json().catch(() => ({}))) as { solveNow?: boolean };

  const { data: task, error: taskErr } = await supabase
    .from("limo_tasks")
    .upsert(
      {
        user_id: user.id,
        opportunity_id: opp.id,
        priority_rank: Math.round(Number(opp.priority_score) || 50),
        status: "queued",
      },
      { onConflict: "user_id,opportunity_id" }
    )
    .select("*")
    .single();

  if (taskErr || !task) {
    return NextResponse.json(
      { error: taskErr?.message || "Failed to queue task" },
      { status: 500 }
    );
  }

  await supabase
    .from("limo_opportunities")
    .update({ status: "queued" })
    .eq("id", opp.id);

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "task.queued",
    severity: "info",
    entityType: "task",
    entityId: task.id,
    summary: `Queued opportunity "${opp.title}" (${opp.platform_slug})`,
  });

  if (body.solveNow) {
    const solved = await solveTaskWithVerification({
      supabase,
      userId: user.id,
      workspace,
      task,
      opportunity: opp,
    });
    return NextResponse.json(solved);
  }

  return NextResponse.json({ task });
}
