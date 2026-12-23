(() => {
  const API = '/api';
  let hydrated = false;
  let syncTimer = null;
  let syncing = false;
  let dbOnline = false;

  function setDbBadge(connected, detail = '') {
    dbOnline = Boolean(connected);
    const notice = document.querySelector('#sidebar > div:last-child');
    if (!notice) return;
    if (connected) {
      notice.className = 'm-3 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900';
      notice.innerHTML = '<b>● Live Supabase PostgreSQL</b><br>Users, logins, unique CIV IDs, complaints &amp; photos sync live.';
    } else {
      notice.className = 'm-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900';
      notice.innerHTML = `<b>● Database Disconnected</b><br>${detail || 'Cannot reach PostgreSQL backend. Check DATABASE_URL.'}`;
    }
  }

  function getStoredSession() {
    try {
      return JSON.parse(sessionStorage.getItem('ct_demo_user') || 'null');
    } catch (_e) {
      return null;
    }
  }

  function saveStoredSession(userObj) {
    try {
      sessionStorage.setItem('ct_demo_user', JSON.stringify(userObj));
    } catch (_e) {}
  }

  function clearStoredSession() {
    try {
      sessionStorage.removeItem('ct_demo_user');
    } catch (_e) {}
  }

  async function apiRequest(path, options = {}) {
    const session = getStoredSession();
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (session && session.token && !headers.Authorization) {
      headers.Authorization = `Bearer ${session.token}`;
    }

    let res;
    try {
      res = await fetch(`${API}${path}`, Object.assign({}, options, { headers }));
    } catch (_netErr) {
      setDbBadge(false, 'Backend server unreachable. Make sure Node.js server is running.');
      throw new Error('Cannot connect to the CivicSetu backend server. Ensure the server is running.');
    }

    let data = {};
    try {
      data = await res.json();
    } catch (_parseErr) {
      data = {};
    }

    if (!res.ok) {
      if (res.status === 503) {
        setDbBadge(false, data.error || 'PostgreSQL database is unavailable.');
      }
      throw new Error(data.error || `Server error (HTTP ${res.status})`);
    }

    setDbBadge(true);
    return data;
  }


  // Supabase Auth client for real citizen email OTP. Officer login remains on its existing path.
  const supabaseUrl = window.CIVICSETU_SUPABASE_URL || '';
  const supabaseAnonKey = window.CIVICSETU_SUPABASE_ANON_KEY || '';
  const supabaseReady = /^https:\/\//.test(supabaseUrl) && !supabaseUrl.includes('PASTE_') && supabaseAnonKey && !supabaseAnonKey.includes('PASTE_');
  const supabaseClient = supabaseReady && window.supabase
    ? window.supabase.createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
    : null;

  async function sendCitizenOTP({ email, name, phone }) {
    if (!supabaseClient) throw new Error('Supabase frontend URL/key are not configured in frontend/js/supabase-config.js.');
    const { error } = await supabaseClient.auth.signInWithOtp({
      email: String(email).trim().toLowerCase(),
      options: { shouldCreateUser: true, data: { full_name: String(name).trim(), phone: phone || null, role: 'citizen' } }
    });
    if (error) throw error;
    return true;
  }

  async function verifyCitizenOTP({ email, token, name, phone }) {
    if (!supabaseClient) throw new Error('Supabase frontend URL/key are not configured in frontend/js/supabase-config.js.');
    const { data, error } = await supabaseClient.auth.verifyOtp({ email: String(email).trim().toLowerCase(), token: String(token).trim(), type: 'email' });
    if (error) throw error;
    if (!data.session || !data.user) throw new Error('Supabase did not return a verified session.');
    const response = await fetch(`${API}/auth/citizen/email-verified`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
      body: JSON.stringify({ name: String(name).trim(), phone: phone || null })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok || !result.user || !result.token) throw new Error(result.error || 'Verified email could not be linked to the CivicSetu citizen profile.');
    const sessionUser = { dbId: result.user.id, name: result.user.name, role: 'citizen', phone: result.user.phone || null, email: result.user.email || String(email).trim().toLowerCase(), authUserId: result.user.auth_user_id || data.user.id, login_count: result.user.login_count, first_login: result.user.first_login, last_login: result.user.last_login, token: result.token, ts: Date.now() };
    saveStoredSession(sessionUser);
    await hydrateFromBackend();
    return { user: sessionUser, isNewUser: Boolean(result.isNewUser) };
  }

  async function login({ name, role, phone, staff_id, id, des, password }) {
    const payload = {
      name: String(name || '').trim(),
      role: String(role || 'citizen').trim().toLowerCase(),
      phone: phone ? String(phone).trim() : null,
      staff_id: staff_id || id || null,
      password
    };

    const data = await apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    if (!data.ok || !data.user || !data.token) {
      throw new Error(data.error || 'Login failed: backend did not return a saved user record.');
    }

    const sessionUser = {
      dbId: data.user.id,
      id: data.user.staff_id || undefined,
      staff_id: data.user.staff_id || null,
      name: data.user.name,
      role: data.user.role,
      phone: data.user.phone || null,
      des: des || undefined,
      login_count: data.user.login_count,
      first_login: data.user.first_login,
      last_login: data.user.last_login,
      token: data.token,
      ts: Date.now()
    };

    saveStoredSession(sessionUser);
    await hydrateFromBackend();
    return { user: sessionUser, isNewUser: Boolean(data.isNewUser) };
  }

  async function logout() {
    const session = getStoredSession();
    try {
      if (session) {
        await apiRequest('/auth/logout', {
          method: 'POST',
          body: JSON.stringify({
            token: session.token || null,
            user: {
              id: session.dbId || null,
              name: session.name,
              role: session.role,
              phone: session.phone || null,
              staff_id: session.staff_id || null
            }
          })
        });
      }
    } catch (err) {
      console.error('[CivicSetu] Logout recording error:', err.message);
      if (typeof toast === 'function') {
        toast('Logout notice', 'Session cleared locally, but database logout log failed: ' + err.message, 'amber');
      }
    } finally {
      clearStoredSession();
      location.reload();
    }
  }

  async function registerComplaint(payload) {
    const session = getStoredSession();
    const enriched = Object.assign({}, payload, {
      reporterUserId: session ? session.dbId || null : null,
      reporterName: session ? session.name || null : null,
      reporterPhone: session ? session.phone || null : null
    });

    const data = await apiRequest('/complaints', {
      method: 'POST',
      body: JSON.stringify(enriched)
    });

    if (!data.ok || !data.complaintId || !data.ticket) {
      throw new Error(data.error || 'Complaint could not be saved in the database.');
    }
    return data;
  }

  async function findComplaintById(complaintId) {
    const clean = String(complaintId || '').trim();
    if (!clean) throw new Error('Enter a Complaint ID to search.');
    return apiRequest(`/complaints/${encodeURIComponent(clean)}`);
  }

  async function logActivity(action, ticketId = null, details = '') {
    const session = getStoredSession();
    if (!session || !session.name) return;
    try {
      await apiRequest('/activities', {
        method: 'POST',
        body: JSON.stringify({
          user_id: session.dbId || null,
          user_name: session.name,
          user_role: session.role || 'citizen',
          staff_id: session.staff_id || null,
          phone: session.phone || null,
          ticket_id: ticketId,
          action,
          details
        })
      });
    } catch (err) {
      console.error('[CivicSetu] Activity log failed:', err.message);
    }
  }

  async function hydrateFromBackend() {
    try {
      const data = await apiRequest('/state');

      if (Array.isArray(data.tickets) && data.tickets.length > 0) {
        S.tickets = data.tickets;
        if (!S.tickets.some((t) => t.id === S.trackId)) S.trackId = S.tickets[0].id;
        if (!S.tickets.some((t) => t.id === S.cmdId)) S.cmdId = S.tickets[0].id;
      }
      if (Array.isArray(data.ledger) && data.ledger.length > 0) {
        S.ledger = data.ledger;
      }
      if (Array.isArray(data.review)) {
        S.review = data.review;
      }
      if (data.slaRules) {
        if (data.slaRules.Critical) SLA.Critical = data.slaRules.Critical;
        if (data.slaRules.High) SLA.High = data.slaRules.High;
        if (data.slaRules.Medium) SLA.Medium = data.slaRules.Medium;
      }

      hydrated = true;
      setDbBadge(true);
      if (typeof renderAll === 'function') renderAll();
    } catch (err) {
      console.error('[CivicSetu] Database hydration failed:', err.message);
      setDbBadge(false, err.message);
      if (typeof toast === 'function') {
        toast('Database unavailable', err.message, 'coral');
      }
    }
  }

  function copyComplaintId(id) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(id).then(() => {
        if (typeof toast === 'function') toast('Copied!', `Complaint ID ${id} copied to clipboard.`, 'emer');
      });
    } else {
      window.prompt('Copy your Complaint ID:', id);
    }
  }

  // Expose public API client for index.html login, logout, complaint creation & tracking
  window.CivicSetuAPI = {
    login,
    sendCitizenOTP,
    verifyCitizenOTP,
    logout,
    registerComplaint,
    findComplaintById,
    logActivity,
    hydrateFromBackend,
    copyComplaintId,
    isOnline: () => dbOnline,
    getSession: getStoredSession
  };

  // ---- Changes go to the server one action at a time; the server decides what is allowed ----
  const notify = (title, msg, tone) => typeof toast === 'function' && toast(title, msg, tone);
  const post = (path, body) => apiRequest(path, { method: 'POST', body: JSON.stringify(body) });
  async function act(id, body) {
    try {
      await post(`/complaints/${encodeURIComponent(id)}/action`, body);
      await hydrateFromBackend();
      notify('Saved', id, 'emer');
      return true;
    } catch (err) { notify('Not saved', err.message, 'coral'); return false; }
  }

  // Capture phase, so these replace the page's old local-only handlers.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-upvote], [data-verify], [data-act], [data-cmd-action]');
    if (!b || b.dataset.act === 'retake') return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const d = b.dataset;
    if (d.upvote) return act(d.upvote, { action: 'corroborate' });
    if (d.verify) {
      let note = '';
      if (d.verify === 'reopen') { note = (window.prompt('Why is the problem still there?') || '').trim(); if (!note) return; }
      if (d.verify === 'reject' && !window.confirm('Report this closure as fake?')) return;
      return act(d.id, { action: d.verify, note });
    }
    if (d.cmdAction) {
      const proof = S.resProof;
      if (!proof || proof.id !== d.id) return notify('Upload resolution proof first', 'Add a photo of the completed work.', 'amber');
      return act(d.id, { action: 'resolve', photos: [proof.proof], note: (document.getElementById('res-notes') || {}).value || '' });
    }
    if (d.act === 'resolve') {
      const photos = S.resPhotos && S.resPhotos.id === d.id ? S.resPhotos.list : [];
      return act(d.id, { action: 'resolve', photos, note: S.resNotesTxt || '' }).then((ok) => { if (ok) { S.resPhotos = null; S.resNotesTxt = ''; } });
    }
    if (d.act === 'ext') {
      const note = (window.prompt('Reason for extra time:') || '').trim();
      if (!note) return;
      return act(d.id, { action: 'ext', note, hours: Number(window.prompt('Extra hours? (1-72)', '6')) });
    }
    return act(d.id, { action: d.act });
  }, true);

  document.addEventListener('change', (e) => {
    const d = (e.target && e.target.dataset) || {};
    if (!d.assign && !d.sla) return;
    e.stopImmediatePropagation();
    if (d.assign) return act(d.assign, { action: 'assign', department: e.target.value });
    post('/sla', { priority: d.sla, hours: Number(e.target.value) })
      .then(() => hydrateFromBackend()).catch((err) => notify('Not saved', err.message, 'coral'));
  }, true);

  if (typeof review === 'function') {
    const _origReview = review;
    review = function (text, why) {
      post('/review', { text, why }).catch(() => {});
      return _origReview.apply(this, arguments);
    };
  }

  const resetBtn = document.getElementById('s-reset');
  if (resetBtn) resetBtn.hidden = true;

  window.CivicSetuAPI.corroborate = (id) => act(id, { action: 'corroborate' });

  if (getStoredSession()) hydrateFromBackend();
})();
