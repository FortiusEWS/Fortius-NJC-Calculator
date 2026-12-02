// supabase/functions/admin-holidays/index.ts
//
// Admin-only CRUD for school holiday periods.
// All methods require the calling user to have role = 'admin'.
//
// GET    /functions/v1/admin-holidays           — list all holiday periods
// POST   /functions/v1/admin-holidays           — create a new period
// PUT    /functions/v1/admin-holidays?id=<n>    — full update
// PATCH  /functions/v1/admin-holidays?id=<n>    — partial update
// DELETE /functions/v1/admin-holidays?id=<n>    — soft delete (is_active=false)

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  corsResponse, errorResponse, optionsResponse,
  getServiceClient, requireAdmin,
  parseDate, toISO,
} from '../_shared/utils.ts';

// ── Validation ────────────────────────────────────────────────────────
interface HolidayPayload {
  label: string;
  start: string;
  end: string;
  region?: string;
}

function validateHolidayPayload(body: Partial<HolidayPayload>): string | null {
  if (!body.label?.trim()) return 'Label is required';
  if (!body.start)         return 'Start date is required';
  if (!body.end)           return 'End date is required';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.start)) return 'Invalid start date format';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.end))   return 'Invalid end date format';
  if (body.end < body.start) return 'End date must be on or after start date';
  const validRegions = ['England', 'Wales', 'Scotland', 'Northern Ireland', 'All'];
  if (body.region && !validRegions.includes(body.region)) {
    return `Region must be one of: ${validRegions.join(', ')}`;
  }
  return null;
}

/** Convert start/end ISO strings to PostgreSQL daterange string */
function toDateRange(start: string, end: string): string {
  return `[${start},${end}]`;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return optionsResponse();

  // ── Require admin ────────────────────────────────────────────────────
  const admin = await requireAdmin(req);
  if (!admin) return errorResponse('Forbidden — admin access required', 403, 'FORBIDDEN');

  const db = getServiceClient();
  const url = new URL(req.url);
  const id = url.searchParams.get('id');

  // ── GET: list all holiday periods ────────────────────────────────────
  if (req.method === 'GET') {
    const { data, error } = await db
      .from('holiday_periods')
      .select(`
        id, label, period, region, is_active, created_at, updated_at,
        profiles(full_name)
      `)
      .order('period', { ascending: true });

    if (error) return errorResponse('Failed to fetch holiday periods', 500, 'DB_ERROR');

    // Parse period string into start/end for the frontend
    const mapped = (data ?? []).map(h => ({
      ...h,
      start: h.period?.replace(/[\[\]()']/g, '').split(',')[0]?.trim() ?? null,
      end:   h.period?.replace(/[\[\]()']/g, '').split(',')[1]?.trim() ?? null,
    }));

    return corsResponse(mapped);
  }

  // ── POST: create a new holiday period ────────────────────────────────
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const err = validateHolidayPayload(body);
    if (err) return errorResponse(err, 400, 'VALIDATION_ERROR');

    const { data, error } = await db
      .from('holiday_periods')
      .insert({
        label:      body.label.trim(),
        period:     toDateRange(body.start, body.end),
        region:     body.region ?? 'England',
        created_by: admin.userId,
      })
      .select()
      .single();

    if (error) {
      // Unique constraint violation
      if (error.code === '23505') {
        return errorResponse('A holiday period with this label and date range already exists', 409, 'DUPLICATE');
      }
      console.error('Create holiday error:', error);
      return errorResponse('Failed to create holiday period', 500, 'DB_ERROR');
    }

    // Log to audit
    await db.from('audit_log').insert({
      user_id:    admin.userId,
      action:     'create_holiday',
      table_name: 'holiday_periods',
      record_id:  String(data.id),
      new_values: body,
    });

    return corsResponse(data, 201);
  }

  // ── PUT / PATCH: update a holiday period ─────────────────────────────
  if (req.method === 'PUT' || req.method === 'PATCH') {
    if (!id) return errorResponse('ID query param required for updates', 400, 'MISSING_ID');

    const body = await req.json().catch(() => ({}));

    if (req.method === 'PUT') {
      const err = validateHolidayPayload(body);
      if (err) return errorResponse(err, 400, 'VALIDATION_ERROR');
    }

    // Fetch existing for audit log
    const { data: existing } = await db
      .from('holiday_periods')
      .select('*')
      .eq('id', id)
      .single();

    if (!existing) return errorResponse('Holiday period not found', 404, 'NOT_FOUND');

    const updates: Record<string, unknown> = {};
    if (body.label !== undefined) updates.label  = body.label.trim();
    if (body.start !== undefined || body.end !== undefined) {
      const start = body.start ?? existing.period.replace(/[\[\]()']/g, '').split(',')[0].trim();
      const end   = body.end   ?? existing.period.replace(/[\[\]()']/g, '').split(',')[1].trim();
      updates.period = toDateRange(start, end);
    }
    if (body.region    !== undefined) updates.region    = body.region;
    if (body.is_active !== undefined) updates.is_active = body.is_active;

    const { data, error } = await db
      .from('holiday_periods')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      console.error('Update holiday error:', error);
      return errorResponse('Failed to update holiday period', 500, 'DB_ERROR');
    }

    await db.from('audit_log').insert({
      user_id:    admin.userId,
      action:     'update_holiday',
      table_name: 'holiday_periods',
      record_id:  id,
      old_values: existing,
      new_values: updates,
    });

    return corsResponse(data);
  }

  // ── DELETE: soft-delete a holiday period ─────────────────────────────
  if (req.method === 'DELETE') {
    if (!id) return errorResponse('ID query param required for delete', 400, 'MISSING_ID');

    const { data: existing } = await db
      .from('holiday_periods')
      .select('label')
      .eq('id', id)
      .single();

    if (!existing) return errorResponse('Holiday period not found', 404, 'NOT_FOUND');

    // Soft delete: set is_active = false so historical calculations retain context
    const { error } = await db
      .from('holiday_periods')
      .update({ is_active: false })
      .eq('id', id);

    if (error) return errorResponse('Failed to delete holiday period', 500, 'DB_ERROR');

    await db.from('audit_log').insert({
      user_id:    admin.userId,
      action:     'delete_holiday',
      table_name: 'holiday_periods',
      record_id:  id,
      old_values: existing,
    });

    return corsResponse({ success: true, message: `Holiday period "${existing.label}" deleted` });
  }

  return errorResponse('Method not allowed', 405);
});
