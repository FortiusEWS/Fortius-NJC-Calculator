// netlify/functions/generate-report.ts
//
// POST /.netlify/functions/generate-report
//
// Generates a formatted Word (.docx) report for a completed calculation.
// Uses the 'docx' library to build the document programmatically.
// The finished file is uploaded to Supabase Storage and the download
// URL is saved back onto the calculation record.
//
// Body: { calculationId: string, format?: 'docx' | 'pdf' | 'both' }
//
// Requires: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY env vars.

import { Handler, HandlerEvent } from '@netlify/functions';
import { createClient } from '@supabase/supabase-js';
import {
  Document,
  Packer,
  Paragraph,
  Table,
  TableRow,
  TableCell,
  TextRun,
  HeadingLevel,
  AlignmentType,
  BorderStyle,
  WidthType,
  ShadingType,
  TableLayoutType,
  VerticalAlign,
  convertInchesToTwip,
  Header,
  Footer,
  PageNumber,
  NumberFormat,
} from 'docx';

// ── Types ────────────────────────────────────────────────────────────
interface RequestBody {
  calculationId: string;
  format?: 'docx' | 'pdf' | 'both';
}

interface CalculationRecord {
  id: string;
  company_ref: string;
  care_start: string;
  care_end: string;
  include_holidays: boolean;
  rate_tier: string;
  child_name: string | null;
  placement_type: string | null;
  local_authority: string | null;
  social_worker: string | null;
  custom_field_1: string | null;
  custom_field_2: string | null;
  total_days: number;
  chargeable_days: number;
  holiday_days: number;
  excluded_days: number;
  total_cost: number;
  total_basic: number;
  total_agg_day: number;
  total_full_agg: number;
  breakdown: DayRecord[];
  created_at: string;
  profiles: { full_name: string; email: string };
}

interface DayRecord {
  date: string;
  dow: string;
  ratePeriodLabel: string;
  isHoliday: boolean;
  chargeable: boolean;
  rateBasic: number;
  rateAggDay: number;
  rateFullAgg: number;
  chargedAmount: number;
}

// ── CORS headers ─────────────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type',
};

// ── Colour palette (matches the frontend) ───────────────────────────
const NAVY   = '0F1E3C';
const TEAL   = '009A7A';
const AMBER  = 'F59E0B';
const LIGHT  = 'F8FAFC';
const WHITE  = 'FFFFFF';
const BORDER = 'E2E8F0';

// ── Helpers ──────────────────────────────────────────────────────────
function fmtDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00');
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
}

