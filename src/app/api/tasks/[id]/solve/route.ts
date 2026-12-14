import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import { solveTaskWithVerification } from "@/lib/solver/engine";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id: taskId } = await context.params;
  const workspace = await ensureWorkspaceInitialized(supabase, user);

  if (workspace.emergency_stop) {
    return NextResponse.json(
      { error: "Emergency Stop is active. Solver execution halted." },
      { status: 409 }
    );
  }

  const { data: task, error: taskErr } = await supabase
    .from("limo_tasks")
    .select("*")
    .eq("id", taskId)
    .eq("user_id", user.id)
    .single();

  if (taskErr || !task) {
    return NextResponse.json({ error: "Task not found" }, { status: 404 });
  }

  const { data: opp, error: oppErr } = await supabase
    .from("limo_opportunities")
    .select("*")
    .eq("id", task.opportunity_id)
    .eq("user_id", user.id)
    .single();

  if (oppErr || !opp) {
    return NextResponse.json({ error: "Opportunity not found" }, { status: 404 });
  }

  const result = await solveTaskWithVerification({
    supabase,
    userId: user.id,
    workspace,
    task,
    opportunity: opp,
  });

  return NextResponse.json(result);
}
