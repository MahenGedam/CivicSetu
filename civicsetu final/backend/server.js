const crypto = require('crypto');
const express = require('express');
const sec = require('./security');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { pool: defaultPool, verifyConnection } = require('./db');
const { initDatabase } = require('./initDb');
const { validateLoginPayload, formatComplaintId } = require('./services/validation');

function rowToTicket(r) {
  return sec.clean({
    id: r.complaint_id || r.id,
    complaintId: r.complaint_id || r.id,
    hash: r.hash,
    summary: r.summary,
    originalText: r.original_text,
    department: r.department,
    officer: r.officer,
    ward: r.ward,
    priority: r.priority,
    status: r.status,
    corroborations: r.corroborations,
    slaTotalSec: r.sla_total_sec,
    origSla: r.orig_sla || r.sla_total_sec,
    level: r.level || 0,
    breaches: r.breaches || 0,
    createdAt: Number(r.created_at_epoch),
    createdAtIso: r.created_at ? new Date(r.created_at).toISOString() : undefined,
    resolvedAt: r.resolved_at_epoch ? Number(r.resolved_at_epoch) : undefined,
    assignedAt: r.assigned_at_epoch ? Number(r.assigned_at_epoch) : undefined,
    resAt: r.res_at_epoch ? Number(r.res_at_epoch) : undefined,
    escalated: Boolean(r.escalated),
    accepted: Boolean(r.accepted),
    started: Boolean(r.started),
    strikes: r.strikes || 0,
    reopens: r.reopens || 0,
    score: r.score,
    note: r.note || undefined,
    resNotes: r.res_notes || undefined,
    beforeLabel: r.before_label || undefined,
    afterLabel: r.after_label || undefined,
    timeline: Array.isArray(r.timeline) ? r.timeline : [],
    proofs: Array.isArray(r.proofs) ? r.proofs : [],
    resProof: r.res_proof || undefined,
    resProofs: r.res_proofs || undefined,
    resHistory: Array.isArray(r.res_history) ? r.res_history : [],
    gps: r.gps || undefined,
    extReq: r.ext_req || undefined,
    reporterUserId: r.reporter_user_id || undefined,
    reporterName: r.reporter_name || undefined,
    reporterPhone: r.reporter_phone || undefined,
    version: r.updated_at ? new Date(r.updated_at).getTime() : 0
  });
}

function getBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return (req.body && req.body.token) ? String(req.body.token).trim() : null;
}

function handleDbError(res, err, fallbackMsg = 'Database operation failed.') {
  console.error('[CivicSetu API Error]', err.message);
  const isConnErr = /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|DATABASE_URL|terminated|connect/i.test(err.message || '');
  return res.status(isConnErr ? 503 : 500).json({
    ok: false,
    error: isConnErr ? 'Database unavailable. Please check your Supabase DATABASE_URL connection.' : fallbackMsg
  });
}

