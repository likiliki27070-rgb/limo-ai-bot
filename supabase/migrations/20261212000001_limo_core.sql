-- LIMO Automated Online Task Solver & Reward Management System
-- Core schema, RLS policies, indexes, and verification invariants

CREATE OR REPLACE FUNCTION public.limo_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- 1. Workspaces & Operator Settings
CREATE TABLE IF NOT EXISTS public.limo_workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name text NOT NULL DEFAULT 'LIMO Operator',
  default_upi_vpa text NOT NULL DEFAULT 'likithanr640-1@oksbi'
    CHECK (default_upi_vpa ~ '^[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}$'),
  emergency_stop boolean NOT NULL DEFAULT false,
  emergency_stop_reason text,
  emergency_stopped_at timestamptz,
  auto_discover_enabled boolean NOT NULL DEFAULT true,
  auto_solve_enabled boolean NOT NULL DEFAULT false,
  require_submission_approval boolean NOT NULL DEFAULT true,
  require_payout_approval boolean NOT NULL DEFAULT true,
  max_concurrent_tasks integer NOT NULL DEFAULT 3 CHECK (max_concurrent_tasks BETWEEN 1 AND 10),
  preferred_ai_model text NOT NULL DEFAULT 'google/gemini-3-flash',
  inr_per_usd numeric(10,2) NOT NULL DEFAULT 84.50 CHECK (inr_per_usd > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Connected Discovery & Submission Platforms
CREATE TABLE IF NOT EXISTS public.limo_platforms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug IN ('github_bounties', 'algora', 'codeforces', 'hackerone')),
  display_name text NOT NULL,
  category text NOT NULL,
  auth_mode text NOT NULL CHECK (auth_mode IN ('public_or_token', 'public_read_manual_submit', 'api_key_required')),
  api_base_url text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'needs_credentials', 'rate_limited', 'error')),
  last_synced_at timestamptz,
  last_sync_status text,
  last_error text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, slug)
);

-- 3. Encrypted Credential Vault (AES-256-GCM ciphertext only)
CREATE TABLE IF NOT EXISTS public.limo_vault_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider_slug text NOT NULL CHECK (provider_slug IN ('github', 'hackerone', 'razorpayx', 'ai_gateway', 'google_ai', 'openai')),
  label text NOT NULL,
  encrypted_secret text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_hint text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_sandbox boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invalid', 'revoked')),
  last_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider_slug)
);

-- 4. Discovered Opportunities
CREATE TABLE IF NOT EXISTS public.limo_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform_slug text NOT NULL CHECK (platform_slug IN ('github_bounties', 'algora', 'codeforces', 'hackerone')),
  external_id text NOT NULL,
  external_url text NOT NULL,
  dedupe_hash text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  problem_statement text NOT NULL,
  category text NOT NULL CHECK (category IN ('bug_fix', 'feature_bounty', 'algorithm', 'security_scope', 'optimization', 'other')),
  difficulty text NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard', 'expert')),
  eligibility_status text NOT NULL DEFAULT 'eligible' CHECK (eligibility_status IN ('eligible', 'ineligible', 'needs_auth', 'expired')),
  eligibility_notes text,
  reward_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (reward_amount >= 0),
  reward_currency text NOT NULL DEFAULT 'USD',
  reward_inr_estimate numeric(14,2) NOT NULL DEFAULT 0 CHECK (reward_inr_estimate >= 0),
  estimated_minutes integer NOT NULL DEFAULT 45 CHECK (estimated_minutes > 0),
  priority_score numeric(8,2) NOT NULL DEFAULT 50.00,
  deadline_at timestamptz,
  submission_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  tags text[] NOT NULL DEFAULT '{}',
  raw_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'discovered' CHECK (status IN ('discovered', 'queued', 'in_progress', 'solved', 'submitted', 'accepted', 'rejected', 'expired', 'skipped')),
  discovered_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform_slug, external_id),
  UNIQUE (user_id, dedupe_hash)
);

-- 5. Task Solving Queue
CREATE TABLE IF NOT EXISTS public.limo_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL REFERENCES public.limo_opportunities(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'analyzing', 'developing', 'testing', 'verified', 'failed', 'halted')),
  priority_rank integer NOT NULL DEFAULT 50,
  requirements_spec jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_retries integer NOT NULL DEFAULT 3 CHECK (max_retries BETWEEN 1 AND 5),
  worker_notes text,
  last_error text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, opportunity_id)
);

