#!/usr/bin/env node
// scripts/create-admin.js
//
// Creates or promotes a user to admin role.
// Run once after deploying to set up the first admin account.
//
// Usage:
//   node scripts/create-admin.js --email admin@yourcompany.com --name "Admin User"
//   node scripts/create-admin.js --email admin@yourcompany.com --promote
//
// Requires: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in environment

const { createClient } = require('@supabase/supabase-js');

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : null;
};

const email    = getArg('--email');
const name     = getArg('--name') ?? email?.split('@')[0] ?? 'Admin';
const promote  = args.includes('--promote');
const password = getArg('--password') ?? 'ChangeMe123!';

if (!email) {
  console.error('Usage: node create-admin.js --email <email> [--name "Full Name"] [--password <pw>] [--promote]');
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } }
);

async function run() {
  console.log(`\n🔧 Fortius — Admin Setup\n`);

  if (promote) {
    // Find existing user and promote
    const { data: users, error } = await supabase.auth.admin.listUsers();
    if (error) { console.error('Failed to list users:', error.message); process.exit(1); }

    const user = users.users.find(u => u.email === email);
    if (!user) {
      console.error(`No user found with email: ${email}`);
      console.log('Create the user first (they can sign up normally) then re-run with --promote');
      process.exit(1);
    }

    const { error: updateError } = await supabase
      .from('profiles')
      .update({ role: 'admin' })
      .eq('id', user.id);

    if (updateError) {
      console.error('Failed to promote user:', updateError.message);
      process.exit(1);
    }

    console.log(`✅ User ${email} promoted to admin role`);
    return;
  }

  // Create new admin user
  const { data: created, error: createError } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: name, role: 'admin' },
  });

  if (createError) {
    if (createError.message.includes('already exists')) {
      console.log(`User ${email} already exists. Use --promote flag to promote an existing user.`);
    } else {
      console.error('Failed to create user:', createError.message);
    }
    process.exit(1);
  }

  // Ensure profile has admin role (trigger may have created it as 'user')
  await supabase
    .from('profiles')
    .upsert({
      id:        created.user.id,
      full_name: name,
      email:     email,
      role:      'admin',
    });

  console.log(`✅ Admin user created:`);
  console.log(`   Email:    ${email}`);
  console.log(`   Name:     ${name}`);
  console.log(`   Password: ${password}`);
  console.log(`\n⚠️  Change the password immediately after first login!\n`);
}

run().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
