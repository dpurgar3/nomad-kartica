// NOMAd kartica vjernosti – server (Node.js + Express + SQLite)
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const Database = require('better-sqlite3');
const QRCode = require('qrcode');
const { checkOibPhoto, validOib } = require('./receipt-check');
const V = require('./lib/venues');

// ---------- Postavke (.env) ----------
loadEnv(path.join(__dirname, '.env'));
const CFG = {
  port: int(process.env.PORT, 3000),
  dbFile: process.env.DB_FILE || path.join(__dirname, 'data', 'nomad.db'),
  adminPin: process.env.ADMIN_PIN || '',
  // Zadani lokal (NOMAd) otvara se na korijenu stranice; ostali lokali su na /v/<oznaka>/
  defaultSlug: (process.env.DEFAULT_VENUE_SLUG || 'nomad').toLowerCase().replace(/[^a-z0-9-]/g, '') || 'nomad',
  // PIN vlasnika platforme (Dražen) za /platforma – bez njega je upravljanje lokalima isključeno
  platformPin: process.env.PLATFORM_PIN || '',
  // Šifra za samostalnu registraciju novog lokala (/registracija); bez nje je registracija zatvorena
  inviteCode: process.env.VENUE_INVITE_CODE || '',
  // Dodatni članovi osoblja (vlasnik se prijavljuje s ADMIN_PIN). Povezuju se s gostom po imenu.
  // PIN-ovi osoblja dolaze ISKLJUČIVO iz varijabli okoline (Render) – nikad iz koda. Bez varijable član se ne može prijaviti.
  staff: [
    { name: 'Marina Markova', pin: process.env.STAFF_PIN_MARINA || '' },
    { name: 'Matija Kuzmić', pin: process.env.STAFF_PIN_MATIJA || '' },
  ],
  wifiSsid: process.env.WIFI_SSID || 'ASUS - NOMAd',
  wifiPassword: process.env.WIFI_PASSWORD || '',
  pointsPerReceipt: int(process.env.POINTS_PER_RECEIPT, 10),
  rewardPoints: int(process.env.REWARD_POINTS, 50),
  rewardName: process.env.REWARD_NAME || 'Velika kava s mlijekom + kroasan',
  rewardValidDays: int(process.env.REWARD_VALID_DAYS, 30),
  maxReceiptsPerDay: int(process.env.MAX_RECEIPTS_PER_DAY, 1),
  // Račun se priznaje samo ako je izdan unutar ovog broja minuta (30 = pola sata).
  receiptMaxAgeMinutes: int(process.env.RECEIPT_MAX_AGE_MINUTES, 30),
  minReceiptCents: int(process.env.MIN_RECEIPT_CENTS, 0),
  address: process.env.ADDRESS || 'Kulturni centar Ivan Rabuzin, Novi Marof',
  // OIB izdavatelja: bodove donose samo računi na kojima je otisnut ovaj OIB (Ugostiteljski obrt Artist)
  oib: (process.env.NOMAD_OIB || '53253782263').replace(/\D/g, ''),
};
if ((!CFG.adminPin || CFG.adminPin.length < 4) && !CFG.staff.length) {
  console.warn('UPOZORENJE: ADMIN_PIN nije postavljen (min. 4 znamenke) – ekran za osoblje je isključen.');
}

// ---------- Baza ----------
fs.mkdirSync(path.dirname(CFG.dbFile), { recursive: true });
const db = new Database(CFG.dbFile);
db.pragma('journal_mode = WAL');
// Sigurnosna kopija stare baze prije prve nadogradnje na više lokala (napravi se samo jednom).
try {
  const has = (t) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  const bak = CFG.dbFile + '.prije-vise-lokala.bak';
  if (has('users') && !has('venues') && !fs.existsSync(bak)) {
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(CFG.dbFile, bak);
    console.log('Sigurnosna kopija baze spremljena prije nadogradnje.');
  }
} catch (e) { console.warn('Sigurnosna kopija baze nije uspjela:', e.message); }
db.exec(`CREATE TABLE IF NOT EXISTS obavijesti (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tekst TEXT NOT NULL,
  vrijedi_do TEXT,
  autor TEXT,
  created_at TEXT DEFAULT (datetime('now'))
)`);
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  pin_hash TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  points INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  receipt_key TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  receipt_time TEXT,
  amount_cents INTEGER,
  points INTEGER NOT NULL,
  zg_day TEXT NOT NULL,
  raw TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  points INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS rewards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  expires_at TEXT NOT NULL,
  redeemed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_receipts_user_day ON receipts(user_id, zg_day);
