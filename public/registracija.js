'use strict';
(function () {
  const $ = id => document.getElementById(id);
  async function call(path, body) {
    const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let data = {}; try { data = await res.json(); } catch {}
    if (!res.ok) throw new Error(data.error || 'Greška.');
    return data;
  }
  (async () => {
    try {
      const r = await call('/api/venues/registration');
      if (r.open) $('fReg').classList.remove('hidden'); else $('closed').textContent = 'Registracija novih lokala trenutno nije otvorena. Javi se za pozivnu šifru.';
    } catch (e) { $('closed').textContent = e.message; }
  })();
  $('fReg').addEventListener('submit', async ev => {
    ev.preventDefault(); $('rErr').textContent = '';
    try {
      const r = await call('/api/venues/register', {
        inviteCode: $('iCode').value, name: $('rName').value, legalName: $('rLegal').value, oib: $('rOib').value, address: $('rAddr').value,
        contactEmail: $('rMail').value, ownerName: $('rOwner').value, ownerPin: $('rPin').value, consent: $('rOk').checked,
      });
      $('rPin').value = ''; $('iCode').value = '';
      const base = location.origin + r.link;
      $('dLink').textContent = base; $('dStaff').textContent = location.origin + r.staffLink; $('dAdmin').href = r.adminLink;
      $('dQr').src = '/api/venue/qr.svg?v=' + encodeURIComponent(r.slug);
      $('fReg').classList.add('hidden'); $('done').classList.remove('hidden');
    } catch (e) { $('rErr').textContent = e.message; }
  });
})();