-- 6. Versioned Solutions & Verification Results
CREATE TABLE IF NOT EXISTS public.limo_solutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.limo_tasks(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  language text NOT NULL DEFAULT 'typescript',
  summary text NOT NULL,
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  test_command text NOT NULL,
  test_passed boolean NOT NULL DEFAULT false,
  test_exit_code integer,
  test_stdout text NOT NULL DEFAULT '',
  test_stderr text NOT NULL DEFAULT '',
  verification_hash text,
  ai_model text NOT NULL DEFAULT 'deterministic-verifier',
  execution_runtime text NOT NULL DEFAULT 'vercel_sandbox',
  duration_ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, version)
);

-- 7. Submissions & Official Receipts
CREATE TABLE IF NOT EXISTS public.limo_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL REFERENCES public.limo_opportunities(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.limo_tasks(id) ON DELETE CASCADE,
  solution_id uuid NOT NULL REFERENCES public.limo_solutions(id) ON DELETE RESTRICT,
  platform_slug text NOT NULL,
  submission_mode text NOT NULL CHECK (submission_mode IN ('github_pr', 'hackerone_report', 'manual_verified_bundle')),
  approval_status text NOT NULL DEFAULT 'pending_approval' CHECK (approval_status IN ('pending_approval', 'approved', 'rejected_by_user')),
  submission_status text NOT NULL DEFAULT 'awaiting_approval' CHECK (submission_status IN ('awaiting_approval', 'ready', 'submitted', 'accepted', 'rejected', 'failed')),
  target_repository text,
  external_submission_id text,
  confirmation_receipt_url text,
  receipt_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  validation_checks jsonb NOT NULL DEFAULT '{}'::jsonb,
  approved_at timestamptz,
  submitted_at timestamptz,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enforce invariant: never allow a submission referencing an unverified solution
CREATE OR REPLACE FUNCTION public.limo_enforce_verified_solution()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_passed boolean;
  v_owner uuid;
BEGIN
  SELECT test_passed, user_id
    INTO v_passed, v_owner
  FROM public.limo_solutions
  WHERE id = NEW.solution_id;

  IF v_passed IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'LIMO invariant violation: cannot create or submit an unverified solution (solution_id=%)', NEW.solution_id;
  END IF;

  IF v_owner IS DISTINCT FROM NEW.user_id THEN
    RAISE EXCEPTION 'LIMO authorization violation: solution owner mismatch';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_limo_enforce_verified_solution ON public.limo_submissions;
CREATE TRIGGER trg_limo_enforce_verified_solution
  BEFORE INSERT OR UPDATE OF solution_id ON public.limo_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.limo_enforce_verified_solution();

-- 8. Official Confirmed Rewards
CREATE TABLE IF NOT EXISTS public.limo_rewards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  submission_id uuid NOT NULL UNIQUE REFERENCES public.limo_submissions(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL REFERENCES public.limo_opportunities(id) ON DELETE CASCADE,
  platform_slug text NOT NULL,
  gross_amount numeric(14,2) NOT NULL CHECK (gross_amount >= 0),
  currency text NOT NULL DEFAULT 'USD',
  inr_equivalent numeric(14,2) NOT NULL CHECK (inr_equivalent >= 0),
  status text NOT NULL DEFAULT 'pending_confirmation' CHECK (status IN ('pending_confirmation', 'confirmed', 'payout_queued', 'paid', 'rejected')),
  official_reference text,
  confirmation_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 9. Authorized UPI Payout Accounts
CREATE TABLE IF NOT EXISTS public.limo_payout_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'razorpayx' CHECK (provider IN ('razorpayx')),
  account_type text NOT NULL DEFAULT 'vpa' CHECK (account_type IN ('vpa')),
  upi_vpa text NOT NULL CHECK (upi_vpa ~ '^[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}$'),
  beneficiary_name text NOT NULL,
  razorpay_contact_id text,
  razorpay_fund_account_id text,
  is_default boolean NOT NULL DEFAULT false,
  is_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, upi_vpa)
);

-- 10. Payout Transactions & UTR History
CREATE TABLE IF NOT EXISTS public.limo_payout_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  payout_account_id uuid NOT NULL REFERENCES public.limo_payout_accounts(id) ON DELETE RESTRICT,
  upi_vpa text NOT NULL,
  amount_inr numeric(14,2) NOT NULL CHECK (amount_inr >= 1),
  currency text NOT NULL DEFAULT 'INR',
  provider text NOT NULL DEFAULT 'razorpayx',
  provider_mode text NOT NULL DEFAULT 'sandbox' CHECK (provider_mode IN ('live', 'sandbox')),
  approval_status text NOT NULL DEFAULT 'pending_owner_approval' CHECK (approval_status IN ('pending_owner_approval', 'approved', 'cancelled')),
  status text NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'queued', 'processing', 'processed', 'reversed', 'failed')),
  provider_payout_id text,
  utr_reference text,
  idempotency_key text NOT NULL,
  provider_response jsonb NOT NULL DEFAULT '{}'::jsonb,
  failure_reason text,
  approved_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

