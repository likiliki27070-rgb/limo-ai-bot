import { NextResponse } from "next/server";

export async function GET() {
  const supabaseConfigured = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  );

  return NextResponse.json({
    service: "LIMO",
    tagline: "Discover. Solve. Submit. Earn.",
    status: supabaseConfigured ? "healthy" : "misconfigured",
    supabaseConfigured,
    timestamp: new Date().toISOString(),
  });
}
