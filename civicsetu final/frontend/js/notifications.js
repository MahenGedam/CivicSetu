// Bell with "your complaint is solved" messages for signed-in citizens.
(() => {
  const session = () => { try { return JSON.parse(sessionStorage.getItem('ct_demo_user')); } catch { return null; } };
  const el = (tag, css, text) => { const n = document.createElement(tag); n.style.cssText = css; if (text) n.textContent = text; return n; };
  const box = el('div', 'position:fixed;right:16px;bottom:calc(84px + env(safe-area-inset-bottom,0px));z-index:9999;font:14px system-ui,sans-serif;display:none');
  const panel = el('div', 'display:none;position:absolute;right:0;bottom:60px;width:min(320px,85vw);max-height:50vh;overflow:auto;background:#fff;color:#1F2A44;border:1px solid #dde4f0;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.2)');
  const bell = el('button', 'min-width:52px;height:52px;padding:0 12px;border:0;border-radius:26px;background:#1F2A44;color:#fff;font-size:20px;cursor:pointer');
  bell.type = 'button';
  bell.setAttribute('aria-label', 'Notifications');
  box.append(panel, bell);
  document.body.append(box);
  let items = [], busy = false;
  const seen = new Set();

  async function api(path, body) {
    const r = await fetch('/api/notifications' + path, { method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session().token }, body: body && JSON.stringify(body) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  function draw() {
    const unread = items.filter(n => !n.read_at).length;
    bell.textContent = unread ? '🔔 ' + unread : '🔔';
    panel.replaceChildren(...(items.length ? items : [{ message: 'No notifications yet.', read_at: true }]).map(n => {
      const row = el('div', 'padding:12px;border-bottom:1px solid #eee;background:' + (n.read_at ? '#fff' : '#ecfdf5'), n.message);
      if (n.created_at) row.append(el('div', 'font-size:12px;color:#64748b;margin-top:4px', new Date(n.created_at).toLocaleString()));
      return row;
    }));
  }

  async function check() {
    const s = session();
    if (!s || s.role !== 'citizen' || !s.token) { box.style.display = 'none'; panel.style.display = 'none'; items = []; return; }
    box.style.display = 'block';
    if (busy) return;
    busy = true;
    try {
      items = (await api('')).notifications;
      const fresh = items.filter(n => !n.read_at && !seen.has(n.id));
      fresh.forEach(n => {
        seen.add(n.id);
        // Phone/desktop pop-up, only if the citizen allowed it.
        try { if (window.Notification && Notification.permission === 'granted') new Notification('CivicSetu', { body: n.message, tag: 'civ-' + n.id }); } catch {}
      });
      if (fresh.length) {
        panel.style.display = 'block';
        if (window.CivicSetuAPI) window.CivicSetuAPI.hydrateFromBackend();
      }
      draw();
    } catch (e) { console.error('Notifications:', e.message); }
    finally { busy = false; }
  }

  bell.onclick = async () => {
    const open = panel.style.display === 'none';
    panel.style.display = open ? 'block' : 'none';
    try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission(); } catch {}
    // Closing the list marks what was shown as read.
    if (!open && items.length) {
      try { await api('/read', { upTo: items[0].id }); items.forEach(n => n.read_at = n.read_at || true); draw(); } catch (e) { console.error(e.message); }
    }
  };

  check();
  setInterval(check, 20000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
})();