CREATE TABLE IF NOT EXISTS trusted_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  expires_at TEXT NOT NULL
);
`);
// tko je potvrdio nagradu / dodao bodove
for (const sql of ['ALTER TABLE rewards ADD COLUMN redeemed_by TEXT', 'ALTER TABLE adjustments ADD COLUMN staff TEXT']) {
  try { db.exec(sql); } catch (e) { if (!/duplicate column/i.test(e.message)) throw e; }
}
// Višelokalnost: lokali, osoblje po lokalu, venue_id u svim podacima (postojeći podaci ostaju kod zadanog lokala – NOMAd)
V.init(db, CFG);
V.addVenueColumns(db, ['receipts', 'adjustments', 'rewards', 'obavijesti', 'trusted_devices']);
V.syncEnvStaff(db, [{ name: 'Dražen', pin: CFG.adminPin, owner: true }, ...CFG.staff]);

// ---------- Pomoćne ----------
function int(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; }
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
function zgDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function zgOffsetMin(date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Zagreb', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(date).map(x => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
}
function zagrebLocalToDate(y, mo, d, h, mi) {
  const guess = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return new Date(guess.getTime() - zgOffsetMin(guess) * 60000);
}
const { hashPin, checkPin } = V;
function normPhone(p) {
  let s = String(p || '').replace(/[^\d+]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('0')) s = '+385' + s.slice(1);
  return s;
}
function cardNo(id) { return String(id).padStart(6, '0'); }
// Kartica gosta u QR kodu: "KRT:000123" (osoblje je skenira); prihvaća se i goli broj kartice.
function parseCardNo(s) {
  const m = String(s || '').trim().toUpperCase().match(/^(?:KRT:)?(\d{1,6})$/);
  return m ? parseInt(m[1], 10) : null;
}
function rewardCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = n => Array.from(crypto.randomBytes(n), b => A[b % A.length]).join('');
  return `NMD-${pick(4)}-${pick(4)}`;
}

// Koliko dugo nakon izdavanja račun još vrijedi, slovima (npr. 30 -> "30 minuta", 60 -> "1 sat").
function maxAgeLabel(min = CFG.receiptMaxAgeMinutes) {
  if (min % 60 === 0) {
    const h = min / 60;
    return `${h} ${h === 1 ? 'sat' : (h >= 2 && h <= 4 ? 'sata' : 'sati')}`;
  }
  return `${min} ${min === 1 ? 'minutu' : (min >= 2 && min <= 4 ? 'minute' : 'minuta')}`;
}

// Vraća poruku ako račun ne prolazi provjeru vremena izdavanja, inače null.
function receiptAgeError(when, now = Date.now(), minutes = CFG.receiptMaxAgeMinutes) {
  const ageMs = now - when.getTime();
  if (ageMs < -3600e3) return 'Datum na računu nije ispravan.';
  if (ageMs > minutes * 60e3)
    return `Račun je izdan prije više od ${maxAgeLabel(minutes)}. Bodove dobivaš samo za račune skenirane odmah nakon plaćanja.`;
  return null;
}

// Fiskalni račun (HR): QR kod sadrži poveznicu za provjeru računa u Poreznoj upravi,
// npr. https://porezna.gov.hr/rn?jir=…&datv=20261008_1842&izn=400 (ili zki= umjesto jir=).
function parseReceipt(text) {
  const raw = String(text || '').trim().slice(0, 500);
  let url;
  try { url = new URL(raw); } catch { return { error: 'Ovo nije kod s fiskalnog računa. Skeniraj QR kod na dnu računa.' }; }
  if (!/porezna/i.test(url.hostname)) return { error: 'Ovo nije kod s fiskalnog računa. Skeniraj QR kod na dnu računa.' };
  const jir = (url.searchParams.get('jir') || '').trim().toLowerCase();
  const zki = (url.searchParams.get('zki') || '').trim().toLowerCase();
  const key = jir ? 'jir:' + jir : zki ? 'zki:' + zki : '';
  if (!key || (jir || zki).length < 20) return { error: 'Kod s računa nije potpun. Pokušaj ponovno.' };
  const m = (url.searchParams.get('datv') || '').match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})$/);
  if (!m) return { error: 'Na kodu nema datuma računa. Pokušaj ponovno.' };
  const when = zagrebLocalToDate(+m[1], +m[2], +m[3], +m[4], +m[5]);
  const izn = url.searchParams.get('izn');
  const amountCents = izn != null && /^\d+$/.test(izn) ? parseInt(izn, 10) : null;
  return { key, when, amountCents, raw };
}
// Iznos koji osoblje upiše ("4,50" ili "4.5") u cente; null ako je prazno, NaN ako je neispravno.
function parseEuro(s) {
  const t = String(s == null ? '' : s).trim().replace(',', '.');
  if (!t) return null;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) return NaN;
  return Math.round(parseFloat(t) * 100);
}

// Jednostavno ograničavanje broja zahtjeva
const hits = new Map();
function limit(name, max, windowMs) {
  return (req, res, next) => {
    const k = name + ':' + req.ip, now = Date.now();
    const arr = (hits.get(k) || []).filter(t => now - t < windowMs);
    arr.push(now); hits.set(k, arr);
    if (arr.length > max) return res.status(429).json({ error: 'Previše pokušaja. Pričekaj malo pa pokušaj ponovno.' });
    next();
  };
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some(t => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

// ---------- Lokali ----------
const getVenue = id => db.prepare('SELECT * FROM venues WHERE id=?').get(id);
const getVenueBySlug = slug => db.prepare('SELECT * FROM venues WHERE slug=?').get(slug);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
// Lokal dolazi iz zaglavlja X-Venue (ili ?v=); bez njega je to zadani lokal (NOMAd).
function venueFromReq(req) {
  const s = String(req.get('X-Venue') || req.query.v || '').toLowerCase().trim();
  if (!s) return getVenueBySlug(CFG.defaultSlug);
  return SLUG_RE.test(s) ? getVenueBySlug(s) : null;
}
function withVenue(req, res, next) {
  const v = venueFromReq(req);
  if (!v) return res.status(404).json({ error: 'Taj lokal ne postoji.' });
  req.venue = v; next();
}
const closedMsg = v => V.venueState(v) === 'suspended'
  ? 'Kartica ovog lokala je trenutno isključena.'
  : 'Probno razdoblje kartice je isteklo. Javi se vlasniku lokala.';

// ---------- Aplikacija ----------
const app = express();
app.set('trust proxy', 1);
// ---------- Sigurnosna zaglavlja (bez dodatnih paketa) ----------
app.disable('x-powered-by');
const cspZa = (skripte) => [
  "default-src 'self'",
  "script-src 'self' " + skripte,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
const CSP = cspZa("'sha256-/5jV9gIr/H6rzLPhXY/acC9mjeEvDnSCKJGFeCJ6RhY='"); // jedina inline skripta (meni.html)
const CSP_INVENTURA = cspZa("'unsafe-inline'"); // inventura koristi onclick u generiranom HTML-u
app.use((req, res, next) => {
  res.set({
    'Strict-Transport-Security': 'max-age=15552000',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(), payment=(), usb=()',
    'Content-Security-Policy': req.path.startsWith('/inventura') ? CSP_INVENTURA : CSP,
  });
  next();
});
const smallJson = express.json({ limit: '10kb' });
app.use((req, res, next) => (req.path === '/api/scan' || req.path === '/api/admin/venue/logo' || req.path.startsWith('/inventura') || req.path.startsWith('/agent') ? next() : smallJson(req, res, next)));
// ---------- Inventura (zasebna baza data/inventura.db) ----------
const inventura = require('./inventura/routes').createInventura({
  dbFile: process.env.INVENTURA_DB_FILE || path.join(path.dirname(CFG.dbFile), 'inventura.db'),
  envPin: process.env.INVENTURA_PIN || '',
  adminPin: CFG.adminPin,
});
app.use('/inventura', inventura.router);
// ---------- Agent NOMAd (AI chat za web nomadinfo.space) – čita i normative iz inventure ----------
require('./agent/agent').mount(app, { inventuraDb: inventura.db, obavijesti: aktivneObavijesti, kartica: karticaTekst, traka: webTraka });
app.get(['/i', '/I'], (req, res) => res.redirect(302, '/inventura/')); // kratki link za mobitel
app.get(['/o', '/O'], (req, res) => res.redirect(302, '/osoblje#obavijesti')); // obavijesti za web

// Na stranice osoblja i admina ubacuju se skripte "lokal" (X-Venue) i "pouzdani uređaj" prije ostalih skripti
const PAGE_TAGS = '<script src="/venue.js"></script><script src="/uredjaj.js"></script>';
function sendStaffPage(kind, req, res, next, venue) {
  const file = path.join(__dirname, 'public', kind === 'osoblje' ? 'osoblje.html' : 'admin.html');
  fs.readFile(file, 'utf8', (err, html) => {
    if (err) return next();
    if (venue) { // lokal koji nije zadani: ikone i naslov lokala, bez NOMAd manifesta
      const icon = `/api/venue/icon.png?v=${venue.slug}&s=192`;
      html = html.replace(/<link rel="manifest" href="\/admin\.webmanifest">\n?/, '')
        .replace(/\/admin-192\.png/g, icon).replace(/\/logo-96\.png/g, `/api/venue/icon.png?v=${venue.slug}&s=96`).replace(/\/logo-192\.png/g, icon);
    }
    res.type('html').send(html.replace(/<script\b/i, PAGE_TAGS + '$&'));
  });
}
app.get(['/osoblje', '/osoblje.html'], (req, res, next) => sendStaffPage('osoblje', req, res, next));
app.get(['/admin', '/admin.html'], (req, res, next) => sendStaffPage('admin', req, res, next));

// Stranice lokala: /v/<oznaka>/ (gost), /v/<oznaka>/osoblje, /v/<oznaka>/admin
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const notFoundPage = res => res.status(404).type('html').send('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lokal nije pronađen</title><body style="font-family:system-ui;background:#0B0A08;color:#eee;padding:32px"><h1>Lokal nije pronađen</h1><p>Provjeri poveznicu ili QR kod.</p></body>');
function venueSlugParam(req, res) {
  const s = String(req.params.slug || '').toLowerCase();
  const v = SLUG_RE.test(s) ? getVenueBySlug(s) : null;
  if (!v) { notFoundPage(res); return null; }
  return v;
}
// Express 5 ne razlikuje "/v/x" i "/v/x/", pa se kosa crta provjerava ručno (relativne adrese i opseg PWA-a traže završnu kosu crtu)
app.get('/v/:slug', (req, res, next) => {
  const v = venueSlugParam(req, res); if (!v) return;
  const pathOnly = req.originalUrl.split('?')[0];
  if (!pathOnly.endsWith('/')) return res.redirect(302, `/v/${v.slug}/`);
  fs.readFile(path.join(__dirname, 'public', 'index.html'), 'utf8', (err, html) => {
    if (err) return next();
    html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(v.name)} – kartica vjernosti</title>`)
      .replace('href="/manifest.webmanifest"', `href="/v/${v.slug}/manifest.webmanifest"`)
      .replace('<link rel="icon" href="/logo-96.png">', `<link rel="icon" href="/api/venue/icon.png?v=${v.slug}&s=96">`)
      .replace('<link rel="apple-touch-icon" href="/logo-192.png">', `<link rel="apple-touch-icon" href="/api/venue/icon.png?v=${v.slug}&s=192">`)
      .replace('<img src="/logo-192.png" alt="Logotip lokala" id="vLogo">', `<img src="/api/venue/icon.png?v=${v.slug}&s=192" alt="Logotip lokala" id="vLogo">`)
      .replace('id="vName">NOMAd<', `id="vName">${esc(v.name)}<`)
      .replace('id="vSub">Caffe Bar<', `id="vSub">${esc(v.tagline || '')}<`);
    res.type('html').send(html);
  });
});
app.get('/v/:slug/osoblje', (req, res, next) => { const v = venueSlugParam(req, res); if (v) sendStaffPage('osoblje', req, res, next, v); });
app.get('/v/:slug/admin', (req, res, next) => { const v = venueSlugParam(req, res); if (v) sendStaffPage('admin', req, res, next, v); });
app.get('/v/:slug/a', (req, res) => res.redirect(302, `/v/${encodeURIComponent(String(req.params.slug).toLowerCase())}/admin`));
app.get('/v/:slug/manifest.webmanifest', (req, res) => {
  const v = venueSlugParam(req, res); if (!v) return;
  const base = `/v/${v.slug}/`;
  res.type('application/manifest+json').json({
    name: `${v.name} – kartica vjernosti`, short_name: v.name.slice(0, 12), description: `Skupljaj bodove i osvoji nagradu u lokalu ${v.name}.`,
    lang: 'hr', start_url: base, scope: base, display: 'standalone', background_color: '#0B0A08', theme_color: '#0B0A08',
    icons: [192, 512].map(s => ({ src: `/api/venue/icon.png?v=${v.slug}&s=${s}`, sizes: `${s}x${s}`, type: 'image/png' })),
  });
});

