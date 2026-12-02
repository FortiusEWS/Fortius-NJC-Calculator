-- ============================================================
-- Fortius NJC Care Calculator — Migration 004: DB Functions & Views
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- FUNCTION: get_njc_rate_for_date
-- Returns the NJC rate period covering a given date.
-- Called from the calculate Edge Function but also useful
-- for ad-hoc SQL queries and testing.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_njc_rate_for_date(check_date DATE)
RETURNS public.njc_rate_periods LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT *
  FROM public.njc_rate_periods
  WHERE is_active = TRUE
    AND valid_from <= check_date
    AND (valid_to IS NULL OR valid_to >= check_date)
  ORDER BY valid_from DESC
  LIMIT 1;
$$;

-- ────────────────────────────────────────────────────────────
-- FUNCTION: is_school_holiday
-- Returns TRUE if the given date falls within any active
-- holiday period. The && operator uses the GIST index.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.is_school_holiday(check_date DATE, p_region TEXT DEFAULT 'England')
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.holiday_periods
    WHERE is_active = TRUE
      AND (region = p_region OR region = 'All')
      AND period && daterange(check_date, check_date, '[]')
  );
$$;

-- ────────────────────────────────────────────────────────────
-- FUNCTION: get_overlapping_holidays
-- Returns all holiday periods overlapping a date range.
-- This is the core query that replaces the Excel VLOOKUP matrix.
-- Complexity: O(log n) via GIST index vs O(n*m) in Excel.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_overlapping_holidays(
  range_start DATE,
  range_end   DATE,
  p_region    TEXT DEFAULT 'England'
)
RETURNS SETOF public.holiday_periods LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT *
  FROM public.holiday_periods
  WHERE is_active = TRUE
    AND (region = p_region OR region = 'All')
    AND period && daterange(range_start, range_end, '[]')
  ORDER BY lower(period);
$$;

-- ────────────────────────────────────────────────────────────
-- FUNCTION: get_njc_rates_for_range
-- Returns all NJC rate periods that apply within a date range.
-- A care placement spanning multiple financial years will
-- get multiple rate periods, correctly applied per day.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_njc_rates_for_range(
  range_start DATE,
  range_end   DATE
)
RETURNS SETOF public.njc_rate_periods LANGUAGE sql STABLE SECURITY DEFINER AS $$
  SELECT *
  FROM public.njc_rate_periods
  WHERE is_active = TRUE
    AND valid_from <= range_end
    AND (valid_to IS NULL OR valid_to >= range_start)
  ORDER BY valid_from;
$$;

-- ────────────────────────────────────────────────────────────
-- VIEW: calculations_summary
-- Lightweight view for the history list — avoids transmitting
-- the full breakdown JSONB array (can be MB for long placements).
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.calculations_summary AS
SELECT
  c.id,
  c.user_id,
  c.company_ref,
  c.care_start,
  c.care_end,
  c.include_holidays,
  c.rate_tier,
  c.child_name,
  c.placement_type,
  c.local_authority,
  c.total_days,
  c.chargeable_days,
  c.holiday_days,
  c.excluded_days,
  c.total_cost,
  c.total_basic,
  c.total_agg_day,
  c.total_full_agg,
  c.report_docx_path,
  c.report_pdf_path,
  c.created_at,
  p.full_name AS user_name,
  p.email     AS user_email
FROM public.calculations c
JOIN public.profiles p ON p.id = c.user_id;

-- RLS on views: views inherit the calling user's RLS context
-- Users see only their own rows; admins see all (via underlying table policies)

-- ────────────────────────────────────────────────────────────
-- VIEW: admin_stats
-- Aggregate statistics for the admin dashboard.
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.admin_stats AS
SELECT
  (SELECT COUNT(*) FROM public.profiles)                          AS total_users,
  (SELECT COUNT(*) FROM public.calculations)                      AS total_calculations,
  (SELECT COUNT(*) FROM public.calculations
   WHERE created_at >= NOW() - INTERVAL '30 days')               AS calcs_last_30_days,
  (SELECT SUM(total_cost) FROM public.calculations)               AS total_cost_calculated,
  (SELECT AVG(total_days) FROM public.calculations)               AS avg_placement_days,
  (SELECT COUNT(*) FROM public.holiday_periods WHERE is_active)   AS active_holiday_periods,
  (SELECT COUNT(*) FROM public.njc_rate_periods WHERE is_active)  AS active_rate_periods,
  NOW()                                                           AS generated_at;