-- 11. Automation Engine Execution History
CREATE TABLE IF NOT EXISTS public.limo_automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trigger_type text NOT NULL CHECK (trigger_type IN ('manual', 'schedule', 'workflow')),
  job_type text NOT NULL CHECK (job_type IN ('discovery', 'solve_queue', 'submission_sync', 'payout_sync', 'full_cycle')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'halted', 'failed')),
  items_discovered integer NOT NULL DEFAULT 0,
  items_solved integer NOT NULL DEFAULT 0,
  items_synced integer NOT NULL DEFAULT 0,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_message text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

-- 12. Immutable Security & Activity Audit Logs
CREATE TABLE IF NOT EXISTS public.limo_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  severity text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'critical', 'security')),
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  summary text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Updated_at triggers
DROP TRIGGER IF EXISTS trg_limo_workspaces_updated_at ON public.limo_workspaces;
CREATE TRIGGER trg_limo_workspaces_updated_at BEFORE UPDATE ON public.limo_workspaces FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_platforms_updated_at ON public.limo_platforms;
CREATE TRIGGER trg_limo_platforms_updated_at BEFORE UPDATE ON public.limo_platforms FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_vault_updated_at ON public.limo_vault_credentials;
CREATE TRIGGER trg_limo_vault_updated_at BEFORE UPDATE ON public.limo_vault_credentials FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_opportunities_updated_at ON public.limo_opportunities;
CREATE TRIGGER trg_limo_opportunities_updated_at BEFORE UPDATE ON public.limo_opportunities FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_tasks_updated_at ON public.limo_tasks;
CREATE TRIGGER trg_limo_tasks_updated_at BEFORE UPDATE ON public.limo_tasks FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_submissions_updated_at ON public.limo_submissions;
CREATE TRIGGER trg_limo_submissions_updated_at BEFORE UPDATE ON public.limo_submissions FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_rewards_updated_at ON public.limo_rewards;
CREATE TRIGGER trg_limo_rewards_updated_at BEFORE UPDATE ON public.limo_rewards FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_payout_accounts_updated_at ON public.limo_payout_accounts;
CREATE TRIGGER trg_limo_payout_accounts_updated_at BEFORE UPDATE ON public.limo_payout_accounts FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

DROP TRIGGER IF EXISTS trg_limo_payout_tx_updated_at ON public.limo_payout_transactions;
CREATE TRIGGER trg_limo_payout_tx_updated_at BEFORE UPDATE ON public.limo_payout_transactions FOR EACH ROW EXECUTE FUNCTION public.limo_touch_updated_at();