// Tekst o kartici uvijek prati nagrade koje trenutno vrijede (web chat i TV meni)
const popisNagrada = tiers => tiers.map(t => `${t.points} bodova – ${t.name}`).join(', ');
function karticaTekst() {
  const v = getVenue(V.DEFAULT_VENUE_ID), next = V.nextTiers(v);
  const datum = d => d.split('-').reverse().map(Number).join('.') + '.';
  return `Svaki skenirani NOMAd račun donosi +${v.points_per_receipt} bodova. Nagrade: ${popisNagrada(V.activeTiers(v))}.`
    + (next ? ` Od ${datum(next.from)} vrijede nove nagrade: ${popisNagrada(next.tiers)}. Skupljeni bodovi se prenose.` : '')
    + (v.reward_reset && V.storedTiers(v).length ? ` ${next ? 'Od tada se nakon preuzimanja nagrade' : 'Nakon preuzimanja nagrade'} stanje bodova ${next ? '' : 'se '}vraća na 0.` : '')
    + ' Kartica se radi besplatno na https://nomad-kartica.onrender.com';
}
// Tekst trake na nomadinfo.space; null dok nove nagrade još ne vrijede (tada ostaje postojeća traka)
function webTraka() {
  const v = getVenue(V.DEFAULT_VENUE_ID), tiers = V.activeTiers(v);
  if (tiers.length < 2) return null;
  const mala = s => s.charAt(0).toLowerCase() + s.slice(1);
  return { naslov: `NOVE NAGRADE${v.reward_tiers_from ? ' od ' + v.reward_tiers_from.split('-').reverse().map(Number).join('.') + '.' : ''}: Kartica vjernosti`,
    opis: `· svaki NOMAd račun = ${v.points_per_receipt} bodova · ` + tiers.map(t => `${t.points} = ${mala(t.name)}`).join(' · ') };
}
app.get(['/meni', '/meni.html'], (req, res, next2) => {
  // najavljene nagrade imaju prednost; bez više nagrada se slajd ne prikazuje
  const v = getVenue(V.DEFAULT_VENUE_ID), next = V.nextTiers(v), tiers = next ? next.tiers : V.activeTiers(v);
  const jedna = tiers.length < 2;
  fs.readFile(path.join(__dirname, 'public', 'meni.html'), 'utf8', (err, html) => {
    if (err) return next2();
    html = html.replace(/(<section id="nagrade"[^>]*?) data-od="[^"]*" data-lista='[^']*'/, (m, p) => `${p} data-od="${esc(jedna ? '' : v.reward_tiers_from || '')}" data-lista='${esc(JSON.stringify(jedna ? [] : tiers))}'`);
    if (V.activeTiers(v).length < 2) html = html.replace(', a od <b>50 bodova</b> biraš nagradu na račun kuće.', () => `, a za <b>${v.reward_points} bodova</b> nagrada je ${esc(v.reward_name)}.`);
    // Nove nagrade vrijede: uz ponudu dana stoji cijeli popis (bodovi + nagrada)
    else html = html.replace(/<div id="kartica">/, '<div id="kartica" class="popis">')
      .replace(/, a od <b>50 bodova<\/b> biraš[^<]*<\/div>/, () => '.</div><ul class="nagrade">' + V.activeTiers(v).map(t => `<li><b>${t.points} bodova</b><span>${esc(t.name)}</span></li>`).join('') + '</ul>');
    res.set('Cache-Control', 'no-cache').type('html').send(html);
  });
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
app.use('/vendor/html5-qrcode.min.js', (req, res) =>
  res.sendFile(path.join(__dirname, 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js')));
app.use('/vendor/jsQR.js', (req, res) =>
  res.sendFile(path.join(__dirname, 'node_modules', 'jsqr', 'dist', 'jsQR.js')));

// ---------- Logo i ikona lokala ----------
app.get('/api/venue/logo', withVenue, (req, res) => {
  const v = req.venue;
  if (!v.logo || !v.logo_mime) return res.status(404).end();
  res.set({ 'Content-Type': v.logo_mime, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }).send(v.logo);
});
const iconCache = new Map();
let Jimp = null, fontPromise = null;
async function venueIcon(v, size) {
  const key = `${v.slug}:${size}:${v.logo ? v.logo.length : 0}:${v.accent || ''}:${v.name}`;
  if (iconCache.has(key)) return iconCache.get(key);
  Jimp = Jimp || require('jimp');
  const bg = Jimp.cssColorToHex ? Jimp.cssColorToHex('#14120E') : 0x14120Eff;
  let img;
  if (v.logo) {
    const src = await Jimp.read(v.logo);
    img = new Jimp(size, size, bg);
    const k = Math.min((size * 0.84) / src.bitmap.width, (size * 0.84) / src.bitmap.height);
    src.resize(Math.max(1, Math.round(src.bitmap.width * k)), Math.max(1, Math.round(src.bitmap.height * k)));
    img.composite(src, Math.round((size - src.bitmap.width) / 2), Math.round((size - src.bitmap.height) / 2));
  } else {
    const accent = /^#[0-9a-fA-F]{6}$/.test(v.accent || '') ? v.accent : '#D4AF5A';
    img = new Jimp(size, size, Jimp.cssColorToHex(accent));
    fontPromise = fontPromise || Jimp.loadFont(Jimp.FONT_SANS_128_BLACK);
    const font = await fontPromise;
    const letter = (v.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[A-Za-z0-9]/) || ['K'])[0].toUpperCase();
    const txt = new Jimp(160, 160, 0x00000000);
    txt.print(font, 0, 0, { text: letter, alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER, alignmentY: Jimp.VERTICAL_ALIGN_MIDDLE }, 160, 160);
    txt.resize(Math.round(size * 0.62), Math.round(size * 0.62));
    img.composite(txt, Math.round(size * 0.19), Math.round(size * 0.19));
  }
  const buf = await img.getBufferAsync(Jimp.MIME_PNG);
  if (iconCache.size > 200) iconCache.clear();
  iconCache.set(key, buf);
  return buf;
}
app.get('/api/venue/icon.png', withVenue, async (req, res) => {
  const v = req.venue;
  const size = [96, 192, 512].includes(parseInt(req.query.s, 10)) ? parseInt(req.query.s, 10) : 192;
  // zadani lokal bez vlastitog logotipa zadržava svoju staru ikonu
  if (v.slug === CFG.defaultSlug && !v.logo) return res.sendFile(path.join(__dirname, 'public', size === 96 ? 'logo-96.png' : size === 512 ? 'logo-512.png' : 'logo-192.png'));
  try { res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' }).send(await venueIcon(v, size)); }
  catch (e) { console.error('ikona', e.message); res.status(500).end(); }
});
// QR kod s poveznicom na karticu lokala (za ispis na stol / vrata)
app.get('/api/venue/qr.svg', withVenue, async (req, res) => {
  const v = req.venue;
  const url = `${req.protocol}://${req.get('host')}/v/${v.slug}/`;
  res.type('image/svg+xml').send(await QRCode.toString(url, { type: 'svg', margin: 2, color: { dark: '#000000', light: '#ffffff' } }));
});

// ---------- Gost ----------
function auth(req, res, next) {
  const t = req.get('X-Token');
  const u = t && db.prepare('SELECT * FROM users WHERE token = ?').get(t);
  if (!u) return res.status(401).json({ error: 'Prijavi se ponovno.' });
  const v = getVenue(u.venue_id);
  const hv = String(req.get('X-Venue') || '').toLowerCase();
  if (!v || (hv && hv !== v.slug)) return res.status(401).json({ error: 'Prijavi se ponovno.' });
  req.user = u; req.venue = v; next();
}
function meView(u) {
  const recent = db.prepare(`SELECT CASE WHEN raw LIKE 'staff:%' THEN 'posjet' ELSE 'račun' END AS kind, points, created_at AS at, amount_cents FROM receipts WHERE user_id=?
    UNION ALL SELECT 'osoblje' AS kind, points, created_at AS at, NULL FROM adjustments WHERE user_id=?
    ORDER BY at DESC LIMIT 5`).all(u.id, u.id);
  const rewards = db.prepare(`SELECT code, name, expires_at FROM rewards WHERE user_id=? AND status='active' AND expires_at > datetime('now') ORDER BY id`).all(u.id);
  return { name: u.name, cardNo: cardNo(u.id), points: u.points, recent, rewards };
}

app.get('/api/config', withVenue, (req, res) => res.json(V.publicView(req.venue, CFG.defaultSlug)));
// QR kartice gosta (osoblje ga skenira pri plaćanju): sadrži samo broj kartice
app.get('/api/card/:no/qr.svg', async (req, res) => {
  const n = String(req.params.no);
  if (!/^\d{1,6}$/.test(n)) return res.status(400).end();
  res.type('image/svg+xml').send(await QRCode.toString('KRT:' + n.padStart(6, '0'), { type: 'svg', margin: 1, color: { dark: '#000000', light: '#ffffff' } }));
});

app.post('/api/register', limit('reg', 5, 3600e3), withVenue, (req, res) => {
  const v = req.venue;
  if (!V.isOpen(v)) return res.status(403).json({ error: closedMsg(v) });
  const name = String(req.body.name || '').trim().slice(0, 40);
  const phone = normPhone(req.body.phone);
  const pin = String(req.body.pin || '');
  if (name.length < 2) return res.status(400).json({ error: 'Upiši ime.' });
  if (!/^\+\d{8,15}$/.test(phone)) return res.status(400).json({ error: 'Upiši ispravan broj mobitela.' });
  if (!/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'PIN mora imati 4 znamenke.' });
  if (req.body.consent !== true) return res.status(400).json({ error: 'Za karticu je potrebna privola.' });
  if (db.prepare('SELECT 1 FROM users WHERE venue_id=? AND phone=?').get(v.id, phone))
    return res.status(409).json({ error: 'Taj broj već ima karticu. Prijavi se s PIN-om.' });
  const token = crypto.randomBytes(32).toString('hex');
  const info = db.prepare('INSERT INTO users (venue_id, name, phone, pin_hash, token) VALUES (?,?,?,?,?)').run(v.id, name, phone, hashPin(pin), token);
  res.json({ token, me: meView(db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid)) });
});

app.post('/api/login', limit('login', 8, 900e3), withVenue, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE venue_id=? AND phone=?').get(req.venue.id, normPhone(req.body.phone));
  if (!u || !checkPin(req.body.pin || '', u.pin_hash)) return res.status(401).json({ error: 'Broj mobitela ili PIN nisu točni.' });
  res.json({ token: u.token, me: meView(u) });
});

app.get('/api/me', auth, (req, res) => res.json(meView(req.user)));

// Gost fotografira cijeli račun. Mobitel pročita QR kod i šalje ga sa smanjenom fotografijom;
// server provjeri pravila računa, a zatim na fotografiji pročita OIB izdavatelja (računi iz drugih trgovina se odbijaju).
app.post('/api/scan', express.json({ limit: '6mb' }), auth, limit('scan', 20, 3600e3), async (req, res) => {
  const v = req.venue;
  if (!V.isOpen(v)) return res.status(403).json({ error: closedMsg(v) });
  if (v.proof_mode === 'staff') return res.status(400).json({ error: 'U ovom lokalu posjete potvrđuje osoblje. Pokaži QR kod kartice konobaru.' });
  const m = String(req.body.image || '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m || !req.body.qr) return res.status(400).json({ error: 'Fotografiraj račun i pokušaj ponovno.' });
  const r = parseReceipt(req.body.qr);
  if (r.error) return res.status(400).json({ error: r.error });
  const now = Date.now();
  // Najprije vrijeme izdavanja (jeftina provjera), pa OIB na fotografiji.
  // Račun vrijedi samo kratko nakon izdavanja – sprječava skupljanje starih/tuđih računa.
  const ageErr = receiptAgeError(r.when, now, v.receipt_max_age_minutes);
  if (ageErr) return res.status(400).json({ error: ageErr });
  if (v.check_oib) {
    const oib = await checkOibPhoto(Buffer.from(m[2], 'base64'), v.oib);
    if (oib.error) return res.status(400).json({ error: oib.error, code: oib.code });
  }
  if (v.min_receipt_cents && r.amountCents != null && r.amountCents < v.min_receipt_cents)
    return res.status(400).json({ error: `Za bodove račun mora biti barem ${(v.min_receipt_cents / 100).toFixed(2).replace('.', ',')} €.` });
  if (db.prepare('SELECT 1 FROM receipts WHERE receipt_key=?').get(r.key))
    return res.status(409).json({ error: 'Ovaj račun je već iskorišten.' });
  const day = zgDay();
  const today = db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE user_id=? AND zg_day=?').get(req.user.id, day).n;
  if (today >= v.max_receipts_per_day)
    return res.status(429).json({ error: v.max_receipts_per_day === 1 ? 'Danas si već skenirao račun. Vidimo se sutra!' : 'Dosegnut je dnevni broj računa.' });
  const pts = V.pointsFor(v, r.amountCents);
  const tx = db.transaction(() => {
    db.prepare('INSERT INTO receipts (receipt_key, user_id, receipt_time, amount_cents, points, zg_day, raw, venue_id) VALUES (?,?,?,?,?,?,?,?)')
      .run(r.key, req.user.id, r.when.toISOString(), r.amountCents, pts, day, r.raw, v.id);
    db.prepare('UPDATE users SET points = points + ? WHERE id=?').run(pts, req.user.id);
  });
  try { tx(); } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Ovaj račun je već iskorišten.' });
    throw e;
  }
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  res.json({ added: pts, amountCents: r.amountCents, me: meView(u) });
});

// Gost bira nagradu (points = razina). Uz reward_reset saldo se vraća na 0, inače se oduzima samo cijena nagrade.
app.post('/api/reward', auth, (req, res) => {
  const v = req.venue, tiers = V.activeTiers(v);
  const wanted = req.body && req.body.points, shown = req.body && req.body.name;
  const tier = wanted == null ? (tiers.length === 1 ? tiers[0] : null) : tiers.find(t => t.points === Number(wanted));
  if (wanted == null && !tier) return res.status(400).json({ error: 'Odaberi nagradu. Ako je ne vidiš, osvježi stranicu.' });
  // Pravila su se promijenila dok je gost imao otvorenu stranicu: ne oduzimaj bodove za nešto što gost nije odabrao.
  if (!tier || (shown != null && shown !== tier.name)) return res.status(409).json({ error: 'Nagrade su se promijenile. Pogledaj novi popis i odaberi ponovno.' });
  const code = db.transaction(() => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (u.points < tier.points) return null;
    db.prepare('UPDATE users SET points = points - ? WHERE id=?').run(V.resetsPoints(v) ? u.points : tier.points, u.id);
    const c = rewardCode();
    db.prepare(`INSERT INTO rewards (code, user_id, name, expires_at, venue_id) VALUES (?,?,?, datetime('now', ?), ?)`)
      .run(c, u.id, tier.name, `+${v.reward_valid_days} days`, v.id);
    return c;
  })();
  if (!code) return res.status(400).json({ error: `Za nagradu „${tier.name}” treba ${tier.points} bodova.` });
  res.json({ code, me: meView(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)) });
});

