import { NextResponse } from "next/server";
import { redactWorkspacePaymentFields } from "@/lib/security/mask";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";

const EmergencyStopSchema = z.object({
  engaged: z.boolean(),
  reason: z.string().max(300).optional(),
});

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureWorkspaceInitialized(supabase, user);

  const body = await request.json().catch(() => null);
  const parsed = EmergencyStopSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid emergency stop payload" }, { status: 400 });
  }

  const { engaged, reason } = parsed.data;

  const { data: workspace, error } = await supabase
    .from("limo_workspaces")
    .update({
      emergency_stop: engaged,
      emergency_stop_reason: engaged
        ? reason || "Manual operator Emergency Stop engaged"
        : null,
      emergency_stopped_at: engaged ? new Date().toISOString() : null,
    })
    .eq("user_id", user.id)
    .select("*")
    .single();

  if (error || !workspace) {
    return NextResponse.json(
      { error: error?.message || "Failed to update Emergency Stop" },
      { status: 500 }
    );
  }

  if (engaged) {
    await supabase
      .from("limo_tasks")
      .update({
        status: "halted",
        worker_notes: "Halted immediately by Emergency Stop.",
      })
      .eq("user_id", user.id)
      .in("status", ["queued", "analyzing", "developing", "testing"]);
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: engaged ? "automation.emergency_stop_engaged" : "automation.emergency_stop_released",
    severity: engaged ? "critical" : "security",
    entityType: "workspace",
    entityId: workspace.id,
    summary: engaged
      ? `EMERGENCY STOP ENGAGED: ${workspace.emergency_stop_reason}`
      : "Emergency Stop released by operator.",
  });

  return NextResponse.json({
    workspace: redactWorkspacePaymentFields(workspace),
  });
}
