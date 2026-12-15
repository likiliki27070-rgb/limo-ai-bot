-- Fix PostgreSQL POSIX regex repetition bound ({2,255} max vs invalid {2,256})
ALTER TABLE public.limo_workspaces
  DROP CONSTRAINT IF EXISTS limo_workspaces_default_upi_vpa_check,
  ADD CONSTRAINT limo_workspaces_default_upi_vpa_check
    CHECK (default_upi_vpa ~ '^[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}$');

ALTER TABLE public.limo_payout_accounts
  DROP CONSTRAINT IF EXISTS limo_payout_accounts_upi_vpa_check,
  ADD CONSTRAINT limo_payout_accounts_upi_vpa_check
    CHECK (upi_vpa ~ '^[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}$');