app.get('/api/reward/:code/qr.svg', async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  if (!/^NMD-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return res.status(400).end();
  res.type('image/svg+xml').send(await QRCode.toString(code, { type: 'svg', margin: 1, color: { dark: '#000000', light: '#ffffff' } }));
});

// ---------- Osoblje ----------
const adminSessions = new Map();
function adminAuth(req, res, next) {
  const t = req.get('X-Admin'), sess = t && adminSessions.get(t);
  if (!sess || sess.exp < Date.now()) return res.status(401).json({ error: 'Prijavi se PIN-om osoblja.' });
  const v = getVenue(sess.venueId);
  const hv = String(req.get('X-Venue') || '').toLowerCase();
  if (!v || (hv && hv !== v.slug)) return res.status(401).json({ error: 'Prijavi se PIN-om osoblja.' });
  req.staff = sess; req.venue = v;
  next();
}
const ownerOnly = (req, res, next) => (req.staff.owner ? next() : res.status(403).json({ error: 'To može samo vlasnik.' }));
function normName(n) { return String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim(); }
// gostinska kartica člana osoblja (traži se po imenu, pa radi i ako se registrira kasnije)
function staffGuestIds(name, venueId) {
  const n = normName(name);
  return db.prepare('SELECT id, name FROM users WHERE venue_id=?').all(venueId).filter(u => normName(u.name) === n).map(u => u.id);
}
function staffNamesOf(venueId) { return db.prepare('SELECT name FROM venue_staff WHERE venue_id=? AND active=1').all(venueId).map(r => r.name); }
function ownerNamesOf(venueId) { return db.prepare(`SELECT name FROM venue_staff WHERE venue_id=? AND active=1 AND role='owner'`).all(venueId).map(r => r.name); }
function startAdminSession(name, owner, venueId) {
  const t = crypto.randomBytes(24).toString('hex');
  adminSessions.set(t, { exp: Date.now() + 14 * 3600e3, name, owner: !!owner, venueId });
  return t;
}
setInterval(() => { const now = Date.now(); for (const [k, s] of adminSessions) if (s.exp < now) adminSessions.delete(k); }, 600e3).unref();
function venueBrief(v) {
  return Object.assign(V.publicView(v, CFG.defaultSlug), { isDefault: v.id === V.DEFAULT_VENUE_ID, trialDaysLeft: V.trialDaysLeft(v), wifiPassword: undefined });
}

