import { NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appendAuditLog } from "@/lib/workspace/bootstrap";

const TogglePlatformSchema = z.object({
  slug: z.enum(["github_bounties", "algora", "codeforces", "hackerone"]),
  enabled: z.boolean(),
});

export async function PATCH(request: Request) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = TogglePlatformSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid platform payload" }, { status: 400 });
  }

  const { data: platform, error } = await supabase
    .from("limo_platforms")
    .update({
      enabled: parsed.data.enabled,
      status: parsed.data.enabled ? "active" : "paused",
    })
    .eq("user_id", user.id)
    .eq("slug", parsed.data.slug)
    .select("*")
    .single();

  if (error || !platform) {
    return NextResponse.json(
      { error: error?.message || "Platform not found" },
      { status: 404 }
    );
  }

  await appendAuditLog(supabase, {
    userId: user.id,
    eventType: "platform.toggled",
    severity: "info",
    entityType: "platform",
    entityId: platform.id,
    summary: `${parsed.data.enabled ? "Enabled" : "Paused"} connector ${platform.display_name}`,
  });

  return NextResponse.json({ platform });
}
