const crypto = require('crypto');

const STAFF = {
  'AMC-FO-1001': { role: 'officer', name: 'R. Gawande' },
  'AMC-FO-1002': { role: 'officer', name: 'V. Deshpande' },
  'AMC-FO-1003': { role: 'officer', name: 'M. Kale' },
  'AMC-FO-1004': { role: 'officer', name: 'A. Bansod' },
  'AMC-SO-2001': { role: 'senior', name: 'Executive Engineer' },
  'AMC-SO-2002': { role: 'senior', name: 'Deputy Municipal Commissioner' },
  'AMC-SO-2003': { role: 'senior', name: 'Municipal Commissioner' }
};
const OFFICER_FOR = { 'Electricity & Streetlights': 'R. Gawande', 'Water Supply': 'V. Deshpande', 'Roads': 'M. Kale', 'Sanitation': 'A. Bansod' };

const hashPasscode = (pw, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
function checkPasscode(id, pw) {
  let all = {};
  try { all = JSON.parse(process.env.STAFF_PASSCODES || '{}'); } catch { console.error('STAFF_PASSCODES is not valid JSON.'); }
  const [salt, want] = String(all[id] || '').split(':');
  if (!STAFF[id] || !salt || !want) return false;
  const got = hashPasscode(String(pw || '').replace(/[\s-]/g, '').toUpperCase(), salt).split(':')[1];
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

// In-memory limiter: counts attempts per IP inside a time window.
function limiter(max, ms, failuresOnly) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    let h = hits.get(req.ip);
    if (!h || h.until < now) hits.set(req.ip, h = { n: 0, until: now + ms });
    if (h.n >= max) return res.status(429).json({ ok: false, error: 'Too many attempts. Try again later.' });
    if (failuresOnly) res.on('finish', () => { if (res.statusCode === 401 || res.statusCode === 403) h.n++; });
    else h.n++;
    next();
  };
}

const newToken = () => 'v2.' + crypto.randomBytes(32).toString('hex');
const text = (v, max = 500) => String(v ?? '').replace(/</g, '‹').replace(/>/g, '›').trim().slice(0, max);
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const photos = list => (Array.isArray(list) ? list : []).filter(p => p && typeof p.url === 'string' && p.url.length < 3e6 && PHOTO.test(p.url))
  .slice(0, 5).map(p => ({ url: p.url, hash: /^[a-f0-9]{8,64}$/i.test(p.hash) ? p.hash : crypto.createHash('sha256').update(p.url).digest('hex') }));
// Defuses markup already stored in the database.
function clean(v, key) {
  if (Array.isArray(v)) return v.map(x => clean(x));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, k)]));
  if (typeof v !== 'string') return v;
  if (key === 'url') return PHOTO.test(v) ? v : '';
  if (key === 'id' || key === 'complaintId' || key === 'hash') return v.replace(/[^\w.\-…]/g, '');
  return v.replace(/</g, '‹').replace(/>/g, '›');
}

module.exports = { STAFF, OFFICER_FOR, hashPasscode, checkPasscode, limiter, newToken, text, photos, clean };