app.post('/api/admin/login', limit('admin', 5, 900e3), withVenue, (req, res) => {
  const pin = String(req.body.pin || '');
  const members = db.prepare('SELECT * FROM venue_staff WHERE venue_id=? AND active=1').all(req.venue.id);
  if (!members.length) return res.status(503).json({ error: 'PIN osoblja nije postavljen.' });
  let m = null;
  if (pin.length >= 4) for (const x of members) if (checkPin(pin, x.pin_hash) && !m) m = x;
  if (!m) return res.status(401).json({ error: 'Pogrešan PIN.' });
  res.json({ token: startAdminSession(m.name, m.role === 'owner', req.venue.id), name: m.name, owner: m.role === 'owner' });
});
app.get('/api/admin/me', adminAuth, (req, res) => res.json({ name: req.staff.name, owner: !!req.staff.owner, venue: venueBrief(req.venue) }));

// ---------- Pouzdani uređaj (samo vlasnik) ----------
// Nakon prijave vlasničkim PIN-om uređaj se može zapamtiti: server izda nasumični token u HttpOnly kolačiću
// (u bazi ostaje samo SHA-256 tokena), pa se vlasnik na tom uređaju ubuduće prijavljuje bez PIN-a.
// Broj telefona se NE koristi kao ključ. Uređaj vrijedi samo za lokal u kojem je zapamćen. Uređaj se može zaboraviti (ovdje) ili opozvati svi odjednom.
const DEVICE_COOKIE = 'nmd_dev', DEVICE_DAYS = 180;
const sha256 = t => crypto.createHash('sha256').update(String(t)).digest('hex');
function cookieOf(req, name) {
  for (const part of String(req.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) { try { return decodeURIComponent(part.slice(i + 1).trim()); } catch { return ''; } }
  }
  return '';
}
function deviceCookie(req, value, days) {
  return `${DEVICE_COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${Math.round(days * 86400)}${req.secure ? '; Secure' : ''}`;
}
app.post('/api/admin/trust', adminAuth, (req, res) => {
  if (!req.staff.owner) return res.status(403).json({ error: 'Uređaj može zapamtiti samo vlasnik.' });
  db.prepare(`DELETE FROM trusted_devices WHERE expires_at <= datetime('now')`).run();
  const token = crypto.randomBytes(32).toString('base64url');
  const label = String(req.get('user-agent') || '').slice(0, 120);
  db.prepare(`INSERT INTO trusted_devices (token_hash, label, last_used_at, expires_at, venue_id) VALUES (?,?,datetime('now'), datetime('now', ?), ?)`)
    .run(sha256(token), label, `+${DEVICE_DAYS} days`, req.venue.id);
  res.set('Set-Cookie', deviceCookie(req, token, DEVICE_DAYS)).json({ ok: true });
});
app.post('/api/admin/device-login', limit('devlogin', 30, 900e3), withVenue, (req, res) => {
  const tok = cookieOf(req, DEVICE_COOKIE);
  const row = tok && db.prepare(`SELECT id, venue_id FROM trusted_devices WHERE token_hash=? AND expires_at > datetime('now')`).get(sha256(tok));
  if (!row || row.venue_id !== req.venue.id) return res.set('Set-Cookie', deviceCookie(req, '', 0)).status(401).json({ error: 'Uređaj nije zapamćen.' });
  const owner = db.prepare(`SELECT name FROM venue_staff WHERE venue_id=? AND role='owner' AND active=1 ORDER BY id LIMIT 1`).get(req.venue.id);
  if (!owner) return res.status(401).json({ error: 'Uređaj nije zapamćen.' });
  db.prepare(`UPDATE trusted_devices SET last_used_at=datetime('now'), expires_at=datetime('now', ?) WHERE id=?`).run(`+${DEVICE_DAYS} days`, row.id);
  res.set('Set-Cookie', deviceCookie(req, tok, DEVICE_DAYS)).json({ token: startAdminSession(owner.name, true, req.venue.id), name: owner.name, owner: true });
});
// zaboravi samo ovaj uređaj (može i osoblje – briše samo vlastiti zapis uređaja)
app.post('/api/admin/trust/forget', (req, res) => {
  const tok = cookieOf(req, DEVICE_COOKIE);
  if (tok) db.prepare('DELETE FROM trusted_devices WHERE token_hash=?').run(sha256(tok));
  res.set('Set-Cookie', deviceCookie(req, '', 0)).json({ ok: true });
});
app.get('/api/admin/trust', adminAuth, ownerOnly, (req, res) => {
  res.json({ devices: db.prepare(`SELECT id, label, created_at, last_used_at FROM trusted_devices WHERE venue_id=? AND expires_at > datetime('now') ORDER BY id DESC`).all(req.venue.id) });
});
app.post('/api/admin/trust/revoke-all', adminAuth, ownerOnly, (req, res) => {
  const n = db.prepare('DELETE FROM trusted_devices WHERE venue_id=?').run(req.venue.id).changes;
  res.set('Set-Cookie', deviceCookie(req, '', 0)).json({ ok: true, removed: n });
});

