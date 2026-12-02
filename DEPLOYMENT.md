# Fortius NJC Care Calculator — Backend Deployment Guide

## Prerequisites

- Node.js 20+
- Supabase CLI: `npm install -g supabase`
- Netlify CLI: `npm install -g netlify-cli`
- A Supabase account (free tier works): https://supabase.com
- A Netlify account (free tier works): https://netlify.com

---

## Step 1 — Supabase project setup

```bash
# Login
supabase login

# Create a new project (or use the web dashboard)
# Note down: Project URL, anon key, service role key

# Link this repo to your project
supabase link --project-ref your-project-id
```

---

## Step 2 — Run database migrations

```bash
# Apply all migrations in order
supabase db push

# Verify
supabase db diff  # should show no diff if migrations applied cleanly
```

This creates:
- `profiles` table with RLS
- `njc_rate_periods` table with 21 seeded rate periods (April 2005 – March 2026)
- `holiday_periods` table with GIST index and 14 seeded UK school holiday periods
- `calculations` table with full audit trail
- `audit_log` table
- Helper functions: `get_njc_rate_for_date()`, `is_school_holiday()`, `get_overlapping_holidays()`
- Views: `calculations_summary`, `admin_stats`
- Row Level Security policies on all tables

---

## Step 3 — Create Storage bucket

In Supabase Dashboard → Storage → Create bucket:
- Name: `reports`
- Public: **No** (private)
- Allowed MIME types: `application/vnd.openxmlformats-officedocument.wordprocessingml.document`

Or via CLI:
```bash
supabase storage create reports
```

Add a storage policy (in Dashboard → Storage → reports → Policies):
```sql
-- Users can upload to their own folder
CREATE POLICY "users upload own reports"
ON storage.objects FOR INSERT
WITH CHECK (
  bucket_id = 'reports'
  AND auth.uid()::text = (storage.foldername(name))[1]
);

-- Users can read their own reports
CREATE POLICY "users read own reports"
ON storage.objects FOR SELECT
USING (
  bucket_id = 'reports'
  AND auth.uid()::text = (storage.foldername(name))[1]
);

-- Admins can read all reports
CREATE POLICY "admins read all reports"
ON storage.objects FOR SELECT
USING (
  bucket_id = 'reports'
  AND EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  )
);
```

---

## Step 4 — Deploy Supabase Edge Functions

```bash
# Deploy all functions
supabase functions deploy calculate
supabase functions deploy get-calculations
supabase functions deploy admin-holidays
supabase functions deploy admin-rates

# Set secrets for Edge Functions (these are auto-injected in production,
# but needed for local dev via supabase functions serve)
supabase secrets set SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
```

Test locally:
```bash
supabase functions serve calculate --env-file .env.local
# Then: curl -X POST http://localhost:54321/functions/v1/calculate \
#   -H "Authorization: Bearer <user-jwt>" \
#   -H "Content-Type: application/json" \
#   -d '{"companyRef":"TEST-001","careStart":"2025-04-01","careEnd":"2025-07-31","rateTier":"basic","includeHolidays":false}'
```

---

## Step 5 — Create first admin user

```bash
# Set env vars
export SUPABASE_URL=https://your-project-id.supabase.co
export SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

# Install script deps
cd scripts && npm install @supabase/supabase-js && cd ..

# Create admin
node scripts/create-admin.js \
  --email admin@yourcompany.com \
  --name "Your Name" \
  --password "ChangeMe123!"
```

---

## Step 6 — Deploy to Netlify

```bash
# Login
netlify login

# Initialise (links to your Netlify site)
netlify init

# Set environment variables in Netlify (DO NOT commit .env files)
netlify env:set SUPABASE_URL          "https://your-project-id.supabase.co"
netlify env:set SUPABASE_ANON_KEY     "your-anon-key"
netlify env:set SUPABASE_SERVICE_ROLE_KEY "your-service-role-key"
netlify env:set VITE_SUPABASE_URL     "https://your-project-id.supabase.co"
netlify env:set VITE_SUPABASE_ANON_KEY "your-anon-key"

# Install Netlify function dependencies
cd netlify/functions && npm install && cd ../..

# Deploy
netlify deploy --prod
```

---

## Step 7 — Update Supabase Auth settings

In Supabase Dashboard → Authentication → URL Configuration:
- **Site URL**: `https://your-netlify-domain.netlify.app`
- **Redirect URLs**: add `https://your-netlify-domain.netlify.app`

---

## Step 8 (optional) — Microsoft OAuth (Office 365)

1. Go to https://portal.azure.com → Azure Active Directory → App registrations → New registration
2. Name: "Fortius Calculator"
3. Redirect URI: `https://your-project-id.supabase.co/auth/v1/callback`
4. Copy the Application (client) ID and create a client secret
5. In Supabase Dashboard → Authentication → Providers → Azure:
   - Enable: Yes
   - Client ID: (from Azure)
   - Client Secret: (from Azure)
6. Update `supabase/config.toml`:
   ```toml
   [auth.external.azure]
   enabled   = true
   client_id = "env(AZURE_CLIENT_ID)"
   secret    = "env(AZURE_CLIENT_SECRET)"
   ```

---

## Step 9 — Migrate prototype data (if applicable)

If you have existing calculations in the HTML prototype:

