import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { loadDashboardSnapshot } from "@/lib/dashboard/snapshot";
import { LimoConsole } from "@/components/limo/LimoConsole";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const snapshot = await loadDashboardSnapshot(supabase, user);

  return (
    <LimoConsole
      initialSnapshot={snapshot}
      userEmail={user.email || user.id}
    />
  );
}