function fmtCurrency(n: number): string {
  return '£' + n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function tierLabel(tier: string): string {
  return tier === 'basic' ? 'Basic' : tier === 'aggregate_day' ? 'Aggregate Day' : 'Full Aggregate';
}

function navyBg() {
  return { fill: NAVY, type: ShadingType.CLEAR, color: NAVY };
}

function lightBg() {
  return { fill: LIGHT, type: ShadingType.CLEAR, color: LIGHT };
}

function noBorder() {
  return { style: BorderStyle.NONE, size: 0, color: 'auto' };
}

function allNoBorders() {
  return { top: noBorder(), bottom: noBorder(), left: noBorder(), right: noBorder() };
}

function thinBorder() {
  return { style: BorderStyle.SINGLE, size: 1, color: BORDER };
}

function allThinBorders() {
  return { top: thinBorder(), bottom: thinBorder(), left: thinBorder(), right: thinBorder() };
}

// ── DOCUMENT BUILDER ─────────────────────────────────────────────────
function buildDocument(calc: CalculationRecord): Document {
  const tier = calc.rate_tier;

  // ─ Cover header paragraph ─
  const coverHeader = new Paragraph({
    children: [
      new TextRun({
        text: 'FORTIUS',
        bold: true,
        size: 52,
        color: WHITE,
        font: 'Inter',
      }),
    ],
    alignment: AlignmentType.CENTER,
    shading: navyBg(),
    spacing: { before: 200, after: 200 },
  });

  const reportTitle = new Paragraph({
    children: [
      new TextRun({
        text: 'Care Placement Cost Report',
        size: 32,
        color: WHITE,
        font: 'Inter',
      }),
    ],
    alignment: AlignmentType.CENTER,
    shading: navyBg(),
    spacing: { before: 0, after: 300 },
  });

  // ─ Reference / Metadata block ─
  function sectionHeading(text: string): Paragraph {
    return new Paragraph({
      children: [new TextRun({ text: text.toUpperCase(), bold: true, size: 18, color: NAVY, font: 'Inter' })],
      border: { bottom: thinBorder() },
      spacing: { before: 300, after: 160 },
    });
  }

  function fieldRow(label: string, value: string | null | undefined): Paragraph {
    if (!value) return new Paragraph({ text: '' });
    return new Paragraph({
      children: [
        new TextRun({ text: label + ':  ', bold: true, size: 20, color: '64748B', font: 'Inter' }),
        new TextRun({ text: value, size: 20, font: 'Inter' }),
      ],
      spacing: { before: 80, after: 80 },
    });
  }

  // ─ Rate comparison table ─
  function buildRateTable(): Table {
    const tiers = [
      { label: 'Basic', amount: calc.total_basic },
      { label: 'Aggregate Day', amount: calc.total_agg_day },
      { label: 'Full Aggregate', amount: calc.total_full_agg },
    ];

    const headerRow = new TableRow({
      children: ['Rate Tier', 'Total Amount', 'Avg. Per Day'].map(h =>
        new TableCell({
          children: [new Paragraph({
            children: [new TextRun({ text: h, bold: true, size: 18, color: WHITE, font: 'Inter' })],
            alignment: AlignmentType.CENTER,
          })],
          shading: navyBg(),
          margins: { top: 80, bottom: 80, left: 100, right: 100 },
          borders: allNoBorders(),
          verticalAlign: VerticalAlign.CENTER,
        })
      ),
    });

    const dataRows = tiers.map((t, i) => {
      const avgPerDay = calc.chargeable_days > 0 ? t.amount / calc.chargeable_days : 0;
      const isSelected = tier === (i === 0 ? 'basic' : i === 1 ? 'aggregate_day' : 'full_aggregate');
      const bg = isSelected ? { fill: 'E8FAF5', type: ShadingType.CLEAR, color: 'E8FAF5' }
                            : { fill: WHITE, type: ShadingType.CLEAR, color: WHITE };

      return new TableRow({
        children: [
          new TableCell({
            children: [new Paragraph({
              children: [
                new TextRun({ text: t.label + (isSelected ? '  ✓' : ''), bold: isSelected, size: 20, color: isSelected ? TEAL : '0F172A', font: 'Inter' }),
              ],
            })],
            shading: bg,
            margins: { top: 80, bottom: 80, left: 100, right: 100 },
            borders: { top: thinBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({ text: fmtCurrency(t.amount), bold: isSelected, size: 22, color: isSelected ? TEAL : '0F172A', font: 'Courier New' })],
              alignment: AlignmentType.RIGHT,
            })],
            shading: bg,
            margins: { top: 80, bottom: 80, left: 100, right: 100 },
            borders: { top: thinBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({ text: fmtCurrency(avgPerDay) + '/day', size: 18, color: '64748B', font: 'Courier New' })],
              alignment: AlignmentType.RIGHT,
            })],
            shading: bg,
            margins: { top: 80, bottom: 80, left: 100, right: 100 },
            borders: { top: thinBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
        ],
      });
    });

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      layout: TableLayoutType.FIXED,
      rows: [headerRow, ...dataRows],
    });
  }

  // ─ Total cost highlight box ─
  function buildTotalBox(): Table {
    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      layout: TableLayoutType.FIXED,
      rows: [
        new TableRow({
          children: [
            new TableCell({
              children: [
                new Paragraph({
                  children: [new TextRun({ text: `Total Cost Applied (${tierLabel(tier)})`, size: 18, color: 'rgba(255,255,255,0.7)', font: 'Inter' })],
                  alignment: AlignmentType.CENTER,
                  spacing: { before: 100 },
                }),
                new Paragraph({
                  children: [new TextRun({ text: fmtCurrency(calc.total_cost), bold: true, size: 52, color: 'FFFFFF', font: 'Courier New' })],
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 100 },
                }),
              ],
              shading: navyBg(),
              margins: { top: 160, bottom: 160, left: 200, right: 200 },
              borders: allNoBorders(),
            }),
          ],
        }),
      ],
    });
  }

  // ─ Daily breakdown table (up to 365 rows, paginated in large reports) ─
  function buildBreakdownTable(): Table {
    const colWidths = [15, 8, 37, 18, 11, 11];  // percentage widths

    const headerRow = new TableRow({
      tableHeader: true,
      children: ['Date', 'Day', 'Rate period', 'Type', 'Rate', 'Charged'].map((h, i) =>
        new TableCell({
          children: [new Paragraph({
            children: [new TextRun({ text: h, bold: true, size: 16, color: WHITE, font: 'Inter' })],
            alignment: i >= 4 ? AlignmentType.RIGHT : AlignmentType.LEFT,
          })],
          shading: navyBg(),
          width: { size: colWidths[i], type: WidthType.PERCENTAGE },
          margins: { top: 60, bottom: 60, left: 80, right: 80 },
          borders: allNoBorders(),
        })
      ),
    });

    const tierField = (d: DayRecord) =>
      tier === 'aggregate_day' ? d.rateAggDay : tier === 'full_aggregate' ? d.rateFullAgg : d.rateBasic;

    const dataRows = calc.breakdown.map((d, idx) => {
      const isHolRow = d.isHoliday && d.chargeable;
      const isExcRow = !d.chargeable;
      const bg = isHolRow
        ? { fill: 'FEF3C7', type: ShadingType.CLEAR, color: 'FEF3C7' }
        : isExcRow
        ? { fill: 'F8FAFC', type: ShadingType.CLEAR, color: 'F8FAFC' }
        : idx % 2 === 0
        ? { fill: WHITE, type: ShadingType.CLEAR, color: WHITE }
        : { fill: 'FAFAFA', type: ShadingType.CLEAR, color: 'FAFAFA' };

      const textColor = isExcRow ? '94A3B8' : '0F172A';

      return new TableRow({
        children: [
          // Date
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({ text: d.date, size: 16, color: textColor, font: 'Courier New' })],
            })],
            shading: bg,
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            borders: { top: noBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          // Day
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({ text: d.dow, size: 16, color: textColor, font: 'Inter' })],
            })],
            shading: bg,
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            borders: { top: noBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          // Rate period
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({ text: d.ratePeriodLabel, size: 14, color: '64748B', font: 'Inter' })],
            })],
            shading: bg,
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            borders: { top: noBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          // Type
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({
                text: d.isHoliday ? 'School holiday' : 'Term time',
                size: 14,
                color: d.isHoliday ? '92400E' : TEAL,
                font: 'Inter',
              })],
            })],
            shading: bg,
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            borders: { top: noBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          // Rate
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({ text: fmtCurrency(tierField(d)), size: 16, color: textColor, font: 'Courier New' })],
              alignment: AlignmentType.RIGHT,
            })],
            shading: bg,
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            borders: { top: noBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
          // Charged
          new TableCell({
            children: [new Paragraph({
              children: [new TextRun({
                text: d.chargeable ? fmtCurrency(d.chargedAmount) : '—',
                size: 16,
                color: d.chargeable ? '0F172A' : '94A3B8',
                font: 'Courier New',
                bold: false,
              })],
              alignment: AlignmentType.RIGHT,
            })],
            shading: bg,
            margins: { top: 50, bottom: 50, left: 80, right: 80 },
            borders: { top: noBorder(), bottom: thinBorder(), left: noBorder(), right: noBorder() },
          }),
        ],
      });
    });

    // Totals row
    const totalsRow = new TableRow({
      children: [
        new TableCell({
          children: [new Paragraph({
            children: [new TextRun({ text: 'TOTAL', bold: true, size: 18, color: WHITE, font: 'Inter' })],
          })],
          columnSpan: 4,
          shading: navyBg(),
          margins: { top: 80, bottom: 80, left: 80, right: 80 },
          borders: allNoBorders(),
        }),
        new TableCell({
          children: [new Paragraph({
            children: [new TextRun({ text: `${calc.chargeable_days} days`, bold: true, size: 18, color: WHITE, font: 'Inter' })],
            alignment: AlignmentType.RIGHT,
          })],
          shading: navyBg(),
          margins: { top: 80, bottom: 80, left: 80, right: 80 },
          borders: allNoBorders(),
        }),
        new TableCell({
          children: [new Paragraph({
            children: [new TextRun({ text: fmtCurrency(calc.total_cost), bold: true, size: 18, color: TEAL, font: 'Courier New' })],
            alignment: AlignmentType.RIGHT,
          })],
          shading: navyBg(),
          margins: { top: 80, bottom: 80, left: 80, right: 80 },
          borders: allNoBorders(),
        }),
      ],
    });

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      layout: TableLayoutType.FIXED,
      rows: [headerRow, ...dataRows, totalsRow],
    });
  }

  // ── Assemble the document ──────────────────────────────────────────
  return new Document({
    creator: 'Fortius NJC Care Calculator',
    title: `Care Placement Cost Report — ${calc.company_ref}`,
    description: `Generated ${new Date().toISOString()}`,
    styles: {
      default: {
        document: {
          run: { font: 'Inter', size: 20, color: '0F172A' },
          paragraph: { spacing: { line: 276 } },
        },
      },
    },
    sections: [
      {
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                children: [
                  new TextRun({ text: 'Fortius NJC Care Calculator  ·  ', size: 16, color: '64748B', font: 'Inter' }),
                  new TextRun({ text: calc.company_ref, size: 16, bold: true, color: NAVY, font: 'Inter' }),
                  new TextRun({ text: '  ·  CONFIDENTIAL', size: 16, color: '94A3B8', font: 'Inter' }),
                ],
                alignment: AlignmentType.RIGHT,
                border: { bottom: thinBorder() },
                spacing: { after: 100 },
              }),
            ],
          }),
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                children: [
                  new TextRun({ text: `Generated ${new Date().toLocaleDateString('en-GB')} by ${calc.profiles?.full_name ?? 'System'}  ·  Page `, size: 16, color: '94A3B8', font: 'Inter' }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '94A3B8', font: 'Inter' }),
                  new TextRun({ text: ' of ', size: 16, color: '94A3B8', font: 'Inter' }),
                  new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 16, color: '94A3B8', font: 'Inter' }),
                ],
                alignment: AlignmentType.CENTER,
                border: { top: thinBorder() },
              }),
            ],
          }),
        },
        children: [
          // Cover block
          coverHeader,
          reportTitle,

          // ── SECTION 1: Placement reference ──────────────────────────
          sectionHeading('Placement reference'),
          fieldRow('Company reference',  calc.company_ref),
          fieldRow('Child / young person', calc.child_name),
          fieldRow('Placement type',     calc.placement_type),
          fieldRow('Local authority',    calc.local_authority),
          fieldRow('Social worker',      calc.social_worker),
          fieldRow('Generated by',       calc.profiles?.full_name ?? '—'),
          fieldRow('Report date',        new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' })),

          // ── SECTION 2: Care period ───────────────────────────────────
          sectionHeading('Care period'),
          fieldRow('Start date',         fmtDate(calc.care_start)),
          fieldRow('End date',           fmtDate(calc.care_end)),
          fieldRow('Total calendar days', String(calc.total_days)),
          fieldRow('School holiday days', `${calc.holiday_days} (${calc.include_holidays ? 'included in cost' : 'excluded from cost'})`),
          fieldRow('Chargeable days',    String(calc.chargeable_days)),
          fieldRow('Excluded days',      String(calc.excluded_days)),

          // ── SECTION 3: Rate summary ──────────────────────────────────
          sectionHeading('Rate summary — all tiers'),
          buildRateTable(),

          new Paragraph({ text: '', spacing: { before: 240 } }),
          buildTotalBox(),

          // ── SECTION 4: Daily breakdown ───────────────────────────────
          sectionHeading('Daily breakdown'),
          new Paragraph({
            children: [
              new TextRun({ text: 'Highlighted rows: ', size: 18, bold: true, color: '0F172A', font: 'Inter' }),
              new TextRun({ text: 'amber = school holiday, grey = excluded from cost', size: 18, color: '64748B', font: 'Inter' }),
            ],
            spacing: { before: 60, after: 120 },
          }),
          buildBreakdownTable(),

          // ── Disclaimer ────────────────────────────────────────────────
          new Paragraph({
            children: [
              new TextRun({
                text: 'This report is generated automatically from the Fortius NJC Care Calculator using NJC pay rates as published. All figures should be verified against the current NJC pay agreement before use in formal invoicing.',
                size: 16,
                color: '94A3B8',
                font: 'Inter',
                italics: true,
              }),
            ],
            spacing: { before: 400 },
          }),
        ],
      },
    ],
  });
}

