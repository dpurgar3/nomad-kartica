'use strict';
// Kartica "Postavke" u vlasničkom panelu: pravila programa, logotip, QR za goste i osoblje.
(function () {
  const $ = id => document.getElementById(id);
  const A = () => window.NMD_ADMIN;
  let S = null, loaded = false;

  const centsToEur = c => (c / 100).toFixed(2).replace('.', ',');
  function eurToCents(t) {
    const s = String(t || '').trim().replace(',', '.');
    if (!s) return 0;
    if (!/^\d{1,4}(\.\d{1,2})?$/.test(s)) throw new Error('Najmanji iznos nije ispravan (npr. 3,50).');
    return Math.round(parseFloat(s) * 100);
  }
  function parseTiers(t) {
    return String(t || '').split('\n').map(s => s.trim()).filter(Boolean).map(s => {
      const m = s.match(/^(\d+)\s*=\s*(.+)$/);
      if (!m) throw new Error(`Nagrada „${s}” nije ispravna. Upiši npr. 50 = Kava po izboru.`);
      return { points: +m[1], name: m[2].trim() };
    });
  }
  function syncVisibility() {
    const proof = $('sProof').value, euro = $('sPtsMode').value === 'euro';
    $('rowPpr').classList.toggle('hidden', euro);
    $('rowPpe').classList.toggle('hidden', !euro);
    $('rowAge').classList.toggle('hidden', proof === 'staff');
    $('rowOib').classList.toggle('hidden', proof === 'staff');
  }
  function fill(v) {
    S = v;
    $('sName').value = v.name; $('sTag').value = v.tagline; $('sLegal').value = v.legalName; $('sOib').value = v.oib || '';
    $('sAddr').value = v.address; $('sMail').value = v.contactEmail; $('sAccent').value = /^#[0-9a-fA-F]{6}$/.test(v.accent) ? v.accent : '#D4AF5A';
    $('sProof').value = v.proofMode; $('sPtsMode').value = v.pointsMode; $('sPpr').value = v.pointsPerReceipt; $('sPpe').value = v.pointsPerEuro;
    $('sMin').value = v.minReceiptCents ? centsToEur(v.minReceiptCents) : ''; $('sMax').value = v.maxReceiptsPerDay; $('sAge').value = v.receiptMaxAgeMinutes;
    $('sOibChk').checked = !!v.checkOib; $('sRp').value = v.baseRewardPoints; $('sRn').value = v.baseRewardName;
    $('sTiers').value = v.storedTiers.map(t => `${t.points} = ${t.name}`).join('\n'); $('sTf').value = v.tiersFrom; $('sReset').checked = v.storedReset; $('sRd').value = v.rewardValidDays;
    $('sWs').value = v.wifiSsid; $('sWp').value = v.wifiPassword;
    $('sLink').textContent = v.link; $('sLinkStaff').textContent = v.link + 'osoblje';
    $('sQr').src = '/api/venue/qr.svg?v=' + encodeURIComponent(v.slug) + '&t=' + Date.now();
    $('sLogo').src = '/api/venue/icon.png?v=' + encodeURIComponent(v.slug) + '&s=96&t=' + Date.now();
    $('sLogoDel').classList.toggle('hidden', !v.hasLogo);
    syncVisibility();
  }
  async function load() {
    try { fill(await A().api('/api/admin/venue')); loaded = true; loadStaff(); }
    catch (e) { $('sErr').textContent = e.message; }
  }

  $('sProof').addEventListener('change', syncVisibility);
  $('sPtsMode').addEventListener('change', syncVisibility);
  $('fSet').addEventListener('submit', async ev => {
    ev.preventDefault(); $('sErr').textContent = ''; $('sOk').textContent = '';
    try {
      const body = {
        name: $('sName').value, tagline: $('sTag').value, legalName: $('sLegal').value, address: $('sAddr').value, contactEmail: $('sMail').value, accent: $('sAccent').value,
        proofMode: $('sProof').value, pointsMode: $('sPtsMode').value, pointsPerReceipt: +$('sPpr').value, pointsPerEuro: +$('sPpe').value,
        minReceiptCents: eurToCents($('sMin').value), maxReceiptsPerDay: +$('sMax').value, receiptMaxAgeMinutes: +$('sAge').value, checkOib: $('sOibChk').checked,
        rewardPoints: +$('sRp').value, rewardName: $('sRn').value, rewardValidDays: +$('sRd').value, rewardTiers: parseTiers($('sTiers').value), rewardTiersFrom: $('sTf').value, rewardReset: $('sReset').checked, wifiSsid: $('sWs').value, wifiPassword: $('sWp').value,
      };
      const v = await A().api('/api/admin/venue', body, 'PUT');
      fill(v); A().setVenue(Object.assign({}, A().getVenue() || {}, v)); A().reload();
      $('sOk').textContent = 'Spremljeno. Gosti odmah vide nova pravila.';
    } catch (e) { $('sErr').textContent = e.message; }
  });

  $('sCopy').onclick = async () => { try { await navigator.clipboard.writeText(S.link); $('sOk').textContent = 'Poveznica je kopirana.'; } catch { $('sErr').textContent = 'Označi poveznicu i kopiraj je ručno.'; } };
  $('sPrint').onclick = () => {
    const w = window.open('', '_blank'); if (!w) { $('sErr').textContent = 'Preglednik je blokirao prozor za ispis.'; return; }
    const esc = A().esc;
    w.document.write(`<!doctype html><meta charset="utf-8"><title>QR ${esc(S.name)}</title><body style="font-family:system-ui,sans-serif;text-align:center;padding:40px">` +
      `<h1 style="font-size:44px;margin:0 0 6px">${esc(S.name)}</h1><div style="font-size:24px;margin-bottom:20px">Skupljaj bodove – bez kartice</div>` +
      `<img src="/api/venue/qr.svg?v=${encodeURIComponent(S.slug)}" style="width:420px;height:420px"><div style="font-size:22px;margin-top:18px">Skeniraj mobitelom i otvori karticu vjernosti.<br>${S.rewardTiers.map(t => `<b>${t.points}</b> bodova: ${esc(t.name)}`).join('<br>')}</div>` +
      `<script>window.onload=function(){setTimeout(function(){window.print()},400)}<\/script>`);
    w.document.close();
  };

  // logotip: smanji u pregledniku (max 512 px) i pošalji kao PNG
  $('sLogoFile').addEventListener('change', async () => {
    const f = $('sLogoFile').files[0]; $('sLogoFile').value = ''; $('sLogoErr').textContent = '';
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f), k = Math.min(1, 512 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      let data = c.toDataURL('image/png');
      if (data.length > 330000) data = c.toDataURL('image/jpeg', 0.85);
      fill(await A().api('/api/admin/venue/logo', { image: data }));
    } catch (e) { $('sLogoErr').textContent = e.message || 'Slika se ne može pročitati.'; }
  });
  $('sLogoDel').onclick = async () => { try { fill(await A().api('/api/admin/venue/logo', null, 'DELETE')); } catch (e) { $('sLogoErr').textContent = e.message; } };

  // osoblje
  async function loadStaff() {
    try {
      const r = await A().api('/api/admin/staff'), esc = A().esc;
      $('stTable').innerHTML = '<thead><tr><th>Ime</th><th>Uloga</th><th></th></tr></thead><tbody>' + r.list.map(m =>
        `<tr><td><b>${esc(m.name)}</b></td><td>${m.role === 'owner' ? 'vlasnik' : 'osoblje'}${m.envManaged ? ' <span class="tag">PIN na poslužitelju</span>' : ''}</td><td style="text-align:right;white-space:nowrap">` +
        (m.envManaged ? '' : `<button class="btn ghost sm" data-pin="${m.id}" type="button">Novi PIN</button>`) +
        (m.envManaged || m.role === 'owner' ? '' : ` <button class="btn ghost sm" data-del="${m.id}" type="button">Ukloni</button>`) + '</td></tr>').join('') + '</tbody>';
    } catch (e) { $('stErr').textContent = e.message; }
  }
  $('stTable').addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    $('stErr').textContent = ''; $('stOk').textContent = '';
    try {
      if (b.dataset.pin) {
        const pin = window.prompt('Novi PIN (4–8 znamenki):'); if (pin == null) return;
        await A().api('/api/admin/staff/' + b.dataset.pin + '/pin', { pin }); $('stOk').textContent = 'PIN je promijenjen.';
      } else if (b.dataset.del) {
        if (!window.confirm('Ukloniti ovog člana osoblja? PIN mu više neće raditi.')) return;
        await A().api('/api/admin/staff/' + b.dataset.del + '/remove', {}); $('stOk').textContent = 'Uklonjeno.'; loadStaff();
      }
    } catch (err) { $('stErr').textContent = err.message; }
  });
  $('fStaff').addEventListener('submit', async ev => {
    ev.preventDefault(); $('stErr').textContent = ''; $('stOk').textContent = '';
    try { await A().api('/api/admin/staff', { name: $('stName').value, pin: $('stPin').value }); $('stName').value = ''; $('stPin').value = ''; $('stOk').textContent = 'Član osoblja je dodan.'; loadStaff(); }
    catch (err) { $('stErr').textContent = err.message; }
  });

  // prikaz kartice: bez filtra razdoblja; podaci se učitaju pri prvom otvaranju
  document.querySelector('.tabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]'); if (!b) return;
    $('period').classList.toggle('hidden', b.dataset.tab === 'postavke');
    if (b.dataset.tab === 'postavke' && !loaded) load();
  });
  window.NMD_SETTINGS = { open() { loaded = false; } };
})();