function createApp(pool = defaultPool) {
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req, res, next) => { res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' }); next(); });
  app.use('/api/auth', sec.limiter(30, 15 * 60 * 1000));
  app.use('/api/acc', sec.limiter(10, 15 * 60 * 1000, true));
  app.use(express.json({ limit: '12mb' }));
  app.use(express.urlencoded({ extended: true, limit: '12mb' }));
  app.use(express.static(path.join(__dirname, '../frontend')));

  require('./accountability')(app, pool);
  const commissionerOnly = (req, res, next) => process.env.COMMISSIONER_CODE && req.get('x-staff-code') === process.env.COMMISSIONER_CODE ? next() : res.status(403).json({ ok: false, error: 'Commissioner access required.' });
  app.use(['/api/users', '/api/reset'], commissionerOnly);

  // ---- Every data route needs a live session ----
  const auth = (...roles) => async (req, res, next) => {
    const token = getBearerToken(req);
    if (!token || !token.startsWith('v2.')) return res.status(401).json({ ok: false, error: 'Please sign in again.' });
    try {
      const r = await pool.query(`SELECT u.id, u.name, u.role, u.phone, u.staff_id, u.login_count, u.first_login, u.last_login FROM public.user_sessions s JOIN public.users u ON u.id = s.user_id WHERE s.token = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW() LIMIT 1`, [token]);
      const user = r.rows[0];
      if (!user) return res.status(401).json({ ok: false, error: 'Session expired or invalid.' });
      if (roles.length && !roles.includes(user.role)) return res.status(403).json({ ok: false, error: 'Your role cannot do this.' });
      req.user = user;
      next();
    } catch (err) { return handleDbError(res, err, 'Could not verify session.'); }
  };
  // Other residents' identity and exact location stay private.
  const view = (row, user) => {
    const t = rowToTicket(row);
    const mine = row.reporter_user_id === user.id;
    if (user.role === 'citizen') {
      delete t.reporterName; delete t.reporterPhone; delete t.reporterUserId;
      if (!mine && t.gps) t.gps = { lat: Math.round(t.gps.lat * 1000) / 1000, lng: Math.round(t.gps.lng * 1000) / 1000 };
    }
    return { ...t, mine };
  };
  async function tx(work) {
    const client = await pool.connect();
    try { await client.query('BEGIN'); const out = await work(client); await client.query('COMMIT'); return out; }
    catch (err) { await client.query('ROLLBACK').catch(() => {}); throw err; }
    finally { client.release(); }
  }
  async function ledger(db, ticketId, ref, event, tone = 'emerald') {
    await db.query('SELECT pg_advisory_xact_lock(814001)');
    const prev = (await db.query('SELECT hash FROM public.ledger_entries ORDER BY id DESC LIMIT 1')).rows[0]?.hash || 'GENESIS';
    const ts = Date.now();
    const hash = crypto.createHash('sha256').update(`${prev}|${ticketId}|${event}|Just now|${ts}`).digest('hex');
    await db.query(`INSERT INTO public.ledger_entries (ticket_id, ref, time_label, event, tone, hash, ts) VALUES ($1,$2,'Just now',$3,$4,$5,$6)`, [ticketId, ref, event, tone, hash, ts]);
  }
  const ledgerRow = (e) => sec.clean({ ref: e.ref, id: e.ticket_id, time: e.time_label, event: e.event, tone: e.tone, hash: e.hash, ts: Number(e.ts) });
  const COLS = ['status', 'priority', 'department', 'officer', 'corroborations', 'sla_total_sec', 'level', 'breaches', 'escalated', 'accepted', 'started', 'strikes', 'reopens', 'resolved_at_epoch', 'res_at_epoch', 'res_notes', 'res_proof', 'res_proofs', 'ext_req', 'timeline', 'proofs'];
  const JSONCOLS = ['res_proof', 'res_proofs', 'ext_req', 'timeline', 'proofs'];
  async function save(db, row, change) {
    const keys = Object.keys(change).filter(k => COLS.includes(k));
    const vals = keys.map(k => JSONCOLS.includes(k) && change[k] !== null ? JSON.stringify(change[k]) : change[k]);
    const r = await db.query(`UPDATE public.tickets SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, [row.id, ...vals]);
    return r.rows[0];
  }
  // Server-side SLA escalation (previously done by each browser).
  async function escalate() {
    await tx(async (db) => {
      const due = (await db.query(`SELECT * FROM public.tickets WHERE status NOT IN ('Verified Fixed','Pending Verification','Resolved') AND level < 4 AND created_at_epoch + sla_total_sec <= $1 FOR UPDATE`, [Math.floor(Date.now() / 1000)])).rows;
      for (const t of due) {
        const extra = Math.max(7200, Math.round((t.orig_sla || t.sla_total_sec) * 0.5));
        await save(db, t, { status: 'Escalated', escalated: true, level: t.level + 1, breaches: t.breaches + 1, sla_total_sec: t.sla_total_sec + extra, timeline: [...(t.timeline || []), ['Just now', 'Deadline missed. Escalated.']] });
        await ledger(db, t.id, t.hash, 'SLA breached and escalated', 'rose');
      }
    });
  }


  // ---- Health Check ----
  app.get('/api/health', async (_req, res) => {
    try {
      await verifyConnection(pool);
      return res.json({ status: 'ok', database: 'connected' });
    } catch (err) {
      return res.status(503).json({
        status: 'error',
        database: 'disconnected'
      });
    }
  });

  // ---- Citizen email OTP: accept only a valid Supabase Auth access token ----
  app.post('/api/auth/citizen/email-verified', async (req, res) => {
    const bearer = getBearerToken(req);
    if (!bearer) return res.status(401).json({ ok: false, error: 'Missing Supabase access token.' });
    const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
    const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '';
    if (!supabaseUrl || !supabaseKey) return res.status(503).json({ ok: false, error: 'Render is missing SUPABASE_URL and SUPABASE_ANON_KEY environment variables.' });
    try {
      const authResponse = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: supabaseKey, Authorization: `Bearer ${bearer}` } });
      const authUser = await authResponse.json().catch(() => ({}));
      if (!authResponse.ok || !authUser.id || !authUser.email || !authUser.email_confirmed_at) {
        return res.status(401).json({ ok: false, error: 'Email is not verified or the Supabase session is invalid.' });
      }
      const name = sec.text((req.body && req.body.name) || authUser.user_metadata?.full_name, 80);
      let phone = String((req.body && req.body.phone) || authUser.user_metadata?.phone || '').trim() || null;
      if (name.length < 2 || name.length > 60) return res.status(400).json({ ok: false, error: 'A valid full name is required.' });
      if (phone && !/^[6-9]\d{9}$/.test(phone)) return res.status(400).json({ ok: false, error: 'Mobile number must be a valid 10-digit Indian number.' });
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let existing = await client.query('SELECT * FROM public.users WHERE auth_user_id = $1 OR LOWER(email) = LOWER($2) LIMIT 1 FOR UPDATE', [authUser.id, authUser.email]);
        // An unverified mobile number never links or blocks accounts.
        if (phone && (await client.query("SELECT 1 FROM public.users WHERE phone = $1 AND role = 'citizen' AND id <> $2", [phone, existing.rows[0]?.id || 0])).rows.length) phone = null;
        let userRow; const isNewUser = existing.rows.length === 0;
        if (!isNewUser) {
          const upd = await client.query(
            `UPDATE public.users SET name = $1, phone = COALESCE($2, phone), email = $3, auth_user_id = $4, role = 'citizen', login_count = login_count + 1, last_login = NOW() WHERE id = $5 RETURNING id, name, role, phone, staff_id, email, auth_user_id, login_count, first_login, last_login`,
            [name, phone, authUser.email.toLowerCase(), authUser.id, existing.rows[0].id]);
          userRow = upd.rows[0];
        } else {
          const ins = await client.query(
            `INSERT INTO public.users (name, role, phone, email, auth_user_id, login_count, first_login, last_login) VALUES ($1, 'citizen', $2, $3, $4, 1, NOW(), NOW()) RETURNING id, name, role, phone, staff_id, email, auth_user_id, login_count, first_login, last_login`,
            [name, phone, authUser.email.toLowerCase(), authUser.id]);
          userRow = ins.rows[0];
        }
        const token = sec.newToken();
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        await client.query("INSERT INTO public.user_sessions (token, user_id, role, created_at, expires_at) VALUES ($1, $2, 'citizen', NOW(), $3)", [token, userRow.id, expiresAt]);
        await client.query(`INSERT INTO public.user_activities (user_id, user_name, user_role, phone, action, details) VALUES ($1, $2, 'citizen', $3, 'LOGIN', $4)`, [userRow.id, userRow.name, userRow.phone, isNewUser ? 'New citizen registered after Supabase email OTP verification' : `Citizen signed in with verified email (login #${userRow.login_count})`]);
        await client.query('COMMIT');
        return res.status(isNewUser ? 201 : 200).json({ ok: true, isNewUser, user: userRow, token });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err.code === '23505') return res.status(409).json({ ok: false, error: 'This email or mobile number is already linked to another citizen account. Contact CivicSetu support.' });
        throw err;
      } finally { client.release(); }
    } catch (err) { return handleDbError(res, err, 'Could not create the verified citizen session.'); }
  });

  // ---- Staff login: passcode is checked here, never in the browser ----
  app.post('/api/auth/login', sec.limiter(5, 15 * 60 * 1000, true), async (req, res) => {
    const id = String(req.body?.staff_id || '').trim().toUpperCase();
    if (!sec.checkPasscode(id, req.body?.password)) return res.status(401).json({ ok: false, error: 'Invalid Officer ID or passcode.' });
    const { role, name } = sec.STAFF[id];
    if (req.body.role !== role) return res.status(403).json({ ok: false, error: 'This ID is not valid for that login type.' });
    try {
      const out = await tx(async (db) => {
        const user = (await db.query(`INSERT INTO public.users (name, role, staff_id) VALUES ($1,$2,$3) ON CONFLICT (staff_id) WHERE staff_id IS NOT NULL DO UPDATE SET name = $1, role = $2, login_count = public.users.login_count + 1, last_login = NOW() RETURNING id, name, role, staff_id, login_count, first_login, last_login`, [name, role, id])).rows[0];
        const token = sec.newToken();
        await db.query(`INSERT INTO public.user_sessions (token, user_id, role, created_at, expires_at) VALUES ($1,$2,$3,NOW(),NOW() + INTERVAL '12 hours')`, [token, user.id, role]);
        await db.query(`INSERT INTO public.user_activities (user_id, user_name, user_role, staff_id, action, details) VALUES ($1,$2,$3,$4,'LOGIN','Staff signed in')`, [user.id, name, role, id]);
        return { user, token };
      });
      return res.json({ ok: true, ...out });
    } catch (err) { return handleDbError(res, err, 'Could not complete login.'); }
  });

  app.get('/api/auth/me', auth(), (req, res) => res.json({ ok: true, user: req.user }));

  app.post('/api/auth/logout', auth(), async (req, res) => {
    try {
      await pool.query('UPDATE public.user_sessions SET revoked_at = NOW() WHERE token = $1', [getBearerToken(req)]);
      return res.json({ ok: true });
    } catch (err) { return handleDbError(res, err, 'Could not complete logout.'); }
  });

  // ---- Notifications: each citizen sees only their own ----
  app.get('/api/notifications', auth('citizen'), async (req, res) => {
    try {
      const r = await pool.query('SELECT id, ticket_id, message, created_at, read_at FROM public.notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 20', [req.user.id]);
      return res.json({ ok: true, notifications: r.rows });
    } catch (err) { return handleDbError(res, err, 'Could not load notifications.'); }
  });

  app.post('/api/notifications/read', auth('citizen'), async (req, res) => {
    const upTo = req.body?.upTo;
    if (!Number.isInteger(upTo) || upTo < 1 || upTo > 2147483647) return res.status(400).json({ ok: false, error: 'Invalid notification.' });
    try {
      await pool.query('UPDATE public.notifications SET read_at = NOW() WHERE user_id = $1 AND id <= $2 AND read_at IS NULL', [req.user.id, upTo]);
      return res.json({ ok: true });
    } catch (err) { return handleDbError(res, err, 'Could not update notifications.'); }
  });

  // ---- Users & Activities Inspection ----
  app.get('/api/users', async (_req, res) => {
    try {
      const r = await pool.query(
        'SELECT id, name, role, phone, staff_id, login_count, first_login, last_login FROM public.users ORDER BY id DESC'
      );
      return res.json(r.rows);
    } catch (err) {
      return handleDbError(res, err, 'Could not fetch users.');
    }
  });

  app.get('/api/activities', auth('senior'), async (_req, res) => {
    try {
      const r = await pool.query(
        'SELECT * FROM public.user_activities ORDER BY created_at DESC LIMIT 100'
      );
      return res.json(r.rows);
    } catch (err) {
      return handleDbError(res, err, 'Could not fetch activities.');
    }
  });

  app.post('/api/activities', auth(), async (req, res) => {
    const u = req.user;
    try {
      await pool.query(`INSERT INTO public.user_activities (user_id, user_name, user_role, staff_id, phone, ticket_id, action, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [u.id, u.name, u.role, u.staff_id, u.phone, sec.text(req.body?.ticket_id, 40) || null, sec.text(req.body?.action, 60) || 'ACTION', sec.text(req.body?.details, 300)]);
      return res.status(201).json({ ok: true });
    } catch (err) { return handleDbError(res, err, 'Could not save activity.'); }
  });

  // ---- Dedicated Complaint Registration (PostgreSQL Sequence CIV-YYYY-XXXXXX) ----
  app.post('/api/complaints', auth('citizen'), async (req, res) => {
    const body = req.body || {};
    const summary = sec.text(body.summary, 200);
    const originalText = sec.text(body.originalText, 2000);
    const department = sec.text(body.department, 60);
    const ward = sec.text(body.ward, 80);

    if (!summary || !originalText || !department || !ward) {
      return res.status(400).json({
        ok: false,
        error: 'summary, originalText, department, and ward are required.'
      });
    }

    const client = await pool.connect().catch((err) => {
      handleDbError(res, err, 'Database unavailable. Complaint could not be registered.');
      return null;
    });
    if (!client) return;

    try {
      await client.query('BEGIN');

      const seqRes = await client.query("SELECT nextval('public.complaint_id_seq') AS seq");
      const year = new Date().getFullYear();
      const complaintId = formatComplaintId(seqRes.rows[0].seq, year);

      const createdAtEpoch = Math.floor(Date.now() / 1000);
      const priority = ['Critical', 'High', 'Medium'].includes(body.priority) ? body.priority : 'Medium';
      const rule = (await client.query('SELECT hours FROM public.sla_rules WHERE priority = $1', [priority])).rows[0];
      const slaTotalSec = (rule?.hours || { Critical: 4, High: 12, Medium: 24 }[priority]) * 3600;
      const hash = '0x' + crypto.createHash('sha256').update(`${complaintId}|${originalText}|${Date.now()}`).digest('hex').slice(0, 12);
      const reporterUserId = req.user.id, reporterName = req.user.name, reporterPhone = req.user.phone;
      const officer = sec.OFFICER_FOR[department] || 'Assigned Ward Officer';
      const status = 'Assigned';
      const timeline = [['Just now', `Submitted and assigned unique ID ${complaintId}`]];
      const proofs = sec.photos(body.proofs);
      const g = body.gps;
      const gps = g && Number.isFinite(g.lat) && Number.isFinite(g.lng) ? { lat: g.lat, lng: g.lng } : null;

      const ins = await client.query(
        `INSERT INTO public.tickets (
          id, complaint_id, hash, summary, original_text, department, officer, ward, priority, status,
          corroborations, sla_total_sec, orig_sla, level, breaches,
          created_at_epoch, assigned_at_epoch, escalated, accepted, started, strikes, reopens,
          timeline, proofs, gps, reporter_user_id, reporter_name, reporter_phone, created_at, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
          1,$11,$11,0,0,
          $12,$12,FALSE,FALSE,FALSE,0,0,
          $13::jsonb,$14::jsonb,$15::jsonb,$16,$17,$18,NOW(),NOW()
        )
        RETURNING *`,
        [
          complaintId, complaintId, hash, summary, originalText, department, officer, ward, priority, status,
          slaTotalSec, createdAtEpoch,
          JSON.stringify(timeline), JSON.stringify(proofs),
          gps ? JSON.stringify(gps) : null,
          reporterUserId, reporterName, reporterPhone
        ]
      );

      const savedTicket = view(ins.rows[0], req.user);
      await ledger(client, complaintId, hash, `Registered ${complaintId} and routed to ${department}`);

      if (reporterName) {
        await client.query(
          `INSERT INTO public.user_activities (user_id, user_name, user_role, phone, ticket_id, action, details)
           VALUES ($1, $2, 'citizen', $3, $4, 'COMPLAINT_REGISTERED', $5)`,
          [reporterUserId, reporterName, reporterPhone, complaintId, `${summary} (${department}, ${priority})`]
        );
      }

      await client.query('COMMIT');
      return res.status(201).json({
        ok: true,
        complaintId,
        ticket: savedTicket
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return handleDbError(res, err, 'Could not register complaint in database.');
    } finally {
      client.release();
    }
  });

  // ---- Reads ----
  app.get(['/api/complaints/:id'], auth(), async (req, res) => {
    try {
      const r = await pool.query('SELECT * FROM public.tickets WHERE UPPER(id) = UPPER($1) LIMIT 1', [String(req.params.id).trim()]);
      if (!r.rows.length) return res.status(404).json({ ok: false, error: 'Complaint not found.' });
      return res.json({ ok: true, complaint: view(r.rows[0], req.user) });
    } catch (err) { return handleDbError(res, err, 'Could not look up complaint.'); }
  });

  app.get('/api/state', auth(), async (req, res) => {
    try {
      await escalate();
      const [t, l, q, s] = await Promise.all([
        pool.query('SELECT * FROM public.tickets ORDER BY created_at DESC, created_at_epoch DESC LIMIT 200'),
        pool.query('SELECT * FROM public.ledger_entries ORDER BY id DESC LIMIT 500'),
        req.user.role === 'citizen' ? { rows: [] } : pool.query('SELECT * FROM public.review_queue ORDER BY id DESC LIMIT 100'),
        pool.query('SELECT priority, hours FROM public.sla_rules')
      ]);
      const slaRules = { Critical: 4, High: 12, Medium: 24 };
      for (const row of s.rows) slaRules[row.priority] = row.hours;
      return res.json({ ok: true, tickets: t.rows.map(x => view(x, req.user)), ledger: l.rows.map(ledgerRow),
        review: q.rows.map(x => sec.clean({ text: x.text, why: x.why, time: x.time_label })), slaRules });
    } catch (err) { return handleDbError(res, err, 'Could not load application state.'); }
  });

  // ---- One narrow action at a time, checked against role, ownership and status ----
  app.post('/api/complaints/:id/action', auth(), async (req, res) => {
    const u = req.user, b = req.body || {}, a = b.action;
    try {
      const out = await tx(async (db) => {
        const t = (await db.query('SELECT * FROM public.tickets WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
        if (!t) return { code: 404, error: 'Complaint not found on the server.' };
        const senior = u.role === 'senior';
        const assigned = senior || (u.role === 'officer' && t.officer === u.name);
        const owner = u.role === 'citizen' && t.reporter_user_id === u.id;
        const open = !['Pending Verification', 'Verified Fixed', 'Resolved'].includes(t.status);
        const pending = t.status === 'Pending Verification';
        const now = Math.floor(Date.now() / 1000);
        const note = sec.text(b.note, 500);
        let c, msg;
        if (a === 'corroborate' && u.role === 'citizen' && !owner && t.status !== 'Verified Fixed') {
          const seen = await db.query(`SELECT 1 FROM public.user_activities WHERE user_id = $1 AND ticket_id = $2 AND action = 'CORROBORATED'`, [u.id, t.id]);
          if (seen.rows.length) return { code: 409, error: 'You already confirmed this issue.' };
          c = { corroborations: t.corroborations + 1 }; msg = 'Neighbor corroborated';
        } else if (a === 'accept' && assigned && open) { c = { accepted: true }; msg = 'Officer accepted the complaint'; }
        else if (a === 'start' && assigned && open) { c = { started: true, status: 'In Progress' }; msg = 'Work started'; }
        else if (a === 'resolve' && assigned && open) {
          const p = sec.photos(b.photos);
          if (!p.length || note.length < 5) return { code: 400, error: 'A photo and a short description are required.' };
          c = { status: 'Pending Verification', res_proof: p[0], res_proofs: p, res_notes: note, res_at_epoch: now }; msg = 'Resolution proof uploaded, awaiting citizen';
        } else if (a === 'ext' && assigned && open) {
          const hours = Number(b.hours);
          if (!Number.isInteger(hours) || hours < 1 || hours > 72 || !note) return { code: 400, error: 'Give 1-72 hours and a reason.' };
          c = { ext_req: { hours, reason: note } }; msg = `Extension +${hours}h requested`;
        } else if (a === 'ext_ok' && senior && t.ext_req) { c = { sla_total_sec: t.sla_total_sec + Number(t.ext_req.hours) * 3600, ext_req: null }; msg = 'Extension approved'; }
        else if (a === 'assign' && senior && sec.OFFICER_FOR[b.department]) { c = { department: b.department, officer: sec.OFFICER_FOR[b.department] }; msg = `Reassigned to ${b.department}`; }
        else if (a === 'confirm' && owner && pending) { c = { status: 'Verified Fixed', resolved_at_epoch: now }; msg = 'Citizen confirmed the repair'; }
        else if (a === 'reopen' && owner && pending && note) { c = { status: 'In Progress', reopens: t.reopens + 1, res_proof: null, res_proofs: null }; msg = 'Citizen says the problem still exists: ' + note; }
        else if (a === 'reject' && owner && pending) { c = { status: 'Escalated', priority: 'Critical', escalated: true, strikes: t.strikes + 1 }; msg = 'Fake closure reported'; }
        else return { code: 403, error: 'You cannot do that on this complaint.' };
        c.timeline = [...(t.timeline || []), ['Just now', msg]];
        const row = await save(db, t, c);
        await ledger(db, t.id, t.hash, msg);
        await db.query(`INSERT INTO public.user_activities (user_id, user_name, user_role, staff_id, phone, ticket_id, action, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [u.id, u.name, u.role, u.staff_id, u.phone, t.id, a === 'corroborate' ? 'CORROBORATED' : a.toUpperCase(), msg]);
        return { ticket: view(row, u) };
      });
      if (out.error) return res.status(out.code).json({ ok: false, error: out.error });
      return res.json({ ok: true, ticket: out.ticket });
    } catch (err) { return handleDbError(res, err, 'Could not save that action.'); }
  });

  app.post('/api/sla', auth('senior'), async (req, res) => {
    const { priority, hours } = req.body || {};
    if (!['Critical', 'High', 'Medium'].includes(priority) || !Number.isInteger(hours) || hours < 1 || hours > 720) return res.status(400).json({ ok: false, error: 'Invalid rule.' });
    try {
      await pool.query('INSERT INTO public.sla_rules (priority, hours) VALUES ($1,$2) ON CONFLICT (priority) DO UPDATE SET hours = EXCLUDED.hours', [priority, hours]);
      return res.json({ ok: true });
    } catch (err) { return handleDbError(res, err, 'Could not save the rule.'); }
  });

  app.post('/api/review', auth(), async (req, res) => {
    try {
      await pool.query(`INSERT INTO public.review_queue (text, why, time_label) VALUES ($1,$2,'Just now')`, [sec.text(req.body?.text), sec.text(req.body?.why, 200)]);
      return res.json({ ok: true });
    } catch (err) { return handleDbError(res, err, 'Could not queue for review.'); }
  });

  app.post('/api/reset', async (_req, res) => {
    const client = await pool.connect().catch((err) => {
      handleDbError(res, err, 'Database unavailable.');
      return null;
    });
    if (!client) return;

    try {
      await client.query('BEGIN');
      await client.query('TRUNCATE public.tickets, public.ledger_entries, public.review_queue, public.notifications RESTART IDENTITY');
      await client.query("UPDATE public.sla_rules SET hours = CASE priority WHEN 'Critical' THEN 4 WHEN 'High' THEN 12 ELSE 24 END");
      await client.query('COMMIT');
      return res.json({ ok: true, message: 'Demo tickets reset; registered user accounts preserved.' });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return handleDbError(res, err, 'Could not reset demo tickets.');
    } finally {
      client.release();
    }
  });

  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ ok: false, error: 'API endpoint not found.' });
    }
    return res.sendFile(path.join(__dirname, '../frontend/index.html'));
  });

  return app;
}

async function start() {
  const PORT = process.env.PORT || 3000;
  if (process.env.DATABASE_URL) {
    try {
      await initDatabase({ closePool: false });
    } catch (err) {
      console.error('[CivicSetu] Startup DB init warning:', err.message);
    }
  }
  const app = createApp(defaultPool);
  app.listen(PORT, () => {
    console.log(`[CivicSetu] Server running on http://localhost:${PORT}`);
  });
}

if (require.main === module) {
  start();
}

module.exports = { createApp, rowToTicket };