// ── MAIN HANDLER ─────────────────────────────────────────────────────
export const handler: Handler = async (event: HandlerEvent) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: CORS, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  // Auth check
  const authHeader = event.headers.authorization ?? '';
  if (!authHeader.startsWith('Bearer ')) {
    return { statusCode: 401, headers: CORS, body: JSON.stringify({ error: 'Unauthorised' }) };
  }

  // Parse body
  let body: RequestBody;
  try {
    body = JSON.parse(event.body ?? '{}');
  } catch {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  const { calculationId, format = 'docx' } = body;
  if (!calculationId) {
    return { statusCode: 400, headers: CORS, body: JSON.stringify({ error: 'calculationId is required' }) };
  }

  const supabase = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  // Verify the calling user owns this calculation
  const userClient = createClient(
    process.env.SUPABASE_URL!,
    process.env.SUPABASE_ANON_KEY!,
    { global: { headers: { Authorization: authHeader } } }
  );
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) {
    return { statusCode: 401, headers: CORS, body: JSON.stringify({ error: 'Unauthorised' }) };
  }

  // Fetch the full calculation record
  const { data: calc, error: fetchError } = await supabase
    .from('calculations')
    .select('*, profiles!inner(full_name, email)')
    .eq('id', calculationId)
    .or(`user_id.eq.${user.id},profiles.role.eq.admin`)
    .single();

  if (fetchError || !calc) {
    return { statusCode: 404, headers: CORS, body: JSON.stringify({ error: 'Calculation not found' }) };
  }

  // Build the Word document
  const doc = buildDocument(calc as CalculationRecord);
  const buffer = await Packer.toBuffer(doc);

  // Upload to Supabase Storage
  const fileName = `${calculationId}-${Date.now()}.docx`;
  const filePath = `reports/${user.id}/${fileName}`;

  const { error: uploadError } = await supabase.storage
    .from('reports')
    .upload(filePath, buffer, {
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      upsert: true,
    });

  if (uploadError) {
    console.error('Storage upload error:', uploadError);
    return { statusCode: 500, headers: CORS, body: JSON.stringify({ error: 'Failed to store report' }) };
  }

  const { data: { publicUrl } } = supabase.storage.from('reports').getPublicUrl(filePath);

  // Save URL back to the calculation record
  await supabase
    .from('calculations')
    .update({ report_docx_path: filePath })
    .eq('id', calculationId);

  return {
    statusCode: 200,
    headers: {
      ...CORS,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      docxUrl: publicUrl,
      filePath,
      message: 'Report generated successfully',
    }),
  };
};
