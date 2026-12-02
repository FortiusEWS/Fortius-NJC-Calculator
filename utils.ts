// supabase/functions/_shared/utils.ts
// Shared utilities: CORS headers, auth helpers, error responses, date tools

import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type { NJCRatePeriod, HolidayPeriod, RateTier, DayRecord, ApiError } from './types.ts';

// ────────────────────────────────────────────────────────────
// CORS
// ────────────────────────────────────────────────────────────
export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export function corsResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

export function errorResponse(message: string, status = 400, code?: string): Response {
  const body: ApiError = { error: message, code };
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
  });
}

export function optionsResponse(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

// ────────────────────────────────────────────────────────────
// SUPABASE CLIENT FACTORIES
// ────────────────────────────────────────────────────────────

/**
 * Creates a service-role client (bypasses RLS).
 * Use only for trusted operations inside Edge Functions.
 */
export function getServiceClient(): SupabaseClient {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } }
  );
}

/**
 * Creates a user-context client from the request's Authorization header.
 * RLS policies apply — users can only access their own data.
 */
export function getUserClient(req: Request): SupabaseClient {
  const authHeader = req.headers.get('Authorization') ?? '';
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    }
  );
}

/**
 * Extracts and verifies the calling user from a request.
 * Returns null if the user is not authenticated.
 */
export async function getAuthUser(req: Request) {
  const client = getUserClient(req);
  const { data: { user }, error } = await client.auth.getUser();
  if (error || !user) return null;
  return user;
}

/**
 * Verifies the calling user is an admin.
 * Uses the service client to bypass RLS for the role check.
 */
export async function requireAdmin(req: Request): Promise<{ userId: string } | null> {
  const user = await getAuthUser(req);
  if (!user) return null;

  const db = getServiceClient();
  const { data: profile } = await db
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  if (profile?.role !== 'admin') return null;
  return { userId: user.id };
}

// ────────────────────────────────────────────────────────────
// DATE UTILITIES
// ────────────────────────────────────────────────────────────
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Parse an ISO date string into a local midnight Date (avoids TZ issues) */
export function parseDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

/** Format a Date to ISO date string YYYY-MM-DD */
export function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Enumerate every calendar day between two ISO dates (inclusive) */
export function enumerateDays(startISO: string, endISO: string): Date[] {
  const days: Date[] = [];
  const end = parseDate(endISO);
  const cur = parseDate(startISO);
  while (cur <= end) {
    days.push(new Date(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return days;
}

/** Get a short day-of-week label for a Date */
export function getDow(d: Date): string {
  return DAYS[d.getDay()];
}

// ────────────────────────────────────────────────────────────
// HOLIDAY SET BUILDER
// Converts PostgreSQL daterange strings into a fast Set<string>
// of ISO date strings for O(1) per-day lookup.
//
// Input format from Supabase: '[2025-04-11,2025-04-25]' or
// '(2025-04-11,2025-04-25)' etc. — we normalise all to inclusive.
// ────────────────────────────────────────────────────────────
export function buildHolidaySet(holidays: HolidayPeriod[]): Set<string> {
  const set = new Set<string>();

  for (const h of holidays) {
    // Supabase returns the daterange as a string like '[2025-04-11,2025-04-25]'
    const raw = h.period.replace(/[\[\]()]/g, '');
    const [rawStart, rawEnd] = raw.split(',').map(s => s.trim());

    // Normalise: if the original was exclusive on end ')', subtract a day
    const endInclusive = h.period.endsWith(']');
    const start = parseDate(rawStart);
    const end = parseDate(rawEnd);
    if (!endInclusive) end.setDate(end.getDate() - 1);

    const cur = new Date(start);
    while (cur <= end) {
      set.add(toISO(cur));
      cur.setDate(cur.getDate() + 1);
    }
  }

  return set;
}

// ────────────────────────────────────────────────────────────
// NJC RATE LOOKUP
// Finds the applicable NJC rate period for a given date.
// Rates array should be pre-sorted ascending by valid_from.
// ────────────────────────────────────────────────────────────
export function getRateForDate(
  date: Date,
  rates: NJCRatePeriod[]
): NJCRatePeriod | null {
  const iso = toISO(date);
  for (const rate of rates) {
    const inRange =
      rate.valid_from <= iso &&
      (rate.valid_to === null || rate.valid_to >= iso);
    if (inRange) return rate;
  }
  return null;
}

/** Get the charged amount for a given rate period and tier */
export function getTierRate(rate: NJCRatePeriod, tier: RateTier): number {
  switch (tier) {
    case 'basic':          return Number(rate.basic_rate);
    case 'aggregate_day':  return Number(rate.aggregate_day);
    case 'full_aggregate': return Number(rate.full_aggregate);
  }
}

// ────────────────────────────────────────────────────────────
// NUMBER FORMATTING
// ────────────────────────────────────────────────────────────
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ────────────────────────────────────────────────────────────
// INPUT VALIDATION
// ────────────────────────────────────────────────────────────
export function validateDateRange(start: string, end: string): string | null {
  if (!start || !end) return 'Both start and end dates are required';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return 'Invalid start date format (expected YYYY-MM-DD)';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end))   return 'Invalid end date format (expected YYYY-MM-DD)';
  if (end < start) return 'End date must be on or after start date';
  const days = (parseDate(end).getTime() - parseDate(start).getTime()) / 86400000 + 1;
  if (days > 3660) return 'Date range cannot exceed 10 years';
  return null;
}

export function isValidTier(tier: string): tier is RateTier {
  return ['basic', 'aggregate_day', 'full_aggregate'].includes(tier);
}
