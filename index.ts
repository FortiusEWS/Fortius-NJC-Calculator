// supabase/functions/get-calculations/index.ts
//
// GET /functions/v1/get-calculations
//
// Returns paginated calculation history for the calling user.
// Admins see all users' calculations; regular users see their own only.
// Breakdown JSONB is excluded from list responses (expensive to transmit)
// and only returned when fetching a single record by ID.
//
// Query params:
//   ?id=<uuid>           — fetch single calculation with full breakdown
//   ?page=1              — page number (default 1)
//   ?limit=20            — results per page (max 100, default 20)
//   ?companyRef=...      — filter by reference (partial match)
//   ?tier=basic|...      — filter by rate tier
//   ?from=YYYY-MM-DD     — filter: care period start >= date
//   ?to=YYYY-MM-DD       — filter: care period end <= date
//   ?search=...          — full-text search across ref, child name, LA

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  corsResponse, errorResponse, optionsResponse,
  getServiceClient, getAuthUser,
} from '../_shared/utils.ts';

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return optionsResponse();
  if (req.method !== 'GET') return errorResponse('Method not allowed', 405);

  // ── 1. AUTHENTICATE ──────────────────────────────────────────────────
  const user = await getAuthUser(req);
  if (!user) return errorResponse('Unauthorised', 401, 'AUTH_REQUIRED');

  const db = getServiceClient();

  // Determine if admin
  const { data: profile } = await db
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single();

  const isAdmin = profile?.role === 'admin';

  // ── 2. PARSE QUERY PARAMS ────────────────────────────────────────────
  const url = new URL(req.url);
  const id         = url.searchParams.get('id');
  const page       = Math.max(1, parseInt(url.searchParams.get('page') ?? '1'));
  const limit      = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') ?? '20')));
  const companyRef = url.searchParams.get('companyRef');
  const tier       = url.searchParams.get('tier');
  const from       = url.searchParams.get('from');
  const to         = url.searchParams.get('to');
  const search     = url.searchParams.get('search');

  // ── 3. SINGLE RECORD (with full breakdown) ───────────────────────────
  if (id) {
    const query = db
      .from('calculations')
      .select(`
        *,
        profiles!inner(full_name, email)
      `)
      .eq('id', id);

    // Non-admins can only fetch their own
    if (!isAdmin) query.eq('user_id', user.id);

    const { data, error } = await query.single();

    if (error || !data) {
      return errorResponse('Calculation not found', 404, 'NOT_FOUND');
    }
    return corsResponse(data);
  }

  // ── 4. LIST (paginated, no breakdown column) ─────────────────────────
  const offset = (page - 1) * limit;

  // Build query on the summary view (excludes heavy breakdown JSONB)
  let query = db
    .from('calculations_summary')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);

  // Scope to user unless admin
  if (!isAdmin) query = query.eq('user_id', user.id);

  // Filters
  if (companyRef) query = query.ilike('company_ref', `%${companyRef}%`);
  if (tier) query = query.eq('rate_tier', tier);
  if (from) query = query.gte('care_start', from);
  if (to)   query = query.lte('care_end', to);
  if (search) {
    query = query.or(
      `company_ref.ilike.%${search}%,child_name.ilike.%${search}%,local_authority.ilike.%${search}%,placement_type.ilike.%${search}%`
    );
  }

  const { data, error, count } = await query;

  if (error) {
    console.error('List query error:', error);
    return errorResponse('Failed to fetch calculations', 500, 'DB_ERROR');
  }

  return corsResponse({
    data: data ?? [],
    pagination: {
      page,
      limit,
      total:      count ?? 0,
      totalPages: Math.ceil((count ?? 0) / limit),
    },
  });
});
