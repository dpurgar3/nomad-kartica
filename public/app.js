'use strict';
(function () {
  const $ = id => document.getElementById(id);
  const VIEWS = ['vRegister', 'vLogin', 'vCard', 'vScan', 'vQr', 'vDone', 'vReward', 'vProfile'];
  const SLUG = window.NMD_VENUE || '';
  let cfg = { name: '', legalName: '', oib: '', tagline: '', address: '', contactEmail: '', accent: '', state: 'active', proofMode: 'receipt', pointsMode: 'receipt',
    pointsPerReceipt: 10, pointsPerEuro: 5, rewardPoints: 50, rewardName: 'Nagrada', wifiSsid: '', wifiPassword: '', maxReceiptsPerDay: 1, receiptMaxAgeMinutes: 30 };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const usesReceipt = () => cfg.proofMode !== 'staff';
  const usesStaff = () => cfg.proofMode !== 'receipt';
  let me = null;
  let scanner = null, scanBusy = false;

  // prijava se pamti zasebno za svaki lokal (zadani lokal zadržava stari ključ)
  const KEY = SLUG ? 'nomadToken:' + SLUG : 'nomadToken';
  const store = {
    get() { try { return localStorage.getItem(KEY); } catch { return null; } },
    set(t) { try { localStorage.setItem(KEY, t); } catch {} },
    clear() { try { localStorage.removeItem(KEY); } catch {} },
  };

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const t = store.get(); if (t) headers['X-Token'] = t;
    const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), opts.timeout || 30000);
    let res;
    try { res = await fetch(path, { method: opts.body ? 'POST' : 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: ctrl.signal }); }
    catch (e) { throw new Error(e.name === 'AbortError' ? 'Provjera traje predugo. Pokušaj ponovno za minutu.' : 'Nema veze sa serverom. Provjeri internet i pokušaj ponovno.'); }
    finally { clearTimeout(tm); }
    let data = {}; try { data = await res.json(); } catch {}
    if (!res.ok) { const e = new Error(data.error || 'Nešto nije u redu. Pokušaj ponovno.'); e.status = res.status; throw e; }
    return data;
  }

  function toast(msg) {
    const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; t.setAttribute('role', 'status');
    document.body.appendChild(t); setTimeout(() => t.remove(), 2600);
  }

  function show(view) {
    if (view !== 'vScan') stopScanner();
    VIEWS.forEach(v => $(v).classList.toggle('hidden', v !== view));
    const loggedIn = !!me;
    $('tabs').classList.toggle('hidden', !loggedIn || view === 'vDone');
    $('btnProfile').classList.toggle('hidden', !loggedIn);
    document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === view));
    window.scrollTo(0, 0);
    if (view === 'vScan') startScanner();
    if (view === 'vReward') renderReward();
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
    return d.toLocaleString('hr-HR', { timeZone: 'Europe/Zagreb', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function fmtDay(iso) {
    const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z');
    return d.toLocaleDateString('hr-HR', { timeZone: 'Europe/Zagreb', day: 'numeric', month: 'numeric', year: 'numeric' });
  }
  function euro(c) { return c == null ? '' : (c / 100).toFixed(2).replace('.', ',') + ' €'; }

  const tiers = () => (cfg.rewardTiers && cfg.rewardTiers.length ? cfg.rewardTiers : [{ points: cfg.rewardPoints, name: cfg.rewardName }]);
  const bodova = n => n + ' ' + plural(n, 'bod', 'boda', 'bodova');
  // sljedeća nagrada koju gost još nije skupio; kad su sve skupljene, najveća
  const goalFor = pts => tiers().find(t => pts < t.points) || tiers()[tiers().length - 1];
  function bar(el, pts) {
    const goal = goalFor(pts).points, per = goal / 5;
    el.innerHTML = '';
    for (let i = 0; i < 5; i++) { const s = document.createElement('i'); if (pts >= per * (i + 1)) s.className = 'on'; el.appendChild(s); }
    document.querySelectorAll('.goal').forEach(e => e.textContent = goal);
  }
  // 1 račun, 2–4 računa, 5+ računa (isto za posjete)
  function plural(n, one, few, many) { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? one : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many); }
  function progressMsg(pts) {
    const have = tiers().filter(t => pts >= t.points), next = tiers().find(t => pts < t.points);
    let out = '';
    if (have.length) out = tiers().length === 1 ? 'Imaš dovoljno bodova za <b>nagradu</b>! Preuzmi je i pokaži konobaru.' : 'Možeš preuzeti: <b>' + esc(have[have.length - 1].name) + '</b>.';
    if (!next) return out;
    const reward = '<b>' + esc(next.name) + '</b>', diff = next.points - pts;
    let left;
    if (cfg.pointsMode === 'euro') left = bodova(diff);
    else { const n = Math.ceil(diff / Math.max(1, cfg.pointsPerReceipt)); left = n + ' ' + (usesReceipt() ? plural(n, 'račun', 'računa', 'računa') : plural(n, 'posjet', 'posjeta', 'posjeta')); }
    return (out ? out + ' ' : '') + `Još <b>${left}</b> do nagrade: ${reward}`;
  }

  function renderCard() {
    if (!me) return;
    $('cName').textContent = me.name;
    $('cNo').textContent = me.cardNo;
    $('cPts').textContent = me.points;
    bar($('cBar'), me.points);
    $('cMsg').innerHTML = progressMsg(me.points);
    $('btnClaim').classList.toggle('hidden', me.points < tiers()[0].points && !me.rewards.length);
    $('btnClaim').lastChild.textContent = me.rewards.length ? 'Pokaži nagradu' : tiers().length > 1 ? 'Odaberi nagradu' : 'Preuzmi nagradu';
    const list = $('cList'); list.innerHTML = '';
    if (!me.recent.length) { list.innerHTML = '<div class="empty">Još nema ' + (usesReceipt() ? 'skeniranih računa' : 'posjeta') + '.</div>'; }
    me.recent.forEach(r => {
      const row = document.createElement('div'); row.className = 'item';
      const a = document.createElement('div');
      const t1 = document.createElement('div'); t1.className = 'a'; t1.textContent = r.kind === 'račun' ? ('Račun' + (r.amount_cents != null ? ' · ' + euro(r.amount_cents) : '')) : r.kind === 'posjet' ? ('Posjet' + (r.amount_cents != null ? ' · ' + euro(r.amount_cents) : '')) : 'Bodovi od osoblja';
      const t2 = document.createElement('div'); t2.className = 'b'; t2.textContent = fmtDate(r.at);
      a.append(t1, t2);
      const p = document.createElement('div'); p.className = 'p'; p.textContent = (r.points > 0 ? '+' : '') + r.points;
      row.append(a, p); list.appendChild(row);
    });
    $('pName').textContent = me.name; $('pNo').textContent = me.cardNo;
    $('qrImg').src = '/api/card/' + encodeURIComponent(me.cardNo) + '/qr.svg'; $('qrNo').textContent = me.cardNo; $('qrPts').textContent = me.points;
  }

  function renderReward() {
    if (!me) return;
    const rw = me.rewards[0];
    $('rwNone').classList.toggle('hidden', !!rw);
    $('rwHave').classList.toggle('hidden', !rw);
    $('rwPts').textContent = me.points;
    const list = $('rwList'); list.innerHTML = '';
    for (const t of tiers()) {
      const row = document.createElement('div'); row.className = 'item';
      const a = document.createElement('div');
      const n = document.createElement('div'); n.className = 'a'; n.textContent = t.name;
      const p = document.createElement('div'); p.className = 'b'; p.textContent = bodova(t.points);
      a.append(n, p);
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn tier';
      b.disabled = me.points < t.points; b.textContent = b.disabled ? 'Još ' + (t.points - me.points) : 'Preuzmi';
      b.onclick = () => claim(t);
      row.append(a, b); list.appendChild(row);
    }
    if (rw) {
      document.querySelectorAll('.rwName').forEach(e => e.textContent = rw.name);
      $('rwCode').textContent = rw.code;
      $('rwQr').src = '/api/reward/' + encodeURIComponent(rw.code) + '/qr.svg';
      $('rwExp').textContent = fmtDay(rw.expires_at);
    }
  }

  function shade(hex, f) { // f>0 posvijetli prema bijeloj, f<0 potamni
    const n = parseInt(hex.slice(1), 16); const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.max(0, Math.min(255, Math.round(f > 0 ? v + (255 - v) * f : v * (1 + f)))));
    return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  }
  function applyCfg() {
    const set = (sel, t) => document.querySelectorAll(sel).forEach(e => e.textContent = t);
    if (/^#[0-9a-fA-F]{6}$/.test(cfg.accent || '')) {
      const r = document.documentElement.style;
      r.setProperty('--gold', cfg.accent); r.setProperty('--gold-hi', shade(cfg.accent, 0.4)); r.setProperty('--gold-dim', shade(cfg.accent, -0.4));
    }
    document.title = (cfg.name || 'Kartica') + ' – kartica vjernosti';
    set('#vName', cfg.name); set('#vSub', cfg.tagline); $('vSub').classList.toggle('hidden', !cfg.tagline); set('.vname', cfg.name);
    if (SLUG) $('vLogo').src = '/api/venue/icon.png?v=' + encodeURIComponent(SLUG) + '&s=192&t=' + encodeURIComponent(cfg.logoUrl || '');
    else if (cfg.logoUrl) $('vLogo').src = cfg.logoUrl;
    $('addr').parentNode.classList.toggle('hidden', !cfg.address);
    if (cfg.address) $('addr').textContent = cfg.address;
    set('.ppr', cfg.pointsPerReceipt); set('.ssid', cfg.wifiSsid);
    $('maxDay').textContent = cfg.maxReceiptsPerDay;
    const ageMin = cfg.receiptMaxAgeMinutes || 30;
    const ageTxt = ageMin % 60 === 0
      ? (ageMin / 60) + (ageMin === 60 ? ' sat' : ' sata')
      : ageMin + (ageMin === 1 ? ' minutu' : (ageMin >= 2 && ageMin <= 4 ? ' minute' : ' minuta'));
    const ageEl = $('ageNote');
    if (ageEl) ageEl.innerHTML = 'Račun vrijedi <b>' + ageTxt + '</b> od izdavanja.';
    $('wifiPw').textContent = cfg.wifiPassword || 'Pitaj konobara';
    $('wifiCopy').classList.toggle('hidden', !cfg.wifiPassword);
    $('btnWifi').classList.toggle('hidden', !cfg.wifiSsid);
    // privola: tko je voditelj podataka
    const who = cfg.legalName && cfg.legalName !== cfg.name ? `${cfg.name} (${cfg.legalName}${cfg.oib ? ', OIB ' + cfg.oib : ''})` : `${cfg.name}${cfg.oib ? ' (OIB ' + cfg.oib + ')' : ''}`;
    $('consentTxt').textContent = `Pristajem da ${who} sprema moje ime i broj mobitela radi vođenja kartice vjernosti. Podatke ne dijelimo s drugima, a brisanje možeš zatražiti u lokalu.`;
    $('delTxt').textContent = 'Za brisanje kartice i podataka javi se konobaru' + (cfg.contactEmail ? ' ili na e-mail ' + cfg.contactEmail : '') + '.';
    // način dokazivanja posjeta
    document.querySelectorAll('.receiptOnly').forEach(e => e.classList.toggle('hidden', !usesReceipt()));
    $('btnScan').classList.toggle('hidden', !usesReceipt()); $('tabScan').classList.toggle('hidden', !usesReceipt());
    $('btnQr').classList.toggle('hidden', !usesStaff()); $('tabQr').classList.toggle('hidden', !usesStaff());
    $('scanLbl').innerHTML = cfg.pointsMode === 'euro' ? 'Skeniraj račun · bodovi prema iznosu' : 'Skeniraj račun · +' + esc(cfg.pointsPerReceipt) + ' ' + plural(cfg.pointsPerReceipt, 'bod', 'boda', 'bodova');
    const per = cfg.pointsMode === 'euro' ? `${cfg.pointsPerEuro} ${plural(cfg.pointsPerEuro, 'bod', 'boda', 'bodova')} za svaki potrošeni euro` : `+${cfg.pointsPerReceipt} ${plural(cfg.pointsPerReceipt, 'bod', 'boda', 'bodova')} po ${usesReceipt() ? 'računu' : 'posjetu'}`;
    $('hSub').textContent = per;
    const steps = [
      ['1', `Plati u lokalu ${cfg.name}` + (usesReceipt() ? ' i uzmi račun' : '')],
      ['2', usesReceipt() ? (cfg.pointsMode === 'euro' ? 'Fotografiraj cijeli račun: bodovi prema iznosu' : `Fotografiraj cijeli račun: +${cfg.pointsPerReceipt} ${plural(cfg.pointsPerReceipt, 'bod', 'boda', 'bodova')}`) : `Pokaži QR kartice konobaru: ${per}`],
      ['3', tiers().length === 1 ? `${bodova(tiers()[0].points)} = ${tiers()[0].name}` : `Od ${bodova(tiers()[0].points)} biraš nagradu`],
    ];
    $('steps').innerHTML = '';
    for (const [n, t] of steps) { const d = document.createElement('div'); const b = document.createElement('b'); b.textContent = n; const sp = document.createElement('span'); sp.textContent = t; d.append(b, sp); $('steps').appendChild(d); }
    // popis nagrada i najava novih
    const lines = (el, list) => { el.innerHTML = ''; for (const t of list) { const d = document.createElement('div'); d.className = 'item'; const a = document.createElement('div'); a.className = 'a'; a.textContent = t.name; const p = document.createElement('div'); p.className = 'p'; p.textContent = bodova(t.points); d.append(a, p); el.appendChild(d); } };
    lines($('tierList'), tiers());
    $('rwRule').textContent = cfg.rewardReset ? 'Nakon preuzimanja bilo koje nagrade stanje bodova vraća se na 0.' : 'Oduzima se samo onoliko bodova koliko nagrada stoji.';
    $('nextRule').classList.toggle('hidden', !cfg.rewardResetNext);
    $('nextBox').classList.toggle('hidden', !cfg.rewardNext);
    if (cfg.rewardNext) { $('nextFrom').textContent = cfg.rewardNext.from.split('-').reverse().map(Number).join('.') + '.'; lines($('nextList'), cfg.rewardNext.tiers); }
    // lokal zatvoren (probno razdoblje isteklo / isključen)
    const closed = cfg.state === 'expired' || cfg.state === 'suspended';
    $('closedMsg').classList.toggle('hidden', !closed);
    $('closedMsg').textContent = closed ? (cfg.state === 'suspended' ? 'Kartica ovog lokala je trenutno isključena.' : 'Probno razdoblje kartice je isteklo. Novi bodovi se zasad ne upisuju.') : '';
  }

  // ---------- Fotografija računa ----------
  // Mobitel sam pročita QR kod s fotografije (brzo), a serveru šalje kod + smanjenu fotografiju,
  // na kojoj server provjeri OIB lokala otisnut na vrhu računa.
  function startScanner() { $('sErr').textContent = ''; }
  function stopScanner() {}
  const pause = () => new Promise(r => setTimeout(r, 0));
  function loadImage(file) {
    const url = URL.createObjectURL(file);
    return new Promise((res, rej) => { const i = new Image(); i.onload = () => res({ img: i, url }); i.onerror = () => { URL.revokeObjectURL(url); rej(new Error('img')); }; i.src = url; });
  }
  function drawCrop(img, x, y, w, h, scale, contrast) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(h * scale));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (contrast) ctx.filter = 'grayscale(1) contrast(1.6)';
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
    return c;
  }
  async function findQr(img) {
    const W = img.naturalWidth, H = img.naturalHeight;
    let det = null;
    if ('BarcodeDetector' in window) { try { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) det = new BarcodeDetector({ formats: ['qr_code'] }); } catch {} }
    const read = async c => {
      if (det) { try { const r = await det.detect(c); if (r.length) return r[0].rawValue; } catch {} }
      if (window.jsQR) { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height); const r = jsQR(d.data, c.width, c.height, { inversionAttempts: 'attemptBoth' }); if (r) return r.data; }
      return null;
    };
    const tries = [];
    for (const max of [1600, 1000]) tries.push([0, 0, W, H, max, false]);
    tries.push([0, H * 0.45, W, H * 0.55, 1400, false], [0, H * 0.6, W, H * 0.4, 1200, false]);
    // dugi računi: QR je malen – uvećaj preklapajuće pločice donjeg dijela računa
    const tile = Math.max(150, Math.min(W, H * 0.35)), step = tile / 2;
    for (let y = H - tile; y >= H * 0.3; y -= step) for (let x = 0; x <= Math.max(0, W - tile); x += step) {
      for (const ct of [false, true]) tries.push([x, y, Math.min(tile, W - x), Math.min(tile, H - y), 1300, ct, true]);
      if (x + tile >= W) break;
    }
    for (const [x, y, w, h, max, ct, up] of tries) {
      const s = up ? Math.min(3, max / Math.max(w, h)) : Math.min(1, max / Math.max(w, h));
      const t = await read(drawCrop(img, x, y, w, h, s, ct));
      if (t) return t;
      await pause();
    }
    return null;
  }
  $('sPhoto').addEventListener('change', async ev => {
    const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
    if (!f || scanBusy) return;
    $('sErr').textContent = ''; $('sBusy').classList.remove('hidden'); $('sPhotoBtn').classList.add('hidden');
    let url;
    try {
      let img;
      try { ({ img, url } = await loadImage(f)); } catch { throw new Error('Fotografija se ne može otvoriti. Pokušaj ponovno.'); }
      $('sBusy').textContent = 'Čitam QR kod…';
      const qr = await findQr(img);
      if (!qr) throw new Error('Na fotografiji nisam pronašao QR kod. Slikaj račun izbliza, da QR kod bude oštar. Ako je račun dugačak, presavij srednji dio tako da se vide vrh i QR kod.');
      $('sBusy').textContent = 'Provjeravam račun… (do 15 sekundi)';
      const s = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
      const image = drawCrop(img, 0, 0, img.naturalWidth, img.naturalHeight, s, false).toDataURL('image/jpeg', 0.85);
      await onScan(qr, image);
    } catch (e) { $('sErr').textContent = e.message; }
    finally { if (url) URL.revokeObjectURL(url); $('sBusy').classList.add('hidden'); $('sPhotoBtn').classList.remove('hidden'); }
  });
  async function onScan(qr, image) {
    if (scanBusy) return; scanBusy = true;
    try {
      const r = await api('/api/scan', { body: { qr, image }, timeout: 45000 });
      me = r.me; renderCard();
      $('dAdded').textContent = r.added;
      $('dInfo').textContent = r.amountCents != null ? 'Račun ' + euro(r.amountCents) + ' · ' + new Date().toLocaleDateString('hr-HR') : '';
      $('dPts').textContent = me.points; bar($('dBar'), me.points); $('dMsg').innerHTML = progressMsg(me.points);
      if (navigator.vibrate) navigator.vibrate(80);
      show('vDone');
    } catch (e) {
      if (e.status === 401) return logout();
      $('sErr').textContent = e.message;
      scanBusy = false; return;
    }
    scanBusy = false;
  }

  // ---------- Akcije ----------
  async function refresh() {
    try { me = await api('/api/me'); renderCard(); return true; }
    catch (e) { if (e.status === 401) { store.clear(); me = null; } return false; }
  }
  function logout() { store.clear(); me = null; show('vRegister'); }

  $('fRegister').addEventListener('submit', async ev => {
    ev.preventDefault(); $('rErr').textContent = '';
    try {
      const r = await api('/api/register', { body: { name: $('rName').value, phone: $('rPhone').value, pin: $('rPin').value, consent: $('rConsent').checked } });
      store.set(r.token); me = r.me; renderCard(); show('vCard'); toast('Kartica je spremna!');
    } catch (e) { $('rErr').textContent = e.message; }
  });
  $('fLogin').addEventListener('submit', async ev => {
    ev.preventDefault(); $('lErr').textContent = '';
    try {
      const r = await api('/api/login', { body: { phone: $('lPhone').value, pin: $('lPin').value } });
      store.set(r.token); me = r.me; renderCard(); show('vCard');
    } catch (e) { $('lErr').textContent = e.message; }
  });
  $('toLogin').onclick = () => show('vLogin');
  $('toRegister').onclick = () => show('vRegister');
  $('btnScan').onclick = () => show('vScan');
  $('btnQr').onclick = () => show('vQr');
  $('scanBack').onclick = () => show('vCard');
  $('doneBack').onclick = () => show('vCard');
  $('btnProfile').onclick = () => show('vProfile');
  $('btnLogout').onclick = logout;
  document.querySelectorAll('nav.tabs button').forEach(b => b.onclick = async () => { if (b.dataset.tab !== 'vScan') await refresh(); show(b.dataset.tab); });
  async function loadCfg() { cfg = Object.assign(cfg, await api('/api/config')); applyCfg(); }
  let claiming = false;
  async function claim(t) {
    if (claiming) return;
    if (!window.confirm(`Preuzeti nagradu „${t.name}” za ${bodova(t.points)}? ${cfg.rewardReset ? `Imaš ${bodova(me.points)}, a nakon preuzimanja stanje je 0.` : `Ostaje ti ${bodova(me.points - t.points)}.`}`)) return;
    claiming = true;
    try { const r = await api('/api/reward', { body: { points: t.points, name: t.name } }); me = r.me; renderCard(); show('vReward'); }
    catch (e) {
      toast(e.message);
      if (e.status === 409) { try { await loadCfg(); await refresh(); renderReward(); } catch {} }
    } finally { claiming = false; }
  }
  $('btnClaim').onclick = () => (me.rewards.length || tiers().length > 1 ? show('vReward') : claim(tiers()[0]));
  $('btnWifi').onclick = () => $('wifiSheet').classList.remove('hidden');
  $('wifiClose').onclick = () => $('wifiSheet').classList.add('hidden');
  $('wifiSheet').onclick = e => { if (e.target === $('wifiSheet')) $('wifiSheet').classList.add('hidden'); };
  $('wifiCopy').onclick = async () => {
    try { await navigator.clipboard.writeText(cfg.wifiPassword); toast('Lozinka je kopirana'); }
    catch { toast('Označi lozinku i kopiraj je ručno'); }
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && me) loadCfg().catch(() => {}).then(refresh).then(() => { if (me && !$('vReward').classList.contains('hidden')) renderReward(); }); });

  // ---------- Start ----------
  (async function init() {
    try { cfg = Object.assign(cfg, await api('/api/config')); }
    catch (e) {
      if (e.status === 404 || e.status === 400) {
        document.body.innerHTML = '<main style="padding:40px 24px;text-align:center;font-family:system-ui,sans-serif;color:#F5EEDC"><h1>Lokal nije pronađen</h1><p>Provjeri poveznicu ili QR kod koji si skenirao.</p></main>';
        return;
      }
    }
    applyCfg();
    if (store.get() && await refresh()) show('vCard'); else show('vRegister');
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  })();
})();