// ---------- Obavijesti za web (Agent NOMAd ih čita – samo zadani lokal) ----------
function zgDanas() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(new Date()); }
function aktivneObavijesti() {
  return db.prepare('SELECT id, tekst, vrijedi_do, created_at FROM obavijesti WHERE venue_id=? AND (vrijedi_do IS NULL OR vrijedi_do >= ?) ORDER BY id DESC LIMIT 30').all(V.DEFAULT_VENUE_ID, zgDanas());
}
app.get('/api/admin/obavijesti', adminAuth, ownerOnly, (req, res) => {
  res.json({ danas: zgDanas(), list: db.prepare('SELECT id, tekst, vrijedi_do, created_at FROM obavijesti WHERE venue_id=? ORDER BY id DESC LIMIT 60').all(req.venue.id) });
});
app.post('/api/admin/obavijesti', adminAuth, ownerOnly, (req, res) => {
  const tekst = String(req.body.tekst || '').trim().slice(0, 1000);
  const doDat = String(req.body.vrijediDo || '').trim();
  if (tekst.length < 3) return res.status(400).json({ error: 'Upiši tekst obavijesti.' });
  if (!doDat) return res.status(400).json({ error: 'Odaberi datum „Vrijedi do”.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(doDat)) return res.status(400).json({ error: 'Datum nije ispravan.' });
  if (doDat < zgDanas()) return res.status(400).json({ error: 'Datum „Vrijedi do” je već prošao.' });
  db.prepare('INSERT INTO obavijesti (tekst, vrijedi_do, autor, venue_id) VALUES (?,?,?,?)').run(tekst, doDat, req.staff.name, req.venue.id);
  res.json({ ok: true });
});
app.post('/api/admin/obavijesti/:id/obrisi', adminAuth, ownerOnly, (req, res) => {
  db.prepare('DELETE FROM obavijesti WHERE id=? AND venue_id=?').run(parseInt(req.params.id, 10) || 0, req.venue.id);
  res.json({ ok: true });
});

// ---------- Rad osoblja: nagrade, bodovi, posjeti ----------
app.post('/api/admin/redeem', adminAuth, (req, res) => {
  const code = String(req.body.code || '').trim().toUpperCase();
  const r = db.prepare('SELECT r.*, u.name AS guest FROM rewards r JOIN users u ON u.id=r.user_id WHERE r.code=? AND r.venue_id=?').get(code, req.venue.id);
  if (!r) return res.status(404).json({ error: 'Kod ne postoji.' });
  if (r.status === 'redeemed') return res.status(409).json({ error: `Kod je već iskorišten (${new Date(r.redeemed_at.replace(' ', 'T') + 'Z').toLocaleString('hr-HR', { timeZone: 'Europe/Zagreb' })}).` });
  if (db.prepare(`SELECT expires_at <= datetime('now') AS x FROM rewards WHERE id=?`).get(r.id).x)
    return res.status(410).json({ error: 'Kodu je istekao rok.' });
  if (!req.staff.owner && staffGuestIds(req.staff.name, req.venue.id).includes(r.user_id))
    return res.status(403).json({ error: 'Vlastitu nagradu ne možeš sam potvrditi – neka to napravi drugi član osoblja.' });
  db.prepare(`UPDATE rewards SET status='redeemed', redeemed_at=datetime('now'), redeemed_by=? WHERE id=?`).run(req.staff.name, r.id);
  res.json({ ok: true, guest: r.guest, item: r.name, cardNo: cardNo(r.user_id) });
});
function findGuest(venueId, q) {
  const n = parseCardNo(q);
  const byCard = n != null ? db.prepare('SELECT * FROM users WHERE id=? AND venue_id=?').get(n, venueId) : null;
  return byCard || db.prepare('SELECT * FROM users WHERE venue_id=? AND phone=?').get(venueId, normPhone(q));
}
app.get('/api/admin/lookup', adminAuth, (req, res) => {
  const u = findGuest(req.venue.id, String(req.query.q || '').trim());
  if (!u) return res.status(404).json({ error: 'Gost nije pronađen.' });
  res.json({ cardNo: cardNo(u.id), name: u.name, phone: u.phone, points: u.points });
});
app.post('/api/admin/points', adminAuth, (req, res) => {
  const id = parseCardNo(req.body.cardNo), pts = parseInt(req.body.points, 10);
  const note = String(req.body.note || '').slice(0, 100);
  const u = id == null ? null : db.prepare('SELECT * FROM users WHERE id=? AND venue_id=?').get(id, req.venue.id);
  if (!u) return res.status(404).json({ error: 'Gost nije pronađen.' });
  if (!Number.isFinite(pts) || pts === 0 || Math.abs(pts) > 100) return res.status(400).json({ error: 'Bodovi: od -100 do 100.' });
  if (u.points + pts < 0) return res.status(400).json({ error: 'Gost nema toliko bodova.' });
  if (!req.staff.owner && staffGuestIds(req.staff.name, req.venue.id).includes(id))
    return res.status(403).json({ error: 'Sebi ne možeš mijenjati bodove.' });
  db.transaction(() => {
    db.prepare('INSERT INTO adjustments (user_id, points, note, staff, venue_id) VALUES (?,?,?,?,?)').run(id, pts, note, req.staff.name, req.venue.id);
    db.prepare('UPDATE users SET points = points + ? WHERE id=?').run(pts, id);
  })();
  res.json({ ok: true, points: u.points + pts, name: u.name });
});
// Osoblje potvrđuje posjet: skenira QR kartice gosta (KRT:…) i po želji upiše iznos računa. Za lokale bez fiskalnog QR koda ili kao dopuna.
app.post('/api/admin/visit', adminAuth, (req, res) => {
  const v = req.venue;
  if (!V.isOpen(v)) return res.status(403).json({ error: closedMsg(v) });
  if (v.proof_mode === 'receipt') return res.status(400).json({ error: 'U ovom lokalu bodove donose samo skenirani računi. Način potvrde mijenja vlasnik u postavkama.' });
  const id = parseCardNo(req.body.cardNo);
  const u = id == null ? null : db.prepare('SELECT * FROM users WHERE id=? AND venue_id=?').get(id, v.id);
  if (!u) return res.status(404).json({ error: 'Gost nije pronađen.' });
  const cents = parseEuro(req.body.amountEur);
  if (Number.isNaN(cents)) return res.status(400).json({ error: 'Iznos nije ispravan (npr. 4,50).' });
  if (v.min_receipt_cents && (cents == null || cents < v.min_receipt_cents))
    return res.status(400).json({ error: `Za bodove račun mora biti barem ${(v.min_receipt_cents / 100).toFixed(2).replace('.', ',')} €. Upiši iznos.` });
  if (v.points_mode === 'euro' && cents == null) return res.status(400).json({ error: 'U ovom lokalu bodovi ovise o iznosu. Upiši iznos računa.' });
  if (!req.staff.owner && staffGuestIds(req.staff.name, v.id).includes(u.id)) return res.status(403).json({ error: 'Sebi ne možeš potvrditi posjet.' });
  const day = zgDay();
  if (db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE user_id=? AND zg_day=?').get(u.id, day).n >= v.max_receipts_per_day)
    return res.status(429).json({ error: v.max_receipts_per_day === 1 ? 'Ovaj gost je danas već dobio bodove.' : 'Dosegnut je dnevni broj posjeta za ovog gosta.' });
  const pts = V.pointsFor(v, cents);
  db.transaction(() => {
    db.prepare('INSERT INTO receipts (receipt_key, user_id, receipt_time, amount_cents, points, zg_day, raw, venue_id) VALUES (?,?,?,?,?,?,?,?)')
      .run('staff:' + crypto.randomUUID(), u.id, new Date().toISOString(), cents, pts, day, 'staff:' + req.staff.name, v.id);
    db.prepare('UPDATE users SET points = points + ? WHERE id=?').run(pts, u.id);
  })();
  res.json({ ok: true, name: u.name, added: pts, points: u.points + pts, cardNo: cardNo(u.id) });
});
app.get('/api/admin/stats', adminAuth, (req, res) => {
  const day = zgDay(), id = req.venue.id;
  res.json({
    guests: db.prepare('SELECT COUNT(*) n FROM users WHERE venue_id=?').get(id).n,
    scansToday: db.prepare('SELECT COUNT(*) n FROM receipts WHERE venue_id=? AND zg_day=?').get(id, day).n,
    scansTotal: db.prepare('SELECT COUNT(*) n FROM receipts WHERE venue_id=?').get(id).n,
    rewardsRedeemed: db.prepare(`SELECT COUNT(*) n FROM rewards WHERE venue_id=? AND status='redeemed'`).get(id).n,
    rewardsActive: db.prepare(`SELECT COUNT(*) n FROM rewards WHERE venue_id=? AND status='active' AND expires_at > datetime('now')`).get(id).n,
  });
});

// ---------- Postavke lokala i osoblje (vlasnik) ----------
const COLS = { name: 'name', legalName: 'legal_name', address: 'address', tagline: 'tagline', contactEmail: 'contact_email', accent: 'accent' };
function venueSettings(req, v) {
  return Object.assign(V.publicView(v, CFG.defaultSlug), {
    isDefault: v.id === V.DEFAULT_VENUE_ID, status: v.status, trialDaysLeft: V.trialDaysLeft(v),
    link: `${req.protocol}://${req.get('host')}/v/${v.slug}/`, hasLogo: !!v.logo,
    baseRewardPoints: v.reward_points, baseRewardName: v.reward_name, storedTiers: V.storedTiers(v), tiersFrom: v.reward_tiers_from || '', storedReset: !!v.reward_reset,
  });
}
app.get('/api/admin/venue', adminAuth, ownerOnly, (req, res) => res.json(venueSettings(req, req.venue)));
app.put('/api/admin/venue', adminAuth, ownerOnly, (req, res) => {
  const r = V.validateSettings(req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  const keys = Object.keys(r.values);
  if (!keys.length) return res.status(400).json({ error: 'Nema promjena.' });
  const cur = req.venue;
  const next = Object.assign({}, cur, r.values);
  if (next.reward_points < 1) return res.status(400).json({ error: 'Bodova za nagradu mora biti barem 1.' });
  db.prepare(`UPDATE venues SET ${keys.map(k => `${k}=?`).join(', ')} WHERE id=?`).run(...keys.map(k => r.values[k]), cur.id);
  res.json(venueSettings(req, getVenue(cur.id)));
});
app.post('/api/admin/venue/logo', express.json({ limit: '400kb' }), adminAuth, ownerOnly, (req, res) => {
  const m = String((req.body || {}).image || '').match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return res.status(400).json({ error: 'Logotip mora biti PNG, JPG ili WebP.' });
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 250 * 1024) return res.status(413).json({ error: 'Logotip je prevelik (najviše 250 kB).' });
  const magic = buf.subarray(0, 12);
  const ok = (m[1] === 'image/png' && magic[0] === 0x89 && magic[1] === 0x50) || (m[1] === 'image/jpeg' && magic[0] === 0xff && magic[1] === 0xd8)
    || (m[1] === 'image/webp' && magic.toString('latin1', 0, 4) === 'RIFF' && magic.toString('latin1', 8, 12) === 'WEBP');
  if (!ok) return res.status(400).json({ error: 'Datoteka nije ispravna slika.' });
  db.prepare('UPDATE venues SET logo=?, logo_mime=? WHERE id=?').run(buf, m[1], req.venue.id);
  res.json(venueSettings(req, getVenue(req.venue.id)));
});
app.delete('/api/admin/venue/logo', adminAuth, ownerOnly, (req, res) => {
  db.prepare('UPDATE venues SET logo=NULL, logo_mime=NULL WHERE id=?').run(req.venue.id);
  res.json(venueSettings(req, getVenue(req.venue.id)));
});

const envStaffNames = new Set(['Dražen', ...CFG.staff.map(s => s.name)].map(normName));
const isEnvManaged = (v, name) => v.id === V.DEFAULT_VENUE_ID && envStaffNames.has(normName(name));
function pinTaken(venueId, pin, exceptId) {
  return db.prepare('SELECT * FROM venue_staff WHERE venue_id=? AND active=1').all(venueId).some(m => m.id !== exceptId && checkPin(pin, m.pin_hash));
}
app.get('/api/admin/staff', adminAuth, ownerOnly, (req, res) => {
  res.json({ list: db.prepare('SELECT id, name, role, active, created_at FROM venue_staff WHERE venue_id=? AND active=1 ORDER BY id').all(req.venue.id)
    .map(m => Object.assign(m, { envManaged: isEnvManaged(req.venue, m.name) })) });
});
app.post('/api/admin/staff', adminAuth, ownerOnly, limit('staffadd', 20, 3600e3), (req, res) => {
  const name = String(req.body.name || '').replace(/[\u0000-\u001f<>]/g, '').trim();
  const pin = String(req.body.pin || '');
  if (name.length < 2 || name.length > 40) return res.status(400).json({ error: 'Ime člana osoblja: 2–40 znakova.' });
  if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN mora imati 4 do 8 znamenki.' });
  const exists = db.prepare('SELECT * FROM venue_staff WHERE venue_id=? AND name=?').get(req.venue.id, name);
  if (exists && exists.active) return res.status(409).json({ error: 'Član osoblja s tim imenom već postoji.' });
  if (pinTaken(req.venue.id, pin, exists && exists.id)) return res.status(409).json({ error: 'Taj PIN već koristi netko drugi. Odaberi drugi.' });
  if (exists) db.prepare(`UPDATE venue_staff SET pin_hash=?, active=1, role='staff' WHERE id=?`).run(hashPin(pin), exists.id);
  else db.prepare(`INSERT INTO venue_staff (venue_id, name, pin_hash, role) VALUES (?,?,?,'staff')`).run(req.venue.id, name, hashPin(pin));
  res.json({ ok: true });
});
app.post('/api/admin/staff/:id/pin', adminAuth, ownerOnly, limit('staffpin', 20, 3600e3), (req, res) => {
  const m = db.prepare('SELECT * FROM venue_staff WHERE id=? AND venue_id=? AND active=1').get(parseInt(req.params.id, 10) || 0, req.venue.id);
  if (!m) return res.status(404).json({ error: 'Član osoblja ne postoji.' });
  if (isEnvManaged(req.venue, m.name)) return res.status(409).json({ error: 'PIN ovog člana postavlja se u postavkama poslužitelja.' });
  const pin = String(req.body.pin || '');
  if (!/^\d{4,8}$/.test(pin)) return res.status(400).json({ error: 'PIN mora imati 4 do 8 znamenki.' });
  if (pinTaken(req.venue.id, pin, m.id)) return res.status(409).json({ error: 'Taj PIN već koristi netko drugi. Odaberi drugi.' });
  db.prepare('UPDATE venue_staff SET pin_hash=? WHERE id=?').run(hashPin(pin), m.id);
  res.json({ ok: true });
});
app.post('/api/admin/staff/:id/remove', adminAuth, ownerOnly, (req, res) => {
  const m = db.prepare('SELECT * FROM venue_staff WHERE id=? AND venue_id=? AND active=1').get(parseInt(req.params.id, 10) || 0, req.venue.id);
  if (!m) return res.status(404).json({ error: 'Član osoblja ne postoji.' });
  if (m.role === 'owner') return res.status(409).json({ error: 'Vlasnika nije moguće ukloniti.' });
  if (isEnvManaged(req.venue, m.name)) return res.status(409).json({ error: 'Ovog člana osoblja uređuje se u postavkama poslužitelja.' });
  db.prepare('UPDATE venue_staff SET active=0 WHERE id=?').run(m.id);
  for (const [t, s] of adminSessions) if (s.venueId === req.venue.id && s.name === m.name && !s.owner) adminSessions.delete(t);
  res.json({ ok: true });
});

// ---------- Novi lokali: platforma (Dražen) i registracija s pozivnom šifrom ----------
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
function createVenue(o) {
  const oib = String(o.oib || '').replace(/\D/g, '');
  if (!validOib(oib)) throw new HttpError(400, 'OIB nije ispravan.');
  if (db.prepare('SELECT 1 FROM venues WHERE oib=?').get(oib)) throw new HttpError(409, 'Lokal s tim OIB-om već postoji.');
  const s = V.validateSettings({ name: o.name, legalName: o.legalName || '', address: o.address || '', contactEmail: o.contactEmail || '' });
  if (s.error) throw new HttpError(400, s.error);
  const ownerName = String(o.ownerName || '').replace(/[\u0000-\u001f<>]/g, '').trim();
  if (ownerName.length < 2 || ownerName.length > 40) throw new HttpError(400, 'Ime vlasnika: 2–40 znakova.');
  const ownerPin = o.ownerPin ? String(o.ownerPin) : V.randomPin(6);
  if (!/^\d{6,8}$/.test(ownerPin)) throw new HttpError(400, 'PIN vlasnika mora imati 6 do 8 znamenki.');
  const days = Math.min(365, Math.max(1, parseInt(o.trialDays, 10) || V.TRIAL_DAYS));
  const slug = V.uniqueSlug(db, o.slug || s.values.name);
  const id = db.transaction(() => {
    const info = db.prepare(`INSERT INTO venues (slug, name, legal_name, oib, address, contact_email, accent, status, trial_ends_at, wifi_ssid, wifi_password)
      VALUES (?,?,?,?,?,?, '#D4AF5A', 'trial', datetime('now', ?), '', '')`)
      .run(slug, s.values.name, s.values.legal_name || s.values.name, oib, s.values.address, s.values.contact_email || null, `+${days} days`);
    db.prepare(`INSERT INTO venue_staff (venue_id, name, pin_hash, role) VALUES (?,?,?,'owner')`).run(info.lastInsertRowid, ownerName, hashPin(ownerPin));
    return info.lastInsertRowid;
  })();
  return { venue: getVenue(id), ownerPin };
}
const sendErr = (res, e) => (e instanceof HttpError ? res.status(e.status).json({ error: e.message }) : (console.error(e), res.status(500).json({ error: 'Greška na serveru.' })));

// Samostalna registracija lokala – otvorena samo ako je na poslužitelju postavljena pozivna šifra (VENUE_INVITE_CODE)
app.get('/api/venues/registration', (req, res) => res.json({ open: !!CFG.inviteCode, trialDays: V.TRIAL_DAYS }));
app.post('/api/venues/register', limit('venreg', 5, 3600e3), (req, res) => {
  if (!CFG.inviteCode) return res.status(403).json({ error: 'Registracija lokala trenutno nije otvorena. Javi se na kontakt navedenu na stranici.' });
  const a = Buffer.from(String(req.body.inviteCode || '')), b = Buffer.from(CFG.inviteCode);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).json({ error: 'Pozivna šifra nije ispravna.' });
  if (req.body.consent !== true) return res.status(400).json({ error: 'Potrebno je prihvatiti uvjete probnog razdoblja.' });
  if (!/^\d{6,8}$/.test(String(req.body.ownerPin || ''))) return res.status(400).json({ error: 'Odaberi vlasnički PIN od 6 do 8 znamenki.' });
  try {
    const { venue } = createVenue({ name: req.body.name, legalName: req.body.legalName, oib: req.body.oib, address: req.body.address,
      contactEmail: req.body.contactEmail, ownerName: req.body.ownerName, ownerPin: req.body.ownerPin || '' });
    res.json({ ok: true, slug: venue.slug, link: `/v/${venue.slug}/`, staffLink: `/v/${venue.slug}/osoblje`, adminLink: `/v/${venue.slug}/admin`, trialDaysLeft: V.trialDaysLeft(venue) });
  } catch (e) { sendErr(res, e); }
});

// Platforma: samo vlasnik cijelog sustava (PLATFORM_PIN)
const platformSessions = new Map();
function platformAuth(req, res, next) {
  const t = req.get('X-Platform'), exp = t && platformSessions.get(t);
  if (!exp || exp < Date.now()) return res.status(401).json({ error: 'Prijavi se PIN-om platforme.' });
  next();
}
app.post('/api/platform/login', limit('platform', 5, 900e3), (req, res) => {
  if (!CFG.platformPin || CFG.platformPin.length < 8) return res.status(503).json({ error: 'PLATFORM_PIN nije postavljen na poslužitelju (najmanje 8 znakova).' });
  const a = Buffer.from(String(req.body.pin || '')), b = Buffer.from(CFG.platformPin);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Pogrešan PIN.' });
  const t = crypto.randomBytes(24).toString('hex');
  platformSessions.set(t, Date.now() + 8 * 3600e3);
  res.json({ token: t });
});
function venueRow(r) {
  return {
    id: r.id, slug: r.slug, name: r.name, oib: r.oib, contactEmail: r.contact_email || '', status: r.status, state: V.venueState(r),
    trialDaysLeft: V.trialDaysLeft(r), trialEndsAt: r.trial_ends_at, createdAt: r.created_at, isDefault: r.id === V.DEFAULT_VENUE_ID,
    guests: db.prepare('SELECT COUNT(*) n FROM users WHERE venue_id=?').get(r.id).n,
    receipts: db.prepare('SELECT COUNT(*) n FROM receipts WHERE venue_id=?').get(r.id).n,
    lastReceiptAt: db.prepare('SELECT MAX(created_at) m FROM receipts WHERE venue_id=?').get(r.id).m,
    link: `/v/${r.slug}/`,
  };
}
app.get('/api/platform/venues', platformAuth, (req, res) => res.json({ venues: db.prepare('SELECT * FROM venues ORDER BY id').all().map(venueRow) }));
app.post('/api/platform/venues', platformAuth, limit('platnew', 30, 3600e3), (req, res) => {
  try {
    const { venue, ownerPin } = createVenue(req.body || {});
    res.json({ venue: venueRow(venue), ownerPin }); // PIN vlasnika prikazuje se samo jednom, u ovom odgovoru
  } catch (e) { sendErr(res, e); }
});
app.post('/api/platform/venues/:id', platformAuth, (req, res) => {
  const v = getVenue(parseInt(req.params.id, 10) || 0);
  if (!v) return res.status(404).json({ error: 'Lokal ne postoji.' });
  const { status, extendDays } = req.body || {};
  if (status !== undefined) {
    if (!['trial', 'active', 'suspended'].includes(status)) return res.status(400).json({ error: 'Stanje nije ispravno.' });
    if (v.id === V.DEFAULT_VENUE_ID && status !== 'active') return res.status(409).json({ error: 'Zadani lokal mora ostati aktivan.' });
    db.prepare('UPDATE venues SET status=? WHERE id=?').run(status, v.id);
    if (status === 'trial' && !v.trial_ends_at) db.prepare(`UPDATE venues SET trial_ends_at=datetime('now', ?) WHERE id=?`).run(`+${V.TRIAL_DAYS} days`, v.id);
  }
  if (extendDays !== undefined) {
    const d = parseInt(extendDays, 10);
    if (!Number.isInteger(d) || d < 1 || d > 365) return res.status(400).json({ error: 'Produljenje: 1 do 365 dana.' });
    db.prepare(`UPDATE venues SET status='trial', trial_ends_at=datetime(MAX(COALESCE(trial_ends_at, datetime('now')), datetime('now')), ?) WHERE id=? AND id<>?`)
      .run(`+${d} days`, v.id, V.DEFAULT_VENUE_ID);
  }
  res.json({ venue: venueRow(getVenue(v.id)) });
});
app.post('/api/platform/venues/:id/owner-pin', platformAuth, limit('platpin', 20, 3600e3), (req, res) => {
  const v = getVenue(parseInt(req.params.id, 10) || 0);
  if (!v) return res.status(404).json({ error: 'Lokal ne postoji.' });
  if (v.id === V.DEFAULT_VENUE_ID) return res.status(409).json({ error: 'PIN zadanog lokala postavlja se u postavkama poslužitelja.' });
  const owner = db.prepare(`SELECT * FROM venue_staff WHERE venue_id=? AND role='owner' AND active=1 ORDER BY id LIMIT 1`).get(v.id);
  if (!owner) return res.status(404).json({ error: 'Lokal nema vlasnika.' });
  const pin = V.randomPin(6);
  db.prepare('UPDATE venue_staff SET pin_hash=? WHERE id=?').run(hashPin(pin), owner.id);
  for (const [t, s] of adminSessions) if (s.venueId === v.id) adminSessions.delete(t);
  db.prepare('DELETE FROM trusted_devices WHERE venue_id=?').run(v.id);
  res.json({ ownerPin: pin, ownerName: owner.name });
});

// ---------- Vlasnički admin panel (/admin, kratki link /a) ----------
require('./admin/dashboard').mount(app, { db, adminAuth, getCfg: venueId => V.rules(getVenue(venueId)), staffNamesOf, ownerNamesOf });

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Datoteka je prevelika. Pokušaj ponovno.' });
  console.error(err); res.status(500).json({ error: 'Greška na serveru.' });
});

if (require.main === module) {
  app.listen(CFG.port, () => console.log(`Kartica vjernosti radi na http://localhost:${CFG.port}`));
}
module.exports = { app, db, parseReceipt, receiptAgeError, maxAgeLabel, zagrebLocalToDate };
