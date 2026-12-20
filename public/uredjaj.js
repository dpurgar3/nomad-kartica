'use strict';
// Pouzdani uređaj za ekran osoblja (/osoblje) i vlasnički admin (/admin). Uređaj vrijedi samo za lokal u kojem je zapamćen (X-Venue dodaje venue.js).
// Vlasnik nakon prijave PIN-om može zapamtiti uređaj (HttpOnly kolačić, vidi server.js), pa ga ubuduće
// aplikacija prepoznaje bez PIN-a. Skripta se ubacuje prije ostalih skripti na tim stranicama.
(function () {
  const KEY = 'nomadAdmin';
  const J = { 'Content-Type': 'application/json' };
  const realFetch = window.fetch.bind(window);
  const getTok = () => { try { return sessionStorage.getItem(KEY) || ''; } catch { return ''; } };
  const setTok = t => { try { sessionStorage.setItem(KEY, t); } catch {} };
  const isAdminApi = u => /^\/api\/admin\//.test(u) && !/^\/api\/admin\/(login|device-login|trust\/forget)/.test(u);
  const pathOf = input => { try { return new URL(typeof input === 'string' ? input : input.url, location.href).pathname; } catch { return ''; } };

  // 1) Nova kartica bez sesije: pokušaj prijavu preko zapamćenog uređaja prije nego se učitaju ostale skripte.
  async function deviceLogin() {
    try {
      const r = await realFetch('/api/admin/device-login', { method: 'POST', headers: J, body: '{}' });
      if (!r.ok) return false;
      setTok((await r.json()).token); return true;
    } catch { return false; }
  }
  if (!getTok()) {
    try {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/admin/device-login', false); x.setRequestHeader('Content-Type', 'application/json'); if (window.NMD_VENUE) x.setRequestHeader('X-Venue', window.NMD_VENUE); x.send('{}');
      if (x.status === 200) setTok(JSON.parse(x.responseText).token);
    } catch {}
  }

  // 2) Admin pozivi uvijek idu s najnovijom sesijom; ako sesija istekne (npr. restart servera), obnovi je preko uređaja.
  window.fetch = async function (input, init) {
    const path = pathOf(input);
    const admin = isAdminApi(path);
    const withToken = (i) => {
      const h = new Headers((i && i.headers) || (typeof input !== 'string' && input.headers) || {});
      if (admin && getTok()) h.set('X-Admin', getTok());
      return Object.assign({}, i || {}, { headers: h });
    };
    let res = await realFetch(input, withToken(init));
    if (admin && res.status === 401 && await deviceLogin()) res = await realFetch(input, withToken(init));
    // 3) Uspješna prijava PIN-om uz označeno "Zapamti ovaj uređaj" → zapamti uređaj
    if (path === '/api/admin/login' && res.ok) {
      const box = document.getElementById('aTrust');
      if (box && box.checked) {
        box.checked = false;
        try { const t = (await res.clone().json()).token; await realFetch('/api/admin/trust', { method: 'POST', headers: Object.assign({ 'X-Admin': t }, J), body: '{}' }); } catch {}
      }
    }
    return res;
  };

  // 4) Kvačica na prijavi i gumb "zaboravi uređaj"
  document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('fAdmin');
    if (form && !document.getElementById('aTrust')) {
      const lab = document.createElement('label'); lab.className = 'small';
      lab.style.cssText = 'display:flex;gap:10px;align-items:center';
      const box = document.createElement('input'); box.type = 'checkbox'; box.id = 'aTrust'; box.style.cssText = 'width:22px;height:22px';
      lab.append(box, document.createTextNode('Zapamti ovaj uređaj (samo za vlasnika)'));
      const err = document.getElementById('aErr');
      if (err) err.before(lab); else form.append(lab);
    }
    const out = document.getElementById('btnOut');
    if (out && !document.getElementById('btnForget')) {
      const b = document.createElement('button'); b.type = 'button'; b.id = 'btnForget'; b.textContent = 'Odjava i zaboravi ovaj uređaj';
      b.className = out.className.replace(/\bhidden\b/g, '').trim();
      const sync = () => b.classList.toggle('hidden', out.classList.contains('hidden'));
      sync(); new MutationObserver(sync).observe(out, { attributes: true, attributeFilter: ['class'] });
      out.after(b);
      b.addEventListener('click', async () => {
        try { await realFetch('/api/admin/trust/forget', { method: 'POST', headers: J, body: '{}' }); } catch {}
        try { sessionStorage.removeItem(KEY); } catch {}
        location.reload();
      });
    }
  });
})();

