'use strict';
(function () {
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let token = null;
  try { token = sessionStorage.getItem('nomadPlatform'); } catch {}
  async function api(path, body) {
    const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Platform': token || '' }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch {}
    if (res.status === 401 && path !== '/api/platform/login') logout();
    if (!res.ok) throw new Error(data.error || 'Greška.');
    return data;
  }
  function logout() { token = null; try { sessionStorage.removeItem('nomadPlatform'); } catch {} $('pMain').classList.add('hidden'); $('pLogin').classList.remove('hidden'); hidePin(); }
  const STATE = { active: ['aktivan', 'ok'], trial: ['proba', 'warn'], expired: ['proba istekla', 'bad'], suspended: ['isključen', 'bad'] };
  const dd = s => s ? new Date(String(s).replace(' ', 'T') + 'Z').toLocaleDateString('hr-HR', { timeZone: 'Europe/Zagreb' }) : '–';
  function showPin(title, pin, v) {
    $('pinTitle').textContent = title; $('pinVal').textContent = pin;
    $('pinLink').textContent = v ? location.origin + v.link : ''; $('pinAdmin').textContent = v ? location.origin + v.link + 'admin' : '';
    $('pinBox').classList.remove('hidden'); $('pinBox').scrollIntoView({ block: 'center' });
  }
  function hidePin() { $('pinVal').textContent = ''; $('pinBox').classList.add('hidden'); }
  async function load() {
    $('mErr').textContent = '';
    try {
      const r = await api('/api/platform/venues');
      $('vTable').innerHTML = '<thead><tr><th>Lokal</th><th>Stanje</th><th>Gosti</th><th>Računi/posjeti</th><th>Zadnji</th><th></th></tr></thead><tbody>' + r.venues.map(v => {
        const [lab, cls] = STATE[v.state] || [v.state, ''];
        const trial = v.state === 'trial' ? ` · još ${v.trialDaysLeft} d` : v.state === 'expired' ? ' · ' + dd(v.trialEndsAt) : '';
        return `<tr><td><b>${esc(v.name)}</b><div class="small">OIB ${esc(v.oib || '–')} · <a href="${esc(v.link)}" target="_blank" rel="noopener">${esc(v.link)}</a></div><div class="small">${esc(v.contactEmail)}</div></td>` +
          `<td><span class="tag ${cls}">${esc(lab)}</span>${esc(trial)}</td><td>${v.guests}</td><td>${v.receipts}</td><td>${dd(v.lastReceiptAt)}</td>` +
          `<td style="white-space:nowrap">` + (v.isDefault ? '' :
            `<button class="btn ghost sm" data-act="ext" data-id="${v.id}" type="button">+30 dana</button> ` +
            `<button class="btn ghost sm" data-act="active" data-id="${v.id}" type="button">Aktiviraj</button> ` +
            `<button class="btn ghost sm" data-act="suspended" data-id="${v.id}" type="button">Isključi</button> ` +
            `<button class="btn ghost sm" data-act="pin" data-id="${v.id}" type="button">Novi PIN vlasnika</button>`) + '</td></tr>';
      }).join('') + '</tbody>';
    } catch (e) { $('mErr').textContent = e.message; }
  }
  $('vTable').addEventListener('click', async e => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    $('mErr').textContent = '';
    try {
      const id = b.dataset.id, act = b.dataset.act;
      if (act === 'ext') await api('/api/platform/venues/' + id, { extendDays: 30 });
      else if (act === 'pin') {
        if (!window.confirm('Napraviti novi vlasnički PIN? Stari prestaje raditi i svi uređaji vlasnika se odjavljuju.')) return;
        const r = await api('/api/platform/venues/' + id + '/owner-pin', {}); const row = b.closest('tr').querySelector('a');
        showPin(`Novi PIN vlasnika (${r.ownerName})`, r.ownerPin, row ? { link: row.getAttribute('href') } : null); return;
      } else {
        if (act === 'suspended' && !window.confirm('Isključiti karticu ovog lokala? Gosti više neće dobivati bodove.')) return;
        await api('/api/platform/venues/' + id, { status: act });
      }
      load();
    } catch (err) { $('mErr').textContent = err.message; }
  });
  $('fLogin').addEventListener('submit', async ev => {
    ev.preventDefault(); $('lErr').textContent = '';
    try { const r = await api('/api/platform/login', { pin: $('pPin').value }); token = r.token; try { sessionStorage.setItem('nomadPlatform', token); } catch {} $('pPin').value = ''; enter(); }
    catch (e) { $('lErr').textContent = e.message; }
  });
  $('fNew').addEventListener('submit', async ev => {
    ev.preventDefault(); $('nErr').textContent = '';
    try {
      const r = await api('/api/platform/venues', { name: $('nName').value, legalName: $('nLegal').value, oib: $('nOib').value, address: $('nAddr').value, contactEmail: $('nMail').value, ownerName: $('nOwner').value, trialDays: +$('nDays').value || 30 });
      showPin(`Vlasnički PIN – ${r.venue.name}`, r.ownerPin, r.venue);
      ['nName', 'nLegal', 'nOib', 'nAddr', 'nMail', 'nOwner'].forEach(i => $(i).value = ''); load();
    } catch (e) { $('nErr').textContent = e.message; }
  });
  $('pinHide').onclick = hidePin;
  function enter() { $('pLogin').classList.add('hidden'); $('pMain').classList.remove('hidden'); load(); }
  if (token) enter();
})();