```bash
# 1. Open the prototype in a browser
# 2. Open DevTools Console (F12)
# 3. Run: copy(localStorage.getItem('fortius_calculations'))
# 4. Paste into: scripts/export.json
# 5. Run the migration:
node scripts/migrate-from-prototype.js \
  --user-email admin@yourcompany.com \
  --file scripts/export.json
```

---

## Architecture quick reference

```
Browser (React/HTML)
  │
  ├── Supabase JS SDK (auth, realtime)
  │     ├── supabase.auth.signInWithPassword()
  │     ├── supabase.auth.signInWithOAuth({ provider: 'azure' })
  │     └── supabase.functions.invoke('calculate', { body: input })
  │
  ├── Supabase Edge Functions (Deno/TypeScript)
  │     ├── /calculate              ← core engine (replaces all Excel formulas)
  │     ├── /get-calculations       ← paginated history
  │     ├── /admin-holidays         ← holiday CRUD (admin only)
  │     └── /admin-rates            ← rate CRUD (admin only)
  │
  └── Netlify Functions (Node.js)
        └── /generate-report        ← Word/PDF report builder

PostgreSQL (Supabase)
  ├── profiles           (users + roles, RLS)
  ├── njc_rate_periods   (21 rate periods, replaces Excel lookup)
  ├── holiday_periods    (GIST-indexed daterange, replaces binary matrix)
  ├── calculations       (full audit trail + JSONB breakdown)
  └── audit_log          (admin action history)

Supabase Storage
  └── reports/           (generated .docx files)
```

---

## API reference

### Supabase Edge Functions

| Method | Endpoint                     | Auth     | Description                     |
|--------|------------------------------|----------|---------------------------------|
| POST   | `/functions/v1/calculate`    | User     | Run NJC calculation             |
| GET    | `/functions/v1/get-calculations` | User | Paginated history              |
| GET    | `/functions/v1/get-calculations?id=<uuid>` | User | Single record with breakdown |
| GET    | `/functions/v1/admin-holidays` | Admin  | List holiday periods            |
| POST   | `/functions/v1/admin-holidays` | Admin  | Create holiday period           |
| PUT    | `/functions/v1/admin-holidays?id=<n>` | Admin | Update holiday period   |
| DELETE | `/functions/v1/admin-holidays?id=<n>` | Admin | Delete holiday period   |
| GET    | `/functions/v1/admin-rates`  | Admin    | List NJC rate periods           |
| POST   | `/functions/v1/admin-rates`  | Admin    | Create rate period              |
| PUT    | `/functions/v1/admin-rates?id=<n>` | Admin | Update rate period        |
| DELETE | `/functions/v1/admin-rates?id=<n>` | Admin | Delete rate period        |

### Netlify Functions

| Method | Endpoint                           | Auth | Description            |
|--------|------------------------------------|------|------------------------|
| POST   | `/.netlify/functions/generate-report` | User | Generate Word report |

---

## Connecting the frontend

Update the HTML prototype (or React frontend) to call the backend:

```javascript
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY
);

// Sign in
await supabase.auth.signInWithPassword({ email, password });

// Run a calculation
const { data, error } = await supabase.functions.invoke('calculate', {
  body: {
    companyRef: 'FC-2025-001',
    careStart: '2025-04-01',
    careEnd: '2025-07-31',
    rateTier: 'full_aggregate',
    includeHolidays: false,
    childName: 'J.S.',
    localAuthority: 'Kent CC',
  }
});

// Get history
const { data: history } = await supabase.functions.invoke('get-calculations', {
  method: 'GET',
});

// Generate report
const session = await supabase.auth.getSession();
const resp = await fetch('/.netlify/functions/generate-report', {
  method: 'POST',
  headers: {
    'Authorization': `Bearer ${session.data.session?.access_token}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ calculationId: data.id, format: 'docx' }),
});
const { docxUrl } = await resp.json();
window.open(docxUrl);
```

---

## Monitoring and maintenance

### Adding a new NJC rate period (annually, each April)

Option A — Via the admin UI (recommended):
1. Log in as admin → Admin panel → NJC rate periods → Add rate period
2. Enter the new April rate values from the NJC pay award announcement

Option B — Via SQL (for bulk updates):
```sql
INSERT INTO public.njc_rate_periods
  (period_label, valid_from, valid_to, basic_rate, aggregate_day, full_aggregate, source_notes)
VALUES
  ('April 2026 – March 2027', '2026-04-01', '2027-03-31', 13.10, 15.90, 17.20, 'NJC Pay Award 2026');
```

### Adding school holidays (termly)

Option A — Admin UI: Admin panel → School holiday periods → Add period

Option B — SQL:
```sql
INSERT INTO public.holiday_periods (label, period, region)
VALUES ('Easter 2027', daterange('2027-04-02', '2027-04-16', '[]'), 'England');
```

### Useful diagnostic queries

```sql
-- Check which rate period covers today
SELECT * FROM public.get_njc_rate_for_date(CURRENT_DATE);

-- Find all holidays overlapping a care period
SELECT * FROM public.get_overlapping_holidays('2025-04-01', '2025-07-31');

-- Check if a specific date is a school holiday
SELECT public.is_school_holiday('2025-04-14');

-- View system-wide stats (admin)
SELECT * FROM public.admin_stats;

-- Recent calculations summary
SELECT company_ref, care_start, care_end, total_cost, created_at
FROM public.calculations_summary
ORDER BY created_at DESC
LIMIT 20;
```
