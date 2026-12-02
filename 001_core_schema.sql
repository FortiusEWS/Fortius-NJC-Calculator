-- ============================================================
-- Fortius NJC Care Calculator — Migration 001: Core Schema
-- Run via: supabase db push
-- ============================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ────────────────────────────────────────────────────────────
-- PROFILES
-- Extends Supabase auth.users with role and display info.
-- Created automatically via trigger on new user signup.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.profiles (
  id           UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name    TEXT,
  email        TEXT,
  role         TEXT NOT NULL DEFAULT 'user'
                    CHECK (role IN ('user', 'admin')),
  company      TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Auto-create profile on new user signup
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email, role)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'role', 'user')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Auto-update updated_at
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ────────────────────────────────────────────────────────────
-- NJC RATE PERIODS
-- Replaces the day-by-day NJC lookup expansion in Excel.
-- Each row covers a date range with three rate tiers.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.njc_rate_periods (
  id               BIGSERIAL PRIMARY KEY,
  period_label     TEXT NOT NULL,
  valid_from       DATE NOT NULL,
  valid_to         DATE,                        -- NULL = open-ended (current period)
  basic_rate       NUMERIC(8, 4) NOT NULL,
  aggregate_day    NUMERIC(8, 4) NOT NULL,
  full_aggregate   NUMERIC(8, 4) NOT NULL,
  source_notes     TEXT,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_by       UUID REFERENCES public.profiles(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT njc_valid_range CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT njc_positive_rates CHECK (
    basic_rate > 0 AND aggregate_day > 0 AND full_aggregate > 0
  ),
  CONSTRAINT njc_rate_ordering CHECK (
    aggregate_day >= basic_rate AND full_aggregate >= aggregate_day
  )
);

-- Index for fast date-range lookups (replaces VLOOKUP across thousands of rows)
CREATE INDEX IF NOT EXISTS njc_rate_periods_valid_from_idx ON public.njc_rate_periods (valid_from);
CREATE INDEX IF NOT EXISTS njc_rate_periods_valid_to_idx   ON public.njc_rate_periods (valid_to);

CREATE TRIGGER njc_rate_periods_updated_at
  BEFORE UPDATE ON public.njc_rate_periods
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ────────────────────────────────────────────────────────────
-- HOLIDAY PERIODS
-- Replaces the 7,000-column binary date matrix in Excel.
-- A GiST index on the daterange makes overlap queries O(log n).
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.holiday_periods (
  id           BIGSERIAL PRIMARY KEY,
  label        TEXT NOT NULL,
  period       DATERANGE NOT NULL,             -- native PostgreSQL daterange
  region       TEXT NOT NULL DEFAULT 'England'
                    CHECK (region IN ('England', 'Wales', 'Scotland', 'Northern Ireland', 'All')),
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   UUID REFERENCES public.profiles(id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT holiday_non_empty CHECK (NOT isempty(period))
);

-- THE key index — replaces the Excel binary matrix entirely.
-- A single query using && (overlap) operator against this index
-- answers "which holiday periods overlap my date range?" in microseconds.
CREATE INDEX IF NOT EXISTS holiday_periods_gist ON public.holiday_periods USING GIST (period);

-- Prevent exact duplicate periods with same label
CREATE UNIQUE INDEX IF NOT EXISTS holiday_periods_label_period ON public.holiday_periods (label, period);

CREATE TRIGGER holiday_periods_updated_at
  BEFORE UPDATE ON public.holiday_periods
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ────────────────────────────────────────────────────────────
-- CALCULATIONS
-- Every calculation run is persisted here for audit and history.
-- result is stored as JSONB — schema-flexible, fully queryable.
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.calculations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES public.profiles(id),
  company_ref       TEXT NOT NULL,

  -- Care period
  care_start        DATE NOT NULL,
  care_end          DATE NOT NULL,
  include_holidays  BOOLEAN NOT NULL DEFAULT TRUE,
  rate_tier         TEXT NOT NULL CHECK (rate_tier IN ('basic', 'aggregate_day', 'full_aggregate')),

  -- Optional placement details (up to 10 input variables as per spec)
  child_name        TEXT,
  placement_type    TEXT,
  local_authority   TEXT,
  social_worker     TEXT,
  custom_field_1    TEXT,
  custom_field_2    TEXT,
  custom_field_3    TEXT,
  custom_field_4    TEXT,

  -- Computed outputs (stored so history doesn't need recomputation)
  total_days        INTEGER NOT NULL,
  chargeable_days   INTEGER NOT NULL,
  holiday_days      INTEGER NOT NULL,
  excluded_days     INTEGER NOT NULL DEFAULT 0,
  total_cost        NUMERIC(12, 2) NOT NULL,
  total_basic       NUMERIC(12, 2) NOT NULL,
  total_agg_day     NUMERIC(12, 2) NOT NULL,
  total_full_agg    NUMERIC(12, 2) NOT NULL,

  -- Full daily breakdown stored as JSONB array
  -- Each element: {date, dow, ratePeriodLabel, isHoliday, chargeable, chargedAmount, ...}
  breakdown         JSONB NOT NULL DEFAULT '[]',

  -- Report files (set after generation)
  report_docx_path  TEXT,
  report_pdf_path   TEXT,

  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT calc_valid_range CHECK (care_end >= care_start),
  CONSTRAINT calc_positive_days CHECK (total_days > 0)
);

CREATE INDEX IF NOT EXISTS calculations_user_id_idx    ON public.calculations (user_id);
CREATE INDEX IF NOT EXISTS calculations_company_ref_idx ON public.calculations (company_ref);
CREATE INDEX IF NOT EXISTS calculations_created_at_idx  ON public.calculations (created_at DESC);
CREATE INDEX IF NOT EXISTS calculations_care_start_idx  ON public.calculations (care_start);

CREATE TRIGGER calculations_updated_at
  BEFORE UPDATE ON public.calculations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ────────────────────────────────────────────────────────────
-- AUDIT LOG
-- Immutable record of all admin actions (rate/holiday changes).
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.audit_log (
  id           BIGSERIAL PRIMARY KEY,
  user_id      UUID REFERENCES public.profiles(id),
  action       TEXT NOT NULL,                 -- e.g. 'create_holiday', 'update_rate'
  table_name   TEXT NOT NULL,
  record_id    TEXT,
  old_values   JSONB,
  new_values   JSONB,
  ip_address   INET,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS audit_log_user_id_idx   ON public.audit_log (user_id);
CREATE INDEX IF NOT EXISTS audit_log_created_at_idx ON public.audit_log (created_at DESC);

-- ────────────────────────────────────────────────────────────
-- COMMENTS (documentation embedded in schema)
-- ────────────────────────────────────────────────────────────
COMMENT ON TABLE public.njc_rate_periods IS
  'NJC pay rate periods. Replaces the day-by-day Excel lookup expansion. One row per rate period covers all three tiers.';

COMMENT ON TABLE public.holiday_periods IS
  'School holiday date ranges. The GIST index on the daterange column replaces the 7000-column binary matrix in the Excel system.';

COMMENT ON COLUMN public.holiday_periods.period IS
  'PostgreSQL daterange. Use && operator to check overlap. Example: SELECT * FROM holiday_periods WHERE period && daterange(''2025-04-01'', ''2025-07-31'', ''[]'')';

COMMENT ON TABLE public.calculations IS
  'Immutable calculation records. breakdown JSONB stores daily detail so history views require no recomputation.';
