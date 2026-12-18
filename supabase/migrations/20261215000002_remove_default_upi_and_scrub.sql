-- Remove hardcoded default UPI VPA from schema and ensure nullable configuration

ALTER TABLE public.limo_workspaces
  DROP CONSTRAINT IF EXISTS limo_workspaces_default_upi_vpa_check;

ALTER TABLE public.limo_workspaces
  ALTER COLUMN default_upi_vpa DROP DEFAULT,
  ALTER COLUMN default_upi_vpa DROP NOT NULL;

ALTER TABLE public.limo_workspaces
  ADD CONSTRAINT limo_workspaces_default_upi_vpa_check
  CHECK (
    default_upi_vpa IS NULL
    OR default_upi_vpa ~ '^[a-zA-Z0-9._-]{2,255}@[a-zA-Z]{2,64}$'
  );
