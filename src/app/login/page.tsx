"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  ShieldCheck,
  Terminal,
  Lock,
  Github,
  Mail,
  AlertCircle,
  Loader2,
  ArrowRight,
} from "lucide-react";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [loadingProvider, setLoadingProvider] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleOAuth(provider: "github" | "google") {
    setError(null);
    setNotice(null);
    setLoadingProvider(provider);
    try {
      const supabase = createSupabaseBrowserClient();
      const redirectTo = `${window.location.origin}/auth/callback`;
      const { error: oauthErr } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo,
          scopes: provider === "github" ? "read:user user:email" : undefined,
        },
      });
      if (oauthErr) {
        setError(
          `${oauthErr.message}. Note: Enable ${provider.toUpperCase()} OAuth in Supabase Auth Providers or sign in with Email/Password below.`
        );
        setLoadingProvider(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "OAuth sign-in failed.");
      setLoadingProvider(null);
    }
  }

  async function handleEmailAuth(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoadingProvider("email");
    try {
      const supabase = createSupabaseBrowserClient();
      if (mode === "signin") {
        const { error: signInErr } = await supabase.auth.signInWithPassword({
          email,
          password,
        });
        if (signInErr) {
          setError(signInErr.message);
          setLoadingProvider(null);
          return;
        }
        router.push("/");
        router.refresh();
      } else {
        const { data, error: signUpErr } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: `${window.location.origin}/auth/callback`,
            data: { full_name: fullName.trim() || email.split("@")[0] },
          },
        });
        if (signUpErr) {
          setError(signUpErr.message);
          setLoadingProvider(null);
          return;
        }
        if (data.session) {
          router.push("/");
          router.refresh();
        } else {
          setNotice(
            "Operator account created. Please check your inbox to verify your email, then sign in."
          );
          setLoadingProvider(null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
      setLoadingProvider(null);
    }
  }

  return (
    <div className="min-h-screen bg-[#070a0f] flex flex-col justify-center items-center px-4 py-12 relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.12),transparent_55%)]" />

      <div className="w-full max-w-md relative z-10">
        <div className="mb-8 text-center">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-xs font-medium tracking-wide uppercase mb-4">
            <Terminal className="w-3.5 h-3.5" />
            LIMO Command Console
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-white">
            LIMO Platform
          </h1>
          <p className="text-sm text-slate-400 mt-1.5 font-mono">
            Discover. Solve. Submit. Earn.
          </p>
        </div>

        <div className="bg-[#0d131d] border border-slate-800 rounded-2xl p-6 shadow-2xl">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-lg font-semibold text-white">
                {mode === "signin" ? "Operator Sign In" : "Register Operator"}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                OAuth 2.0 &amp; encrypted RLS session protection
              </p>
            </div>
            <Lock className="w-5 h-5 text-emerald-400" />
          </div>

          {error && (
            <div className="mb-4 rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs text-rose-200 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="mb-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-xs text-emerald-200 flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{notice}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 mb-5">
            <button
              type="button"
              disabled={loadingProvider !== null}
              onClick={() => handleOAuth("github")}
              className="flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sm font-medium text-slate-100 transition disabled:opacity-50 cursor-pointer"
            >
              {loadingProvider === "github" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Github className="w-4 h-4" />
              )}
              GitHub OAuth
            </button>
            <button
              type="button"
              disabled={loadingProvider !== null}
              onClick={() => handleOAuth("google")}
              className="flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-sm font-medium text-slate-100 transition disabled:opacity-50 cursor-pointer"
            >
              {loadingProvider === "google" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <span className="font-bold text-cyan-400 text-sm">G</span>
              )}
              Google OAuth
            </button>
          </div>

          <div className="relative mb-5">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-800" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-[#0d131d] px-2.5 text-slate-500">
                Or operator credentials
              </span>
            </div>
          </div>

          <form onSubmit={handleEmailAuth} className="space-y-3.5">
            {mode === "signup" && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">
                  Operator Name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Likitha N R"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-700 focus:border-emerald-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="operator@limo.dev"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-700 focus:border-emerald-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Password
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#070a0f] border border-slate-700 focus:border-emerald-500 focus:outline-none text-sm text-white placeholder:text-slate-600"
              />
            </div>

            <button
              type="submit"
              disabled={loadingProvider !== null}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm transition disabled:opacity-50 cursor-pointer"
            >
              {loadingProvider === "email" ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  {mode === "signin" ? "Access Console" : "Create Operator"}
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
            <span>
              {mode === "signin" ? "New operator?" : "Already registered?"}
            </span>
            <button
              type="button"
              onClick={() => {
                setMode(mode === "signin" ? "signup" : "signin");
                setError(null);
                setNotice(null);
              }}
              className="text-emerald-400 hover:text-emerald-300 font-medium cursor-pointer"
            >
              {mode === "signin" ? "Create account" : "Sign in instead"}
            </button>
          </div>
        </div>

        <p className="text-center text-[11px] text-slate-500 mt-5">
          Authorized platforms only · AES-256-GCM vault · UPI payout target{" "}
          <span className="font-mono text-slate-400">likithanr640-1@oksbi</span>
        </p>
      </div>
    </div>
  );
}
