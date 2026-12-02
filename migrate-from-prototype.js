#!/usr/bin/env node
// scripts/migrate-from-prototype.js
//
// Migrates calculation history exported from the HTML prototype
// (which used localStorage) into the Supabase database.
//
// Steps:
//   1. In the HTML prototype, open DevTools Console and run:
//        copy(localStorage.getItem('fortius_calculations'))
//   2. Paste into a file: scripts/export.json
//   3. Run: node scripts/migrate-from-prototype.js --user-email admin@yourcompany.com
//
// Usage:
//   node scripts/migrate-from-prototype.js \
//     --file scripts/export.json \
//     --user-email admin@yourcompany.com

const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : null;
};

const filePath  = getArg('--file') ?? 'scripts/export.json';
const userEmail = getArg('--user-email');

if (!userEmail) {
  console.error('Usage: node migrate-from-prototype.js --user-email <email> [--file <path>]');
  process.exit(1);
}

if (!fs.existsSync(filePath)) {
  console.error(`File not found: ${filePath}`);
  console.log('Export from the prototype first (see script header for instructions)');
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

// Map prototype tier names → DB column names
const TIER_MAP = {
  basic:     'basic',
  agg_day:   'aggregate_day',
  full_agg:  'full_aggregate',
};

async function run() {
  console.log('\n📥 Fortius — Prototype Data Migration\n');

  // Find the user
  const { data: users } = await supabase.auth.admin.listUsers();
  const user = users.users.find(u => u.email === userEmail);
  if (!user) {
    console.error(`User not found: ${userEmail}`);
    process.exit(1);
  }
  console.log(`Found user: ${user.id} (${userEmail})`);

  // Parse the export file
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const calculations = Array.isArray(raw) ? raw : JSON.parse(raw);
  console.log(`Found ${calculations.length} calculations to import\n`);

  let success = 0;
  let skipped = 0;
  let failed  = 0;

  for (const calc of calculations) {
    const tier = TIER_MAP[calc.tier] ?? calc.tier;

    const record = {
      user_id:          user.id,
      company_ref:      calc.companyRef,
      care_start:       calc.startDate,
      care_end:         calc.endDate,
      include_holidays: calc.includeHolidays ?? true,
      rate_tier:        tier,
      child_name:       calc.childName       || null,
      placement_type:   calc.placementType   || null,
      local_authority:  calc.localAuthority  || null,
      social_worker:    calc.socialWorker    || null,
      custom_field_1:   calc.custom1         || null,
      custom_field_2:   calc.custom2         || null,
      total_days:       calc.result?.totalDays       ?? 0,
      chargeable_days:  calc.result?.chargeableDays  ?? 0,
      holiday_days:     calc.result?.holidayDays     ?? 0,
      excluded_days:    calc.result?.excludedDays    ?? 0,
      total_cost:       calc.result?.totalCost       ?? 0,
      total_basic:      calc.result?.totalBasic      ?? 0,
      total_agg_day:    calc.result?.totalAggDay     ?? 0,
      total_full_agg:   calc.result?.totalFullAgg    ?? 0,
      breakdown:        calc.result?.breakdown       ?? [],
      created_at:       calc.createdAt ?? new Date().toISOString(),
    };

    const { error } = await supabase.from('calculations').insert(record);

    if (error) {
      console.error(`  ✗ Failed: ${calc.companyRef} — ${error.message}`);
      failed++;
    } else {
      console.log(`  ✓ Imported: ${calc.companyRef} (${calc.startDate} – ${calc.endDate})`);
      success++;
    }
  }

  console.log(`\n📊 Migration complete:`);
  console.log(`   Imported: ${success}`);
  console.log(`   Skipped:  ${skipped}`);
  console.log(`   Failed:   ${failed}\n`);
}

run().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
