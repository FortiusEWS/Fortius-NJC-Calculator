-- ============================================================
-- Fortius NJC Care Calculator — Migration 003: Seed Data
-- Seeds all 21 NJC rate periods (April 2005 – March 2026)
-- and 14 default UK school holiday periods.
-- Source: fortius_calculator_co_pilot.xlsx (NJC Rates sheet)
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- NJC RATE PERIODS (all 21 from the Excel system)
-- These replace the entire day-by-day lookup expansion.
-- ────────────────────────────────────────────────────────────
INSERT INTO public.njc_rate_periods
  (period_label, valid_from, valid_to, basic_rate, aggregate_day, full_aggregate, source_notes)
VALUES
  ('April 2005 – March 2006',   '2005-04-01', '2006-03-31',  6.24,  7.58,  8.18, 'Source: NJC Pay Award 2005'),
  ('April 2006 – March 2007',   '2006-04-01', '2007-03-31',  6.43,  7.81,  8.43, 'Source: NJC Pay Award 2006'),
  ('April 2007 – March 2008',   '2007-04-01', '2008-03-31',  6.59,  8.00,  8.64, 'Source: NJC Pay Award 2007'),
  ('April 2008 – March 2009',   '2008-04-01', '2009-03-31',  6.75,  8.20,  8.85, 'Source: NJC Pay Award 2008'),
  ('April 2009 – March 2010',   '2009-04-01', '2010-03-31',  6.85,  8.32,  8.98, 'Source: NJC Pay Award 2009'),
  ('April 2010 – March 2011',   '2010-04-01', '2011-03-31',  6.85,  8.32,  8.98, 'Source: NJC Pay Award 2010 (freeze)'),
  ('April 2011 – March 2012',   '2011-04-01', '2012-03-31',  6.85,  8.32,  8.98, 'Source: NJC Pay Award 2011 (freeze)'),
  ('April 2012 – March 2013',   '2012-04-01', '2013-03-31',  6.85,  8.32,  8.98, 'Source: NJC Pay Award 2012 (freeze)'),
  ('April 2013 – March 2014',   '2013-04-01', '2014-03-31',  6.90,  8.38,  9.07, 'Source: NJC Pay Award 2013'),
  ('April 2014 – December 2014','2014-04-01', '2014-12-31',  6.90,  8.38,  9.07, 'Source: NJC Pay Award 2014 (pt 1)'),
  ('January 2015 – March 2016', '2015-01-01', '2016-03-31',  7.19,  8.73,  9.44, 'Source: NJC Pay Award 2014 (pt 2, mid-year uplift)'),
  ('April 2016 – March 2017',   '2016-04-01', '2017-03-31',  7.66,  9.30, 10.06, 'Source: NJC Pay Award 2016'),
  ('April 2017 – March 2018',   '2017-04-01', '2018-03-31',  7.90,  9.60, 10.38, 'Source: NJC Pay Award 2017'),
  ('April 2018 – March 2019',   '2018-04-01', '2019-03-31',  8.62, 10.46, 11.32, 'Source: NJC Pay Award 2018'),
  ('April 2019 – March 2020',   '2019-04-01', '2020-03-31',  9.18, 11.15, 12.06, 'Source: NJC Pay Award 2019'),
  ('April 2020 – March 2021',   '2020-04-01', '2021-03-31',  9.43, 11.45, 12.39, 'Source: NJC Pay Award 2020'),
  ('April 2021 – March 2022',   '2021-04-01', '2022-03-31',  9.60, 11.66, 12.61, 'Source: NJC Pay Award 2021'),
  ('April 2022 – March 2023',   '2022-04-01', '2023-03-31', 10.60, 12.87, 13.92, 'Source: NJC Pay Award 2022'),
  ('April 2023 – March 2024',   '2023-04-01', '2024-03-31', 11.59, 14.07, 15.22, 'Source: NJC Pay Award 2023'),
  ('April 2024 – March 2025',   '2024-04-01', '2025-03-31', 12.26, 14.89, 16.10, 'Source: NJC Pay Award 2024'),
  ('April 2025 – March 2026',   '2025-04-01', '2026-03-31', 12.65, 15.36, 16.61, 'Source: NJC Pay Award 2025')
ON CONFLICT DO NOTHING;

-- ────────────────────────────────────────────────────────────
-- SCHOOL HOLIDAY PERIODS (England, 2024–2026)
-- Stored as PostgreSQL daterange values.
-- Note: '[]' = inclusive on both ends.
-- The GIST index on the period column makes overlap queries
-- (SELECT WHERE period && ?) run in microseconds regardless
-- of how many holiday rows exist — no matrix expansion needed.
-- ────────────────────────────────────────────────────────────
INSERT INTO public.holiday_periods (label, period, region)
VALUES
  -- 2024
  ('Spring half-term 2024',       daterange('2024-02-12', '2024-02-16', '[]'), 'England'),
  ('Easter 2024',                 daterange('2024-03-28', '2024-04-12', '[]'), 'England'),
  ('May bank holiday 2024',       daterange('2024-05-06', '2024-05-06', '[]'), 'England'),
  ('Spring bank holiday 2024',    daterange('2024-05-27', '2024-05-31', '[]'), 'England'),
  ('Summer 2024',                 daterange('2024-07-22', '2024-09-02', '[]'), 'England'),
  ('Autumn half-term 2024',       daterange('2024-10-28', '2024-11-01', '[]'), 'England'),
  ('Christmas 2024–25',           daterange('2024-12-23', '2025-01-03', '[]'), 'England'),
  -- 2025
  ('Spring half-term 2025',       daterange('2025-02-17', '2025-02-21', '[]'), 'England'),
  ('Easter 2025',                 daterange('2025-04-11', '2025-04-25', '[]'), 'England'),
  ('May bank holiday 2025',       daterange('2025-05-05', '2025-05-05', '[]'), 'England'),
  ('Spring bank holiday 2025',    daterange('2025-05-26', '2025-05-30', '[]'), 'England'),
  ('Summer 2025',                 daterange('2025-07-21', '2025-09-01', '[]'), 'England'),
  ('Autumn half-term 2025',       daterange('2025-10-27', '2025-10-31', '[]'), 'England'),
  ('Christmas 2025–26',           daterange('2025-12-22', '2026-01-02', '[]'), 'England')
ON CONFLICT DO NOTHING;

-- ────────────────────────────────────────────────────────────
-- VERIFY seed data
-- ────────────────────────────────────────────────────────────
DO $$
DECLARE
  rate_count   INTEGER;
  holiday_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO rate_count    FROM public.njc_rate_periods;
  SELECT COUNT(*) INTO holiday_count FROM public.holiday_periods;

  IF rate_count < 21 THEN
    RAISE WARNING 'Expected 21 NJC rate periods, found %', rate_count;
  ELSE
    RAISE NOTICE 'OK: % NJC rate periods seeded', rate_count;
  END IF;

  IF holiday_count < 14 THEN
    RAISE WARNING 'Expected 14 holiday periods, found %', holiday_count;
  ELSE
    RAISE NOTICE 'OK: % holiday periods seeded', holiday_count;
  END IF;
END;
$$;
