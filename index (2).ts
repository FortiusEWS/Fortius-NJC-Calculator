// supabase/functions/calculate/index.ts
//
// POST /functions/v1/calculate
//
// The core NJC calculation engine. Replaces all Excel VLOOKUP logic.
// Key architectural win: the Excel system expanded holidays into a
// 7,000+ column binary matrix to enable per-day lookups. This function
// instead makes a single indexed PostgreSQL query for overlapping holiday
// periods, converts them into a Set<string> for O(1) per-day checks,
// and a single rate period query for the entire care range.
// Total DB round-trips: 2. Excel: O(days * columns).

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  corsResponse, errorResponse, optionsResponse,
  getServiceClient, getAuthUser,
  buildHolidaySet, getRateForDate, getTierRate,
  enumerateDays, getDow, toISO,
  round2, validateDateRange, isValidTier,
  parseDate,
} from '../_shared/utils.ts';
import type {
  CalculationInput, DayRecord, CalculationResult, NJCRatePeriod,
} from '../_shared/types.ts';

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return optionsResponse();
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  // ── 1. AUTHENTICATE ─────────────────────────────────────────────────
  const user = await getAuthUser(req);
  if (!user) return errorResponse('Unauthorised', 401, 'AUTH_REQUIRED');

  // ── 2. PARSE & VALIDATE INPUT ────────────────────────────────────────
  let input: CalculationInput;
  try {
    input = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400, 'INVALID_JSON');
  }

  const {
    companyRef,
    careStart,
    careEnd,
    includeHolidays = true,
    rateTier,
    region = 'England',
    childName,
    placementType,
    localAuthority,
    socialWorker,
    customField1,
    customField2,
    customField3,
    customField4,
  } = input;

  if (!companyRef?.trim()) {
    return errorResponse('Company reference number is required', 400, 'MISSING_COMPANY_REF');
  }
  const dateError = validateDateRange(careStart, careEnd);
  if (dateError) return errorResponse(dateError, 400, 'INVALID_DATE_RANGE');
  if (!isValidTier(rateTier)) {
    return errorResponse('Invalid rate tier. Must be basic, aggregate_day, or full_aggregate', 400, 'INVALID_TIER');
  }

  // ── 3. FETCH REFERENCE DATA (2 DB queries) ───────────────────────────
  const db = getServiceClient();

  // Query 1: Holiday periods overlapping the care range.
  // The && operator against the GIST index resolves in microseconds
  // regardless of how many holiday rows exist.
  const { data: rawHolidays, error: holidayError } = await db
    .from('holiday_periods')
    .select('id, label, period, region, is_active')
    .eq('is_active', true)
    .filter('period', 'ov', `[${careStart},${careEnd}]`);

  if (holidayError) {
    console.error('Holiday query error:', holidayError);
    return errorResponse('Failed to load holiday periods', 500, 'DB_ERROR');
  }

  // Filter by region (the DB returns all matching regions, we narrow here
  // so the GIST index hit is maximised before region filtering)
  const holidays = (rawHolidays ?? []).filter(
    h => h.region === region || h.region === 'All'
  );

  // Query 2: NJC rate periods covering the care range.
  // Typically 1–2 rows for a care period crossing a financial year boundary.
  const { data: ratePeriods, error: rateError } = await db
    .from('njc_rate_periods')
    .select('*')
    .eq('is_active', true)
    .lte('valid_from', careEnd)
    .order('valid_from', { ascending: true });

  if (rateError) {
    console.error('Rate query error:', rateError);
    return errorResponse('Failed to load NJC rate periods', 500, 'DB_ERROR');
  }

  // Filter: only periods that actually cover part of our date range
  const applicableRates = (ratePeriods ?? []).filter((r: NJCRatePeriod) =>
    r.valid_to === null || r.valid_to >= careStart
  );

  if (!applicableRates.length) {
    return errorResponse(
      `No NJC rate period found covering ${careStart} to ${careEnd}. Please contact an administrator to add the missing rate periods.`,
      422,
      'NO_RATE_PERIOD'
    );
  }

  // ── 4. BUILD HOLIDAY LOOKUP SET ──────────────────────────────────────
  // Convert the holiday rows into a Set<'YYYY-MM-DD'> for O(1) per-day checks.
  // This is the key replacement for Excel's binary matrix columns.
  const holidaySet = buildHolidaySet(holidays);

  // ── 5. ENGINE: PROCESS EACH DAY ──────────────────────────────────────
  const allDays = enumerateDays(careStart, careEnd);
  const breakdown: DayRecord[] = [];

  let totalBasic = 0;
  let totalAggDay = 0;
  let totalFullAgg = 0;
  let holidayDays = 0;
  let chargeableDays = 0;

  for (const day of allDays) {
    const iso = toISO(day);
    const isHoliday = holidaySet.has(iso);
    const ratePeriod = getRateForDate(day, applicableRates);
    const chargeable = !isHoliday || includeHolidays;

    const rateBasic    = ratePeriod ? Number(ratePeriod.basic_rate)     : 0;
    const rateAggDay   = ratePeriod ? Number(ratePeriod.aggregate_day)  : 0;
    const rateFullAgg  = ratePeriod ? Number(ratePeriod.full_aggregate) : 0;

    if (isHoliday) holidayDays++;
    if (chargeable) {
      chargeableDays++;
      if (ratePeriod) {
        totalBasic   += rateBasic;
        totalAggDay  += rateAggDay;
        totalFullAgg += rateFullAgg;
      }
    }

    breakdown.push({
      date: iso,
      dow: getDow(day),
      ratePeriodId:    ratePeriod?.id    ?? null,
      ratePeriodLabel: ratePeriod?.period_label ?? '—',
      isHoliday,
      chargeable,
      rateBasic:    round2(rateBasic),
      rateAggDay:   round2(rateAggDay),
      rateFullAgg:  round2(rateFullAgg),
      chargedAmount: chargeable && ratePeriod
        ? round2(getTierRate(ratePeriod, rateTier))
        : 0,
    });
  }

  const totalDays    = allDays.length;
  const excludedDays = includeHolidays ? 0 : holidayDays;
  const totalCost    = rateTier === 'basic' ? totalBasic
                     : rateTier === 'aggregate_day' ? totalAggDay
                     : totalFullAgg;

  // ── 6. PERSIST CALCULATION ───────────────────────────────────────────
  const { data: saved, error: saveError } = await db
    .from('calculations')
    .insert({
      user_id:          user.id,
      company_ref:      companyRef.trim(),
      care_start:       careStart,
      care_end:         careEnd,
      include_holidays: includeHolidays,
      rate_tier:        rateTier,
      child_name:       childName   || null,
      placement_type:   placementType || null,
      local_authority:  localAuthority || null,
      social_worker:    socialWorker || null,
      custom_field_1:   customField1 || null,
      custom_field_2:   customField2 || null,
      custom_field_3:   customField3 || null,
      custom_field_4:   customField4 || null,
      total_days:       totalDays,
      chargeable_days:  chargeableDays,
      holiday_days:     holidayDays,
      excluded_days:    excludedDays,
      total_cost:       round2(totalCost),
      total_basic:      round2(totalBasic),
      total_agg_day:    round2(totalAggDay),
      total_full_agg:   round2(totalFullAgg),
      breakdown,
    })
    .select('id, created_at')
    .single();

  if (saveError) {
    console.error('Save error:', saveError);
    return errorResponse('Calculation succeeded but could not be saved', 500, 'SAVE_ERROR');
  }

  // ── 7. RETURN RESULT ─────────────────────────────────────────────────
  const result: CalculationResult = {
    id:            saved.id,
    totalDays,
    chargeableDays,
    holidayDays,
    excludedDays,
    totalCost:     round2(totalCost),
    totalBasic:    round2(totalBasic),
    totalAggDay:   round2(totalAggDay),
    totalFullAgg:  round2(totalFullAgg),
    rateTier,
    breakdown,
    calculatedAt:  saved.created_at,
  };

  return corsResponse(result, 201);
});
