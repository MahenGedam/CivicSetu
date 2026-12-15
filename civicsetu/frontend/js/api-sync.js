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

  async function login({ name, role, phone, staff_id, id, des }) {
    const payload = {
      name: String(name || '').trim(),
      role: String(role || 'citizen').trim().toLowerCase(),
      phone: phone ? String(phone).trim() : null,
      staff_id: staff_id || id || null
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

  function serializeState() {
    return {
      tickets: S.tickets,
      ledger: S.ledger,
      review: S.review || [],
      slaRules: { Critical: SLA.Critical, High: SLA.High, Medium: SLA.Medium }
    };
  }

  async function pushStateNow() {
    if (!hydrated || syncing) return;
    syncing = true;
    try {
      await apiRequest('/state/sync', {
        method: 'PUT',
        body: JSON.stringify(serializeState())
      });
    } catch (err) {
      console.error('[CivicSetu] State sync failed:', err.message);
      setDbBadge(false, 'Sync failed: ' + err.message);
    } finally {
      syncing = false;
    }
  }

  function scheduleSync() {
    if (!hydrated) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(pushStateNow, 500);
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

      if (!data.tickets || data.tickets.length === 0) {
        await pushStateNow();
      }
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
    logout,
    registerComplaint,
    findComplaintById,
    logActivity,
    pushStateNow,
    hydrateFromBackend,
    copyComplaintId,
    isOnline: () => dbOnline,
    getSession: getStoredSession
  };

  // Wrap renderAll so ticket/officer/citizen updates sync reliably to PostgreSQL
  if (typeof renderAll === 'function') {
    const _origRenderAll = renderAll;
    renderAll = function () {
      const out = _origRenderAll.apply(this, arguments);
      scheduleSync();
      return out;
    };
  }

  // Wrap review() so human review items sync & log
  if (typeof review === 'function') {
    const _origReview = review;
    review = function (text, why) {
      const out = _origReview.apply(this, arguments);
      logActivity('SENT_TO_HUMAN_REVIEW', 'REVIEW', `${why || 'Uncertain routing'}: ${String(text || '').slice(0, 120)}`);
      scheduleSync();
      return out;
    };
  }

  // Log citizen & officer button actions
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-upvote], [data-verify], [data-act], #lg-verify');
    if (!b) return;
    if (b.dataset.upvote) {
      logActivity('CORROBORATED', b.dataset.upvote, 'Citizen tapped +1 I see this too');
    } else if (b.dataset.verify) {
      const map = { confirm: 'CITIZEN_CONFIRMED_FIX', reopen: 'CITIZEN_REOPENED', reject: 'FAKE_CLOSURE_REPORTED' };
      logActivity(map[b.dataset.verify] || 'CITIZEN_VERIFIED', b.dataset.id, `Citizen verification action: ${b.dataset.verify}`);
    } else if (b.dataset.act) {
      const map = { accept: 'OFFICER_ACCEPTED', start: 'OFFICER_WORK_STARTED', resolve: 'OFFICER_UPLOADED_PROOF', ext: 'OFFICER_REQUESTED_EXTENSION', ext_ok: 'SUPERVISOR_APPROVED_EXTENSION' };
      if (map[b.dataset.act]) logActivity(map[b.dataset.act], b.dataset.id, `Officer workflow step: ${b.dataset.act}`);
    } else if (b.id === 'lg-verify') {
      logActivity('LEDGER_VERIFIED', null, 'User verified SHA-256 audit chain');
    }
  });

  // Sync department reassignment & SLA rule edits
  document.addEventListener('change', (e) => {
    if (e.target && e.target.dataset && e.target.dataset.sla) {
      logActivity('SLA_RULE_UPDATED', null, `${e.target.dataset.sla} SLA set to ${e.target.value}h`);
      scheduleSync();
    } else if (e.target && e.target.dataset && e.target.dataset.assign) {
      logActivity('DEPARTMENT_REASSIGNED', e.target.dataset.assign, `Reassigned to ${e.target.value}`);
    }
  });

  // Override Reset Demo Data button so it resets PostgreSQL cleanly
  const resetBtn = document.getElementById('s-reset');
  if (resetBtn) {
    resetBtn.onclick = async () => {
      if (!confirm('Reset demo tickets in the database and reload? (Registered users are preserved.)')) return;
      try {
        await apiRequest('/reset', { method: 'POST' });
        location.reload();
      } catch (err) {
        if (typeof toast === 'function') toast('Reset failed', err.message, 'coral');
      }
    };
  }

  hydrateFromBackend();
})();
