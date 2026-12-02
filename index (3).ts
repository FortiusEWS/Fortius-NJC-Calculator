// supabase/functions/admin-rates/index.ts
//
// Admin-only CRUD for NJC rate periods.
// All methods require the calling user to have role = 'admin'.
//
// GET    /functions/v1/admin-rates           — list all rate periods
// POST   /functions/v1/admin-rates           — create a new rate period
// PUT    /functions/v1/admin-rates?id=<n>    — full update
// PATCH  /functions/v1/admin-rates?id=<n>    — partial update (e.g. toggle active)
// DELETE /functions/v1/admin-rates?id=<n>    — soft delete

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import {
  corsResponse, errorResponse, optionsResponse,
  getServiceClient, requireAdmin,
} from '../_shared/utils.ts';

// ── Validation ────────────────────────────────────────────────────────
interface RatePayload {
  period_label: string;
  valid_from:   string;
  valid_to?:    string | null;
  basic_rate:        number;
  aggregate_day:     number;
  full_aggregate:    number;
  source_notes?:     string;
}

function validateRatePayload(body: Partial<RatePayload>, partial = false): string | null {
  if (!partial) {
    if (!body.period_label?.trim()) return 'Period label is required';
    if (!body.valid_from)           return 'Valid from date is required';
    if (body.basic_rate == null)    return 'Basic rate is required';
    if (body.aggregate_day == null) return 'Aggregate day rate is required';
    if (body.full_aggregate == null)return 'Full aggregate rate is required';
  }
  if (body.valid_from && !/^\d{4}-\d{2}-\d{2}$/.test(body.valid_from)) {
    return 'Invalid valid_from format (expected YYYY-MM-DD)';
  }
  if (body.valid_to && !/^\d{4}-\d{2}-\d{2}$/.test(body.valid_to)) {
    return 'Invalid valid_to format (expected YYYY-MM-DD)';
  }
  if (body.valid_from && body.valid_to && body.valid_to <= body.valid_from) {
    return 'valid_to must be after valid_from';
  }
  if (body.basic_rate !== undefined && body.basic_rate <= 0) {
    return 'Basic rate must be greater than 0';
  }
  if (body.aggregate_day !== undefined && body.basic_rate !== undefined) {
    if (body.aggregate_day < body.basic_rate) {
      return 'Aggregate day rate must be >= basic rate';
    }
  }
  if (body.full_aggregate !== undefined && body.aggregate_day !== undefined) {
    if (body.full_aggregate < body.aggregate_day) {
      return 'Full aggregate rate must be >= aggregate day rate';
    }
  }
  return null;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return optionsResponse();

  // ── Require admin ────────────────────────────────────────────────────
  const admin = await requireAdmin(req);
  if (!admin) return errorResponse('Forbidden — admin access required', 403, 'FORBIDDEN');

  const db = getServiceClient();
  const url = new URL(req.url);
  const id = url.searchParams.get('id');

  // ── GET: list all rate periods ────────────────────────────────────────
  if (req.method === 'GET') {
    const { data, error } = await db
      .from('njc_rate_periods')
      .select('*')
      .order('valid_from', { ascending: false });

    if (error) return errorResponse('Failed to fetch rate periods', 500, 'DB_ERROR');
    return corsResponse(data ?? []);
  }

  // ── POST: create a new rate period ───────────────────────────────────
  if (req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const err = validateRatePayload(body);
    if (err) return errorResponse(err, 400, 'VALIDATION_ERROR');

    // Check for overlap with existing periods
    const { data: overlapping } = await db
      .from('njc_rate_periods')
      .select('id, period_label, valid_from, valid_to')
      .eq('is_active', true)
      .lte('valid_from', body.valid_to ?? '9999-12-31')
      .or(`valid_to.is.null,valid_to.gte.${body.valid_from}`);

    if (overlapping && overlapping.length > 0) {
      return errorResponse(
        `Date range overlaps with existing period: "${overlapping[0].period_label}". Adjust the dates or deactivate the conflicting period first.`,
        409,
        'DATE_OVERLAP'
      );
    }

    const { data, error } = await db
      .from('njc_rate_periods')
      .insert({
        period_label:   body.period_label.trim(),
        valid_from:     body.valid_from,
        valid_to:       body.valid_to ?? null,
        basic_rate:     Number(body.basic_rate),
        aggregate_day:  Number(body.aggregate_day),
        full_aggregate: Number(body.full_aggregate),
        source_notes:   body.source_notes ?? null,
        created_by:     admin.userId,
      })
      .select()
      .single();

    if (error) {
      console.error('Create rate error:', error);
      return errorResponse('Failed to create rate period', 500, 'DB_ERROR');
    }

    await db.from('audit_log').insert({
      user_id:    admin.userId,
      action:     'create_rate',
      table_name: 'njc_rate_periods',
      record_id:  String(data.id),
      new_values: body,
    });

    return corsResponse(data, 201);
  }

  // ── PUT / PATCH: update a rate period ───────────────────────────────
  if (req.method === 'PUT' || req.method === 'PATCH') {
    if (!id) return errorResponse('ID query param required for updates', 400, 'MISSING_ID');

    const body = await req.json().catch(() => ({}));
    const err = validateRatePayload(body, req.method === 'PATCH');
    if (err) return errorResponse(err, 400, 'VALIDATION_ERROR');

    const { data: existing } = await db
      .from('njc_rate_periods')
      .select('*')
      .eq('id', id)
      .single();

    if (!existing) return errorResponse('Rate period not found', 404, 'NOT_FOUND');

    const updates: Record<string, unknown> = {};
    if (body.period_label  !== undefined) updates.period_label   = body.period_label.trim();
    if (body.valid_from    !== undefined) updates.valid_from      = body.valid_from;
    if (body.valid_to      !== undefined) updates.valid_to        = body.valid_to ?? null;
    if (body.basic_rate    !== undefined) updates.basic_rate      = Number(body.basic_rate);
    if (body.aggregate_day !== undefined) updates.aggregate_day   = Number(body.aggregate_day);
    if (body.full_aggregate!== undefined) updates.full_aggregate  = Number(body.full_aggregate);
    if (body.source_notes  !== undefined) updates.source_notes    = body.source_notes;
    if (body.is_active     !== undefined) updates.is_active       = body.is_active;

    const { data, error } = await db
      .from('njc_rate_periods')
      .update(updates)
      .eq('id', id)
      .select()
      .single();

    if (error) {
      console.error('Update rate error:', error);
      return errorResponse('Failed to update rate period', 500, 'DB_ERROR');
    }

    await db.from('audit_log').insert({
      user_id:    admin.userId,
      action:     'update_rate',
      table_name: 'njc_rate_periods',
      record_id:  id,
      old_values: existing,
      new_values: updates,
    });

    return corsResponse(data);
  }

  // ── DELETE: soft-delete ──────────────────────────────────────────────
  if (req.method === 'DELETE') {
    if (!id) return errorResponse('ID query param required for delete', 400, 'MISSING_ID');

    const { data: existing } = await db
      .from('njc_rate_periods')
      .select('period_label')
      .eq('id', id)
      .single();

    if (!existing) return errorResponse('Rate period not found', 404, 'NOT_FOUND');

    const { error } = await db
      .from('njc_rate_periods')
      .update({ is_active: false })
      .eq('id', id);

    if (error) return errorResponse('Failed to delete rate period', 500, 'DB_ERROR');

    await db.from('audit_log').insert({
      user_id:    admin.userId,
      action:     'delete_rate',
      table_name: 'njc_rate_periods',
      record_id:  id,
      old_values: existing,
    });

    return corsResponse({
      success: true,
      message: `Rate period "${existing.period_label}" deactivated. Historical calculations are unaffected.`,
    });
  }

  return errorResponse('Method not allowed', 405);
});
