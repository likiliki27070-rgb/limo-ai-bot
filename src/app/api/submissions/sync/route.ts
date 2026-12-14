import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ensureWorkspaceInitialized } from "@/lib/workspace/bootstrap";
import { syncSubmissionsAndPayoutsForUser } from "@/lib/automation/engine";

export async function POST() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const workspace = await ensureWorkspaceInitialized(supabase, user);
  const res = await syncSubmissionsAndPayoutsForUser({
    supabase,
    userId: user.id,
    workspace,
  });

  return NextResponse.json(res);
}
