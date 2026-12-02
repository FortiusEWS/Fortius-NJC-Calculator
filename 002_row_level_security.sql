-- ============================================================
-- Fortius NJC Care Calculator — Migration 002: Row Level Security
-- RLS means auth checks are enforced at the database layer —
-- no route-level middleware can accidentally bypass them.
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- Helper: is the current user an admin?
-- Used in RLS policies below. SECURITY DEFINER so it can read
-- profiles without the calling user needing direct SELECT.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  );
$$;

-- ────────────────────────────────────────────────────────────
-- PROFILES
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Users can read and update their own profile
CREATE POLICY "profiles_select_own" ON public.profiles
  FOR SELECT USING (auth.uid() = id);

CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    -- Prevent self-promotion to admin
    AND (role = (SELECT role FROM public.profiles WHERE id = auth.uid()))
  );

-- Admins can see all profiles
CREATE POLICY "profiles_select_admin" ON public.profiles
  FOR SELECT USING (public.is_admin());

-- Admins can update any profile (for role management)
CREATE POLICY "profiles_update_admin" ON public.profiles
  FOR UPDATE USING (public.is_admin());

-- Service role bypasses RLS (used by Edge Functions with service key)
-- (No explicit policy needed — Supabase service role ignores RLS by default)

-- ────────────────────────────────────────────────────────────
-- NJC RATE PERIODS
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.njc_rate_periods ENABLE ROW LEVEL SECURITY;

-- Any authenticated user can read rate periods
CREATE POLICY "njc_rates_select_authenticated" ON public.njc_rate_periods
  FOR SELECT USING (auth.role() = 'authenticated' AND is_active = TRUE);

-- Only admins can create/update/delete
CREATE POLICY "njc_rates_write_admin" ON public.njc_rate_periods
  FOR ALL USING (public.is_admin());

-- ────────────────────────────────────────────────────────────
-- HOLIDAY PERIODS
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.holiday_periods ENABLE ROW LEVEL SECURITY;

-- Any authenticated user can read holiday periods
CREATE POLICY "holidays_select_authenticated" ON public.holiday_periods
  FOR SELECT USING (auth.role() = 'authenticated' AND is_active = TRUE);

-- Only admins can create/update/delete
CREATE POLICY "holidays_write_admin" ON public.holiday_periods
  FOR ALL USING (public.is_admin());

-- ────────────────────────────────────────────────────────────
-- CALCULATIONS
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.calculations ENABLE ROW LEVEL SECURITY;

-- Users can only see their own calculations
CREATE POLICY "calculations_select_own" ON public.calculations
  FOR SELECT USING (auth.uid() = user_id);

-- Users can only insert their own calculations
CREATE POLICY "calculations_insert_own" ON public.calculations
  FOR INSERT WITH CHECK (auth.uid() = user_id);

-- Users can update their own calculations (e.g. adding report URLs)
CREATE POLICY "calculations_update_own" ON public.calculations
  FOR UPDATE USING (auth.uid() = user_id);

-- Admins can read all calculations (for reporting / oversight)
CREATE POLICY "calculations_select_admin" ON public.calculations
  FOR SELECT USING (public.is_admin());

-- ────────────────────────────────────────────────────────────
-- AUDIT LOG
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

-- Only admins can read the audit log
CREATE POLICY "audit_log_select_admin" ON public.audit_log
  FOR SELECT USING (public.is_admin());

-- Inserts only via service role (Edge Functions) — no direct user writes
-- (Handled automatically: service role bypasses RLS)
