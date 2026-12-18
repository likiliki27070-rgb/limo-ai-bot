import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { redactWorkspacePaymentFields } from "@/lib/security/mask";
import { isValidUpiVpa, normalizeUpiVpa } from "@/lib/security/vault";
import { appendAuditLog, ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";

const UpdateWorkspaceSchema = z.object({
  display_name: z.string().min(2).max(80).optional(),
  default_upi_vpa: z.string().nullable().optional(),
  auto_discover_enabled: z.boolean().optional(),
  auto_solve_enabled: z.boolean().optional(),
  require_submission_approval: z.boolean().optional(),
  require_payout_approval: z.boolean().optional(),
  max_concurrent_tasks: z.number().int().min(1).max(10).optional(),
  preferred_ai_model: z.string().min(3).max(100).optional(),
  inr_per_usd: z.number().positive().max(1000).optional(),
});

export async function PATCH(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  await ensureWorkspaceInitialized(supabase, user);

  const body = await request.json().catch(() => null);
  const parsed = UpdateWorkspaceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid settings payload", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const updates = { ...parsed.data };
  if (updates.default_upi_vpa !== undefined) {
    const cleanInput = updates.default_upi_vpa?.trim() ?? "";
    if (!cleanInput) {
      updates.default_upi_vpa = null;
    } else {
      if (!isValidUpiVpa(cleanInput)) {
        return NextResponse.json(
          { error: "Invalid UPI VPA format." },
          { status: 400 }
        );
      }
      updates.default_upi_vpa = normalizeUpiVpa(cleanInput);
    }
  }

  const { data: workspace, error } = await supabase
    .from("limo_workspaces")
    .update(updates)
    .eq("user_id", user.id)
    .select("*")
    .single();

  if (error || !workspace) {
    return NextResponse.json(
      { error: error?.message || "Failed to update settings" },
      { status: 500 }
    );
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "workspace.settings_updated",
    severity: "info",
    entityType: "workspace",
    entityId: workspace.id,
    summary: "Updated LIMO automation & payment preferences.",
    metadata: {
      ...updates,
      ...(updates.default_upi_vpa !== undefined
        ? { default_upi_vpa: updates.default_upi_vpa ? "••••••••" : null }
        : {}),
    },
  });

  return NextResponse.json({
    workspace: redactWorkspacePaymentFields(workspace),
  });
}
