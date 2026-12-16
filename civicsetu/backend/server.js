const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { pool: defaultPool, verifyConnection } = require('./db');
const { initDatabase } = require('./initDb');
const { validateLoginPayload, formatComplaintId } = require('./services/validation');

// ---- Private Supabase Storage helpers (Node 18+; uses built-in fetch) ----
const STORAGE_BUCKET = 'civicsetu-evidence';
const STORAGE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const STORAGE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

async function uploadProofList(items, complaintId) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const dataUrl = typeof item.url === 'string' ? item.url : '';
    // Already uploaded: preserve the private object path and metadata.
    if (!dataUrl.startsWith('data:')) {
      out.push(item);
      continue;
    }
    if (!STORAGE_URL || !STORAGE_KEY) {
      throw new Error('Supabase Storage is not configured on the backend.');
    }
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
    if (!match) throw new Error('Evidence must be a JPG, PNG, or WEBP image.');
    const mime = match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (!buffer.length || buffer.length > 5 * 1024 * 1024) {
      throw new Error('Each evidence image must be between 1 byte and 5 MB.');
    }
    const ext = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1];
    const safeId = String(complaintId || 'unassigned').replace(/[^a-zA-Z0-9_-]/g, '_');
    const objectPath = `complaints/${safeId}/${crypto.randomUUID()}.${ext}`;
    const uploadUrl = `${STORAGE_URL}/storage/v1/object/${STORAGE_BUCKET}/${objectPath}`;
    const uploaded = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        apikey: STORAGE_KEY,
        Authorization: `Bearer ${STORAGE_KEY}`,
        'Content-Type': mime,
        'x-upsert': 'false'
      },
      body: buffer
    });
    if (!uploaded.ok) {
      const detail = await uploaded.text().catch(() => '');
      throw new Error(`Supabase Storage upload failed (${uploaded.status}): ${detail.slice(0, 300)}`);
    }

    // Private bucket: create a time-limited signed URL for the current UI.
    const signRes = await fetch(`${STORAGE_URL}/storage/v1/object/sign/${STORAGE_BUCKET}/${objectPath}`, {
      method: 'POST',
      headers: {
        apikey: STORAGE_KEY,
        Authorization: `Bearer ${STORAGE_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ expiresIn: 31536000 })
    });
    if (!signRes.ok) {
      const detail = await signRes.text().catch(() => '');
      throw new Error(`Supabase signed URL creation failed (${signRes.status}): ${detail.slice(0, 300)}`);
    }
    const signed = await signRes.json();
    const signedPath = signed.signedURL || signed.signedUrl;
    const signedUrl = signedPath.startsWith('http') ? signedPath : `${STORAGE_URL}/storage/v1${signedPath}`;
    out.push({
      name: String(item.name || `evidence.${ext}`),
      type: mime,
      hash: item.hash || null,
      at: item.at || Date.now(),
      gps: item.gps || null,
      storagePath: objectPath,
      url: signedUrl
    });
  }
  return out;
}

async function uploadTicketEvidence(ticket) {
  const id = ticket.complaintId || ticket.id || 'unassigned';
  const updated = { ...ticket };
  updated.proofs = await uploadProofList(updated.proofs || [], id);
  if (updated.resProof) {
    updated.resProof = (await uploadProofList([updated.resProof], id))[0] || null;
  }
  if (Array.isArray(updated.resProofs)) {
    updated.resProofs = await uploadProofList(updated.resProofs, id);
  }
  if (Array.isArray(updated.resHistory)) {
    const history = [];
    for (const entry of updated.resHistory) {
      const copy = { ...entry };
      if (Array.isArray(copy.proofs)) copy.proofs = await uploadProofList(copy.proofs, id);
      history.push(copy);
    }
    updated.resHistory = history;
  }
  return updated;
}

function rowToTicket(r) {
  return {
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
    reporterPhone: r.reporter_phone || undefined
  };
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
    error: isConnErr ? 'Database unavailable. Please check your Supabase DATABASE_URL connection.' : fallbackMsg,
    detail: err.message
  });
}

function createApp(pool = defaultPool) {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));
  app.use(express.static(path.join(__dirname, '../frontend')));

  // ---- Storage configuration health check (never returns credentials) ----
  app.get('/api/storage/health', (_req, res) => {
    const configured = Boolean(STORAGE_URL && STORAGE_KEY);
    return res.status(configured ? 200 : 503).json({
      ok: configured,
      bucket: STORAGE_BUCKET,
      privacy: 'private',
      configured
    });
  });

  // ---- Health Check ----
  app.get('/api/health', async (_req, res) => {
    try {
      await verifyConnection(pool);
      return res.json({ status: 'ok', database: 'connected' });
    } catch (err) {
      return res.status(503).json({
        status: 'error',
        database: 'disconnected',
        error: err.message
      });
    }
  });

  // ---- Authentication: Login / Register (Citizen, Officer, Senior) ----
  async function handleLogin(req, res) {
    const check = validateLoginPayload(req.body);
    if (!check.valid) {
      return res.status(400).json({ ok: false, error: check.error });
    }

    const { name, role, phone, staff_id } = check.data;
    const client = await pool.connect().catch((err) => {
      handleDbError(res, err, 'Could not connect to database for login.');
      return null;
    });
    if (!client) return;

    try {
      await client.query('BEGIN');

      let existing;
      if (role === 'citizen') {
        existing = await client.query(
          'SELECT * FROM public.users WHERE phone = $1 AND role = $2 LIMIT 1',
          [phone, 'citizen']
        );
      } else {
        existing = await client.query(
          'SELECT * FROM public.users WHERE staff_id = $1 LIMIT 1',
          [staff_id]
        );
      }

      let userRow;
      let isNewUser = false;

      if (existing.rows.length > 0) {
        const upd = await client.query(
          `UPDATE public.users
           SET name = $1,
               login_count = login_count + 1,
               last_login = NOW()
           WHERE id = $2
           RETURNING id, name, role, phone, staff_id, login_count, first_login, last_login`,
          [name, existing.rows[0].id]
        );
        userRow = upd.rows[0];
      } else {
        isNewUser = true;
        const ins = await client.query(
          `INSERT INTO public.users (name, role, phone, staff_id, login_count, first_login, last_login)
           VALUES ($1, $2, $3, $4, 1, NOW(), NOW())
           RETURNING id, name, role, phone, staff_id, login_count, first_login, last_login`,
          [name, role, phone, staff_id]
        );
        userRow = ins.rows[0];
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

      await client.query(
        `INSERT INTO public.user_sessions (token, user_id, role, created_at, expires_at)
         VALUES ($1, $2, $3, NOW(), $4)`,
        [token, userRow.id, userRow.role, expiresAt]
      );

      await client.query(
        `INSERT INTO public.user_activities (user_id, user_name, user_role, staff_id, phone, action, details)
         VALUES ($1, $2, $3, $4, $5, 'LOGIN', $6)`,
        [
          userRow.id,
          userRow.name,
          userRow.role,
          userRow.staff_id,
          userRow.phone,
          isNewUser
            ? `New ${userRow.role} registered and signed in`
            : `Returning ${userRow.role} signed in (login #${userRow.login_count})`
        ]
      );

      await client.query('COMMIT');
      return res.status(isNewUser ? 201 : 200).json({
        ok: true,
        isNewUser,
        user: userRow,
        token
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return handleDbError(res, err, 'Could not complete user registration/login.');
    } finally {
      client.release();
    }
  }

  app.post('/api/auth/login', handleLogin);
  app.post('/api/users/login', handleLogin);

  // ---- Authentication: Verify Session ----
  app.get('/api/auth/me', async (req, res) => {
    const token = getBearerToken(req);
    if (!token) return res.status(401).json({ ok: false, error: 'Missing session token.' });

    try {
      const r = await pool.query(
        `SELECT u.id, u.name, u.role, u.phone, u.staff_id, u.login_count, u.first_login, u.last_login
         FROM public.user_sessions s
         JOIN public.users u ON u.id = s.user_id
         WHERE s.token = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()
         LIMIT 1`,
        [token]
      );
      if (r.rows.length === 0) {
        return res.status(401).json({ ok: false, error: 'Session expired or invalid.' });
      }
      return res.json({ ok: true, user: r.rows[0] });
    } catch (err) {
      return handleDbError(res, err, 'Could not verify session.');
    }
  });

  // ---- Authentication: Logout ----
  app.post('/api/auth/logout', async (req, res) => {
    const token = getBearerToken(req);
    const bodyUser = (req.body && req.body.user) || {};
    const client = await pool.connect().catch((err) => {
      handleDbError(res, err, 'Could not connect to database to record logout.');
      return null;
    });
    if (!client) return;

    try {
      await client.query('BEGIN');

      let userRecord = null;
      if (token) {
        const sRes = await client.query(
          `UPDATE public.user_sessions
           SET revoked_at = NOW()
           WHERE token = $1 AND revoked_at IS NULL
           RETURNING user_id`,
          [token]
        );
        if (sRes.rows.length > 0) {
          const uRes = await client.query(
            'SELECT id, name, role, phone, staff_id FROM public.users WHERE id = $1 LIMIT 1',
            [sRes.rows[0].user_id]
          );
          if (uRes.rows.length > 0) userRecord = uRes.rows[0];
        }
      }

      const logUserId = userRecord ? userRecord.id : (bodyUser.id || null);
      const logName = userRecord ? userRecord.name : (bodyUser.name || 'Signed-out User');
      const logRole = userRecord ? userRecord.role : (bodyUser.role || 'citizen');
      const logPhone = userRecord ? userRecord.phone : (bodyUser.phone || null);
      const logStaff = userRecord ? userRecord.staff_id : (bodyUser.staff_id || null);

      await client.query(
        `INSERT INTO public.user_activities (user_id, user_name, user_role, staff_id, phone, action, details)
         VALUES ($1, $2, $3, $4, $5, 'LOGOUT', $6)`,
        [logUserId, logName, logRole, logStaff, logPhone, `Signed out from ${logRole} session`]
      );

      await client.query('COMMIT');
      return res.json({ ok: true, message: 'Logged out and recorded in database.' });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return handleDbError(res, err, 'Could not complete logout.');
    } finally {
      client.release();
    }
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

  app.get('/api/activities', async (_req, res) => {
    try {
      const r = await pool.query(
        'SELECT * FROM public.user_activities ORDER BY created_at DESC LIMIT 100'
      );
      return res.json(r.rows);
    } catch (err) {
      return handleDbError(res, err, 'Could not fetch activities.');
    }
  });

  app.post('/api/activities', async (req, res) => {
    const {
      user_id = null,
      user_name,
      user_role = 'citizen',
      staff_id = null,
      phone = null,
      ticket_id = null,
      action = 'ACTION',
      details = ''
    } = req.body || {};

    if (!user_name || !String(user_name).trim()) {
      return res.status(400).json({ ok: false, error: 'user_name is required to record activity.' });
    }

    try {
      const r = await pool.query(
        `INSERT INTO public.user_activities (user_id, user_name, user_role, staff_id, phone, ticket_id, action, details)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [user_id, String(user_name).trim(), user_role, staff_id, phone, ticket_id, action, details]
      );
      return res.status(201).json({ ok: true, activity: r.rows[0] });
    } catch (err) {
      return handleDbError(res, err, 'Could not save activity.');
    }
  });

  // ---- Dedicated Complaint Registration (PostgreSQL Sequence CIV-YYYY-XXXXXX) ----
  app.post('/api/complaints', async (req, res) => {
    const body = req.body || {};
    const summary = String(body.summary || '').trim();
    const originalText = String(body.originalText || body.original_text || '').trim();
    const department = String(body.department || '').trim();
    const ward = String(body.ward || '').trim();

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

      const nowEpoch = Math.floor(Date.now() / 1000);
      const createdAtEpoch = Number(body.createdAt) || nowEpoch;
      const slaTotalSec = Number(body.slaTotalSec) || 43200;
      const hash =
        body.hash ||
        '0x' + crypto.createHash('sha256').update(`${complaintId}|${originalText}|${Date.now()}`).digest('hex').slice(0, 12);

      const reporterUserId = body.reporterUserId || null;
      const reporterName = body.reporterName ? String(body.reporterName).trim() : null;
      const reporterPhone = body.reporterPhone ? String(body.reporterPhone).trim() : null;
      const officer = String(body.officer || 'Assigned Ward Officer').trim();
      const priority = String(body.priority || 'Medium').trim();
      const status = String(body.status || 'Assigned').trim();
      const timeline = Array.isArray(body.timeline) && body.timeline.length > 0
        ? body.timeline
        : [['Just now', `Submitted and assigned unique ID ${complaintId}`]];
      const proofs = await uploadProofList(Array.isArray(body.proofs) ? body.proofs : [], complaintId);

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
          body.gps ? JSON.stringify(body.gps) : null,
          reporterUserId, reporterName, reporterPhone
        ]
      );

      const savedTicket = rowToTicket(ins.rows[0]);

      const ledgerEvent = `Registered ${complaintId} and routed to ${department} (${Math.round(slaTotalSec / 3600)}h SLA)`;
      const ledgerHash = crypto
        .createHash('sha256')
        .update(`${complaintId}|${ledgerEvent}|${Date.now()}`)
        .digest('hex');

      await client.query(
        `INSERT INTO public.ledger_entries (ticket_id, ref, time_label, event, tone, hash, ts)
         VALUES ($1, $2, 'Just now', $3, 'emerald', $4, $5)`,
        [complaintId, hash, ledgerEvent, ledgerHash, Date.now()]
      );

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

  // ---- Search & Track Complaints directly from PostgreSQL ----
  app.get('/api/complaints', async (req, res) => {
    try {
      const { search, status, department, reporter_phone } = req.query;
      const conds = [];
      const vals = [];

      if (search && String(search).trim()) {
        vals.push(`%${String(search).trim()}%`);
        conds.push(`(id ILIKE $${vals.length} OR complaint_id ILIKE $${vals.length} OR summary ILIKE $${vals.length} OR ward ILIKE $${vals.length})`);
      }
      if (status && status !== 'all') {
        vals.push(status);
        conds.push(`status = $${vals.length}`);
      }
      if (department && department !== 'all') {
        vals.push(department);
        conds.push(`department = $${vals.length}`);
      }
      if (reporter_phone) {
        vals.push(reporter_phone);
        conds.push(`reporter_phone = $${vals.length}`);
      }

      const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
      const r = await pool.query(`SELECT * FROM public.tickets ${where} ORDER BY created_at DESC, created_at_epoch DESC`, vals);
      return res.json({ ok: true, complaints: r.rows.map(rowToTicket) });
    } catch (err) {
      return handleDbError(res, err, 'Could not load complaints.');
    }
  });

  app.get('/api/complaints/:id', async (req, res) => {
    try {
      const lookup = String(req.params.id || '').trim();
      const r = await pool.query(
        'SELECT * FROM public.tickets WHERE UPPER(id) = UPPER($1) OR UPPER(complaint_id) = UPPER($1) LIMIT 1',
        [lookup]
      );
      if (r.rows.length === 0) {
        return res.status(404).json({ ok: false, error: `Complaint "${lookup}" not found.` });
      }
      return res.json({ ok: true, complaint: rowToTicket(r.rows[0]) });
    } catch (err) {
      return handleDbError(res, err, 'Could not look up complaint.');
    }
  });

  // ---- Legacy / Full State Endpoints ----
  app.get('/api/tickets', async (_req, res) => {
    try {
      const r = await pool.query('SELECT * FROM public.tickets ORDER BY created_at DESC, created_at_epoch DESC');
      return res.json(r.rows.map(rowToTicket));
    } catch (err) {
      return handleDbError(res, err, 'Could not fetch tickets.');
    }
  });

  app.get('/api/ledger', async (_req, res) => {
    try {
      const r = await pool.query('SELECT * FROM public.ledger_entries ORDER BY id ASC');
      return res.json(
        r.rows.map((e) => ({
          ref: e.ref,
          id: e.ticket_id,
          time: e.time_label,
          event: e.event,
          tone: e.tone,
          hash: e.hash,
          ts: Number(e.ts)
        }))
      );
    } catch (err) {
      return handleDbError(res, err, 'Could not fetch ledger.');
    }
  });

  app.get('/api/state', async (_req, res) => {
    try {
      const [tRes, lRes, rRes, sRes] = await Promise.all([
        pool.query('SELECT * FROM public.tickets ORDER BY created_at DESC, created_at_epoch DESC'),
        pool.query('SELECT * FROM public.ledger_entries ORDER BY id ASC'),
        pool.query('SELECT * FROM public.review_queue ORDER BY id DESC'),
        pool.query('SELECT priority, hours FROM public.sla_rules')
      ]);

      const slaRules = { Critical: 4, High: 12, Medium: 24 };
      for (const row of sRes.rows) {
        slaRules[row.priority] = row.hours;
      }

      return res.json({
        ok: true,
        tickets: tRes.rows.map(rowToTicket),
        ledger: lRes.rows.map((e) => ({
          ref: e.ref,
          id: e.ticket_id,
          time: e.time_label,
          event: e.event,
          tone: e.tone,
          hash: e.hash,
          ts: Number(e.ts)
        })),
        review: rRes.rows.map((x) => ({ text: x.text, why: x.why, time: x.time_label })),
        slaRules
      });
    } catch (err) {
      return handleDbError(res, err, 'Could not load application state from database.');
    }
  });

  app.put('/api/state/sync', async (req, res) => {
    const { tickets = [], ledger = [], review = [], slaRules = {} } = req.body || {};
    const client = await pool.connect().catch((err) => {
      handleDbError(res, err, 'Database unavailable during sync.');
      return null;
    });
    if (!client) return;

    try {
      await client.query('BEGIN');

      for (const originalTicket of tickets) {
        const t = await uploadTicketEvidence(originalTicket);
        const cid = t.complaintId || t.id;
        await client.query(
          `INSERT INTO public.tickets (
            id, complaint_id, hash, summary, original_text, department, officer, ward, priority, status,
            corroborations, sla_total_sec, orig_sla, level, breaches,
            created_at_epoch, resolved_at_epoch, assigned_at_epoch, res_at_epoch,
            escalated, accepted, started, strikes, reopens, score,
            note, res_notes, before_label, after_label,
            timeline, proofs, res_proof, res_proofs, res_history, gps, ext_req,
            reporter_user_id, reporter_name, reporter_phone, updated_at
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,
            $11,$12,$13,$14,$15,
            $16,$17,$18,$19,
            $20,$21,$22,$23,$24,$25,
            $26,$27,$28,$29,
            $30::jsonb,$31::jsonb,$32::jsonb,$33::jsonb,$34::jsonb,$35::jsonb,$36::jsonb,
            $37,$38,$39,NOW()
          )
          ON CONFLICT (id) DO UPDATE SET
            complaint_id = COALESCE(EXCLUDED.complaint_id, public.tickets.complaint_id),
            hash = EXCLUDED.hash,
            summary = EXCLUDED.summary,
            original_text = EXCLUDED.original_text,
            department = EXCLUDED.department,
            officer = EXCLUDED.officer,
            ward = EXCLUDED.ward,
            priority = EXCLUDED.priority,
            status = EXCLUDED.status,
            corroborations = EXCLUDED.corroborations,
            sla_total_sec = EXCLUDED.sla_total_sec,
            orig_sla = EXCLUDED.orig_sla,
            level = EXCLUDED.level,
            breaches = EXCLUDED.breaches,
            resolved_at_epoch = EXCLUDED.resolved_at_epoch,
            assigned_at_epoch = EXCLUDED.assigned_at_epoch,
            res_at_epoch = EXCLUDED.res_at_epoch,
            escalated = EXCLUDED.escalated,
            accepted = EXCLUDED.accepted,
            started = EXCLUDED.started,
            strikes = EXCLUDED.strikes,
            reopens = EXCLUDED.reopens,
            score = EXCLUDED.score,
            note = EXCLUDED.note,
            res_notes = EXCLUDED.res_notes,
            before_label = EXCLUDED.before_label,
            after_label = EXCLUDED.after_label,
            timeline = EXCLUDED.timeline,
            proofs = EXCLUDED.proofs,
            res_proof = EXCLUDED.res_proof,
            res_proofs = EXCLUDED.res_proofs,
            res_history = EXCLUDED.res_history,
            gps = EXCLUDED.gps,
            ext_req = EXCLUDED.ext_req,
            reporter_user_id = COALESCE(EXCLUDED.reporter_user_id, public.tickets.reporter_user_id),
            reporter_name = COALESCE(EXCLUDED.reporter_name, public.tickets.reporter_name),
            reporter_phone = COALESCE(EXCLUDED.reporter_phone, public.tickets.reporter_phone),
            updated_at = NOW()`,
          [
            t.id, cid, t.hash || '', t.summary || '', t.originalText || '', t.department || '',
            t.officer || '', t.ward || '', t.priority || 'Medium', t.status || 'Assigned',
            Number(t.corroborations) || 1, Number(t.slaTotalSec) || 43200,
            Number(t.origSla || t.slaTotalSec) || 43200, Number(t.level) || 0, Number(t.breaches) || 0,
            Number(t.createdAt) || Math.floor(Date.now() / 1000),
            t.resolvedAt ? Number(t.resolvedAt) : null,
            t.assignedAt ? Number(t.assignedAt) : null,
            t.resAt ? Number(t.resAt) : null,
            Boolean(t.escalated), Boolean(t.accepted), Boolean(t.started),
            Number(t.strikes) || 0, Number(t.reopens) || 0,
            t.score !== undefined && t.score !== null ? Number(t.score) : null,
            t.note || null, t.resNotes || null, t.beforeLabel || null, t.afterLabel || null,
            JSON.stringify(t.timeline || []),
            JSON.stringify(t.proofs || []),
            t.resProof ? JSON.stringify(t.resProof) : null,
            t.resProofs ? JSON.stringify(t.resProofs) : null,
            JSON.stringify(t.resHistory || []),
            t.gps ? JSON.stringify(t.gps) : null,
            t.extReq ? JSON.stringify(t.extReq) : null,
            t.reporterUserId || null,
            t.reporterName || null,
            t.reporterPhone || null
          ]
        );
      }

      if (Array.isArray(ledger) && ledger.length > 0) {
        await client.query('TRUNCATE public.ledger_entries RESTART IDENTITY');
        for (const e of ledger) {
          await client.query(
            `INSERT INTO public.ledger_entries (ticket_id, ref, time_label, event, tone, hash, ts)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [e.id || 'SYS', e.ref || '—', e.time || 'Just now', e.event || '', e.tone || 'emerald', e.hash || null, Number(e.ts) || Date.now()]
          );
        }
      }

      if (Array.isArray(review)) {
        await client.query('TRUNCATE public.review_queue RESTART IDENTITY');
        for (const item of review) {
          await client.query(
            'INSERT INTO public.review_queue (text, why, time_label) VALUES ($1, $2, $3)',
            [item.text || '', item.why || '', item.time || '']
          );
        }
      }

      for (const [priority, hours] of Object.entries(slaRules)) {
        if (['Critical', 'High', 'Medium'].includes(priority) && Number(hours) >= 1) {
          await client.query(
            `INSERT INTO public.sla_rules (priority, hours) VALUES ($1, $2)
             ON CONFLICT (priority) DO UPDATE SET hours = EXCLUDED.hours`,
            [priority, Number(hours)]
          );
        }
      }

      await client.query('COMMIT');
      return res.json({ ok: true, ticketsSaved: tickets.length, ledgerSaved: ledger.length });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return handleDbError(res, err, 'Could not synchronize state to database.');
    } finally {
      client.release();
    }
  });

  app.post('/api/reset', async (_req, res) => {
    const client = await pool.connect().catch((err) => {
      handleDbError(res, err, 'Database unavailable.');
      return null;
    });
    if (!client) return;

    try {
      await client.query('BEGIN');
      await client.query('TRUNCATE public.tickets, public.ledger_entries, public.review_queue RESTART IDENTITY');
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