-- Indexes for RLS user_id, foreign keys, and sorting queries
CREATE INDEX IF NOT EXISTS idx_limo_platforms_user_id ON public.limo_platforms(user_id);
CREATE INDEX IF NOT EXISTS idx_limo_vault_user_id ON public.limo_vault_credentials(user_id);
CREATE INDEX IF NOT EXISTS idx_limo_opportunities_user_priority ON public.limo_opportunities(user_id, status, priority_score DESC);
CREATE INDEX IF NOT EXISTS idx_limo_tasks_user_status ON public.limo_tasks(user_id, status, priority_rank DESC);
CREATE INDEX IF NOT EXISTS idx_limo_tasks_opportunity ON public.limo_tasks(opportunity_id);
CREATE INDEX IF NOT EXISTS idx_limo_solutions_user_task ON public.limo_solutions(user_id, task_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_limo_submissions_user_status ON public.limo_submissions(user_id, submission_status, approval_status);
CREATE INDEX IF NOT EXISTS idx_limo_submissions_opportunity ON public.limo_submissions(opportunity_id);
CREATE INDEX IF NOT EXISTS idx_limo_submissions_task ON public.limo_submissions(task_id);
CREATE INDEX IF NOT EXISTS idx_limo_submissions_solution ON public.limo_submissions(solution_id);
CREATE INDEX IF NOT EXISTS idx_limo_rewards_user_status ON public.limo_rewards(user_id, status);
CREATE INDEX IF NOT EXISTS idx_limo_rewards_opportunity ON public.limo_rewards(opportunity_id);
CREATE INDEX IF NOT EXISTS idx_limo_payout_accounts_user ON public.limo_payout_accounts(user_id);
CREATE INDEX IF NOT EXISTS idx_limo_payout_tx_user_status ON public.limo_payout_transactions(user_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_limo_payout_tx_account ON public.limo_payout_transactions(payout_account_id);
CREATE INDEX IF NOT EXISTS idx_limo_automation_runs_user ON public.limo_automation_runs(user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_limo_audit_logs_user ON public.limo_audit_logs(user_id, created_at DESC);

-- Enable Row Level Security on every LIMO table
ALTER TABLE public.limo_workspaces ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_platforms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_vault_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_solutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_payout_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_payout_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_automation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.limo_audit_logs ENABLE ROW LEVEL SECURITY;

-- Grants for authenticated role (anon gets zero access to LIMO tables)
GRANT USAGE ON SCHEMA public TO authenticated;
REVOKE ALL ON TABLE public.limo_workspaces, public.limo_platforms, public.limo_vault_credentials,
  public.limo_opportunities, public.limo_tasks, public.limo_solutions,
  public.limo_submissions, public.limo_rewards, public.limo_payout_accounts,
  public.limo_payout_transactions, public.limo_automation_runs, public.limo_audit_logs FROM anon, PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.limo_workspaces, public.limo_platforms, public.limo_vault_credentials,
  public.limo_opportunities, public.limo_tasks, public.limo_solutions,
  public.limo_submissions, public.limo_rewards, public.limo_payout_accounts,
  public.limo_payout_transactions, public.limo_automation_runs
  TO authenticated;

GRANT SELECT, INSERT ON TABLE public.limo_audit_logs TO authenticated;

-- Strict user-owned RLS policies using (select auth.uid()) = user_id
CREATE POLICY "limo_workspaces_select" ON public.limo_workspaces FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_workspaces_insert" ON public.limo_workspaces FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_workspaces_update" ON public.limo_workspaces FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_workspaces_delete" ON public.limo_workspaces FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_platforms_select" ON public.limo_platforms FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_platforms_insert" ON public.limo_platforms FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_platforms_update" ON public.limo_platforms FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_platforms_delete" ON public.limo_platforms FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_vault_select" ON public.limo_vault_credentials FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_vault_insert" ON public.limo_vault_credentials FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_vault_update" ON public.limo_vault_credentials FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_vault_delete" ON public.limo_vault_credentials FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_opportunities_select" ON public.limo_opportunities FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_opportunities_insert" ON public.limo_opportunities FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_opportunities_update" ON public.limo_opportunities FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_opportunities_delete" ON public.limo_opportunities FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_tasks_select" ON public.limo_tasks FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_tasks_insert" ON public.limo_tasks FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_tasks_update" ON public.limo_tasks FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_tasks_delete" ON public.limo_tasks FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_solutions_select" ON public.limo_solutions FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_solutions_insert" ON public.limo_solutions FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_solutions_update" ON public.limo_solutions FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_solutions_delete" ON public.limo_solutions FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_submissions_select" ON public.limo_submissions FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_submissions_insert" ON public.limo_submissions FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_submissions_update" ON public.limo_submissions FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_submissions_delete" ON public.limo_submissions FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_rewards_select" ON public.limo_rewards FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_rewards_insert" ON public.limo_rewards FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_rewards_update" ON public.limo_rewards FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_rewards_delete" ON public.limo_rewards FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_payout_accounts_select" ON public.limo_payout_accounts FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_payout_accounts_insert" ON public.limo_payout_accounts FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_payout_accounts_update" ON public.limo_payout_accounts FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_payout_accounts_delete" ON public.limo_payout_accounts FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_payout_tx_select" ON public.limo_payout_transactions FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_payout_tx_insert" ON public.limo_payout_transactions FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_payout_tx_update" ON public.limo_payout_transactions FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_payout_tx_delete" ON public.limo_payout_transactions FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_automation_runs_select" ON public.limo_automation_runs FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_automation_runs_insert" ON public.limo_automation_runs FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_automation_runs_update" ON public.limo_automation_runs FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "limo_automation_runs_delete" ON public.limo_automation_runs FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);

CREATE POLICY "limo_audit_logs_select" ON public.limo_audit_logs FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "limo_audit_logs_insert" ON public.limo_audit_logs FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
