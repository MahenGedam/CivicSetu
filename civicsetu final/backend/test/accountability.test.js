// Needs DATABASE_URL pointing to a disposable database.
process.env.EMPLOYEE_CODE='e'; process.env.SENIOR_CODE='s'; process.env.COMMISSIONER_CODE='c'; delete process.env.GEMINI_API_KEY;
const assert = require('assert'), { initDatabase } = require('../initDb'), { pool } = require('../db'), { createApp } = require('../server');
(async () => {
  await initDatabase({ closePool: false });
  const s = createApp(pool).listen(0), base = `http://localhost:${s.address().port}/api/`;
  const call = async (p, code, body, tok) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-staff-code': code, authorization: 'Bearer ' + tok }, body: body && JSON.stringify(body) }); return { s: r.status, ...await r.json() }; };
  const uid = (await pool.query("INSERT INTO users(name,role,email,auth_user_id) VALUES('Test Person','citizen','t@x.in',gen_random_uuid()) RETURNING id")).rows[0].id;
  await pool.query("INSERT INTO user_sessions(token,user_id,role,expires_at) VALUES('v2.tk',$1,'citizen',NOW()+interval '1 day')", [uid]);
  const make = async () => (await call('complaints', '', { summary: 'Broken road', originalText: 'deep pothole broken road near school', department: 'Roads', ward: 'W1', reporterUserId: uid }, 'v2.tk')).complaintId;
  const a = await make(); await make();
  await pool.query('UPDATE tickets SET created_at_epoch=created_at_epoch-999999 WHERE id=$1', [a]);
  await call('acc/threshold', 'c', { threshold: 1 });
  let d = await call('acc/dashboard', 'c');
  const x = d.complaints.find(c => c.id === a);
  assert(x.level === 2 && x.overdue && x.people === 1 && new Set(d.complaints.map(c => c.group)).size === 1);
  assert.strictEqual(d.alerts[0].count, 2);
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const act = (n, b, code = '', tok = 'v2.tk') => call(`acc/complaints/${a}/${n}`, code, b, tok);
  assert.strictEqual((await act('photo', { image })).s, 200);
  assert.strictEqual((await act('resolve', { image, note: 'filled' }, 'e')).s, 200);
  assert.strictEqual((await act('reopen', {})).s, 200);
  await act('resolve', { image }, 'e');
  assert.strictEqual((await act('confirm', { rating: 4 })).s, 200);
  d = await call('acc/dashboard', 'c'); assert.strictEqual(d.employees[0].rating, 4);
  assert.strictEqual((await call('acc/dashboard', 'bad', null, 'no')).s, 401);
  assert.strictEqual((await call('users', 'bad')).s, 403);
  console.log('PASS accountability flow'); s.close(); await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
