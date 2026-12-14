import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import { runDiscoveryForUser } from "@/lib/automation/engine";

export async function POST() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const workspace = await ensureWorkspaceInitialized(supabase, user);
  const result = await runDiscoveryForUser({
    supabase,
    userId: user.id,
    workspace,
    triggerType: "manual",
  });

  if (result.halted) {
    return NextResponse.json(
      { error: "Discovery blocked: Emergency Stop is active.", result },
      { status: 409 }
    );
  }

  return NextResponse.json(result);
}
