const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  validateRealName,
  validatePhone,
  validateLoginPayload,
  formatComplaintId
} = require('../services/validation');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err.message}`);
  }
}

async function run() {
  console.log('\n=== CivicSetu Automated Verification Suite ===\n');

  // 1. Validation Tests (Phase 2)
  await test('TEST 1A: Accepts real citizen name "Rahul Sharma" + valid phone', () => {
    const r = validateLoginPayload({ name: 'Rahul Sharma', role: 'citizen', phone: '9876543210' });
    assert.strictEqual(r.valid, true);
    assert.strictEqual(r.data.name, 'Rahul Sharma');
    assert.strictEqual(r.data.phone, '9876543210');
    assert.strictEqual(r.data.role, 'citizen');
  });

  await test('TEST 1B: Accepts second citizen "Priya Patil" + valid phone', () => {
    const r = validateLoginPayload({ name: 'Priya Patil', role: 'citizen', phone: '8765432109' });
    assert.strictEqual(r.valid, true);
    assert.strictEqual(r.data.name, 'Priya Patil');
  });

  await test('TEST 1C: Rejects generic/forbidden names (Citizen, Guest, User, empty, null)', () => {
    for (const bad of ['Citizen', 'citizen', 'Guest', 'User', '', '   ', null, undefined]) {
      const r = validateRealName(bad);
      assert.strictEqual(r.valid, false, `Expected "${bad}" to be rejected`);
    }
  });

  await test('TEST 1D: Rejects invalid phone numbers', () => {
    for (const badPhone of ['12345', '0123456789', 'abcdefghij', '']) {
      const r = validatePhone(badPhone);
      assert.strictEqual(r.valid, false, `Expected "${badPhone}" to be rejected`);
    }
  });

  await test('TEST 1E: Accepts valid officer login payload', () => {
    const r = validateLoginPayload({ name: 'R. Gawande', role: 'officer', staff_id: 'AMC-FO-1001' });
    assert.strictEqual(r.valid, true);
    assert.strictEqual(r.data.staff_id, 'AMC-FO-1001');
  });

  // 2. Complaint ID Sequence Formatting Tests (Phase 5)
  await test('TEST 5A: Formats unique complaint IDs as CIV-2026-000001, CIV-2026-000002', () => {
    assert.strictEqual(formatComplaintId(1, 2026), 'CIV-2026-000001');
    assert.strictEqual(formatComplaintId(2, 2026), 'CIV-2026-000002');
    assert.strictEqual(formatComplaintId(125, 2026), 'CIV-2026-000125');
  });

  await test('TEST 5B: Frontend no longer uses unreliable CT-410+length ID generation', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/index.html'), 'utf8');
    assert.strictEqual(html.includes('CT-${410+S.tickets.length}'), false, 'Old CT-410+length generator still present');
    assert.strictEqual(html.includes('COMPLAINT REGISTERED SUCCESSFULLY!'), true, 'Success banner missing');
    assert.strictEqual(html.includes('window.CivicSetuAPI.registerComplaint'), true, 'Backend registerComplaint hook missing');
    assert.strictEqual(html.includes('window.CivicSetuAPI.login'), true, 'Backend login hook missing');
    assert.strictEqual(html.includes('window.CivicSetuAPI.logout'), true, 'Backend logout hook missing');
  });

  // 3. Database SQL Files Integrity Checks (Phase 4)
  await test('TEST 4A: SQL files are non-destructive (zero DROP TABLE statements)', () => {
    const sqlFiles = [
      path.join(__dirname, '../../database/schema.sql'),
      path.join(__dirname, '../../database/migrations/001_fix_users_and_constraints.sql'),
      path.join(__dirname, '../../database/migrations/002_complaint_sequence_and_columns.sql'),
      path.join(__dirname, '../../database/supabase_verification.sql')
    ];
    for (const f of sqlFiles) {
      assert.strictEqual(fs.existsSync(f), true, `Missing SQL file: ${f}`);
      const content = fs.readFileSync(f, 'utf8');
      assert.strictEqual(/DROP\s+TABLE/i.test(content), false, `Destructive DROP TABLE found in ${f}`);
    }
  });

  await test('TEST 4B: api-sync.js removes premature ct_login_synced bug', () => {
    const syncJs = fs.readFileSync(path.join(__dirname, '../../frontend/js/api-sync.js'), 'utf8');
    assert.strictEqual(syncJs.includes('ct_login_synced'), false, 'Broken ct_login_synced flag still present');
    assert.strictEqual(syncJs.includes('!res.ok'), true, 'HTTP response status check missing');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.\n`);
  if (failed > 0) process.exit(1);
}

run();
