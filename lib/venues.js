// Višelokalna kartica vjernosti: lokali (venues), njihove postavke, osoblje i migracija stare jednolokalne baze.
'use strict';
const crypto = require('crypto');

const DEFAULT_VENUE_ID = 1;
const RESERVED_SLUGS = new Set(['api', 'admin', 'a', 'osoblje', 'platforma', 'registracija', 'v', 'i', 'o', 'inventura', 'agent',
  'vendor', 'objave', 'public', 'static', 'assets', 'login', 'meni', 'sw', 'app', 'www', 'health']);
const PROOF_MODES = ['receipt', 'staff', 'both'];
const POINTS_MODES = ['receipt', 'euro'];
const TRIAL_DAYS = 30;
const MAX_TIERS = 8;
const NOMAD_TIERS_2027 = [
  { points: 50, name: 'Kava po izboru' },
  { points: 80, name: 'Kava i kroasan' },
  { points: 90, name: 'Piće po želji i kolač' },
  { points: 100, name: 'Umanjenje računa za 20 % (najviše 5 €)' },
];

function hashPin(pin, salt = crypto.randomBytes(16).toString('hex')) {
  return salt + ':' + crypto.scryptSync(String(pin), salt, 32).toString('hex');
}
function checkPin(pin, stored) {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(String(pin), salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '');
}

// ---------- Shema i migracija ----------
function init(db, CFG) {
  db.pragma('foreign_keys = OFF');
  db.exec(`CREATE TABLE IF NOT EXISTS venues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    legal_name TEXT,
    oib TEXT NOT NULL UNIQUE,
    address TEXT,
    tagline TEXT,
    contact_email TEXT,
    accent TEXT,
    status TEXT NOT NULL DEFAULT 'trial',
    trial_ends_at TEXT,
    proof_mode TEXT NOT NULL DEFAULT 'receipt',
    check_oib INTEGER NOT NULL DEFAULT 1,
    points_mode TEXT NOT NULL DEFAULT 'receipt',
    points_per_receipt INTEGER NOT NULL DEFAULT 10,
    points_per_euro INTEGER NOT NULL DEFAULT 5,
    reward_points INTEGER NOT NULL DEFAULT 50,
    reward_name TEXT NOT NULL DEFAULT 'Nagrada kuće',
    reward_valid_days INTEGER NOT NULL DEFAULT 30,
    max_receipts_per_day INTEGER NOT NULL DEFAULT 1,
    receipt_max_age_minutes INTEGER NOT NULL DEFAULT 30,
    min_receipt_cents INTEGER NOT NULL DEFAULT 0,
    wifi_ssid TEXT,
    wifi_password TEXT,
    logo BLOB,
    logo_mime TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS venue_staff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    venue_id INTEGER NOT NULL REFERENCES venues(id),
    name TEXT NOT NULL,
    pin_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'staff',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (venue_id, name)
  );`);

  // zadani lokal (NOMAd) – postojeći podaci pripadaju njemu; postavke se prepisuju iz okoline samo pri prvom pokretanju
  if (!db.prepare('SELECT 1 FROM venues WHERE id=?').get(DEFAULT_VENUE_ID)) {
    db.prepare(`INSERT INTO venues (id, slug, name, legal_name, oib, address, tagline, accent, status, proof_mode, check_oib, points_mode,
        points_per_receipt, reward_points, reward_name, reward_valid_days, max_receipts_per_day, receipt_max_age_minutes, min_receipt_cents,
        wifi_ssid, wifi_password)
      VALUES (?,?,?,?,?,?,?,?, 'active', 'receipt', 1, 'receipt', ?,?,?,?,?,?,?, ?,?)`)
      .run(DEFAULT_VENUE_ID, CFG.defaultSlug, 'NOMAd', 'Ugostiteljski obrt Artist', CFG.oib, CFG.address, 'Caffe Bar', '#D4AF5A',
        CFG.pointsPerReceipt, CFG.rewardPoints, CFG.rewardName, CFG.rewardValidDays, CFG.maxReceiptsPerDay, CFG.receiptMaxAgeMinutes,
        CFG.minReceiptCents, CFG.wifiSsid, CFG.wifiPassword);
  }

  // users: broj mobitela je jedinstven po lokalu, ne globalno → ponovna izgradnja tablice (postupak iz SQLite dokumentacije)
  const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (userCols.length && !userCols.includes('venue_id')) {
    db.transaction(() => {
      db.exec(`CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venue_id INTEGER NOT NULL DEFAULT ${DEFAULT_VENUE_ID} REFERENCES venues(id),
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        token TEXT NOT NULL UNIQUE,
        points INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (venue_id, phone)
      );
      INSERT INTO users_new (id, venue_id, name, phone, pin_hash, token, points, created_at)
        SELECT id, ${DEFAULT_VENUE_ID}, name, phone, pin_hash, token, points, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;`);
    })();
  } else if (!userCols.length) {
    db.exec(`CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venue_id INTEGER NOT NULL DEFAULT ${DEFAULT_VENUE_ID} REFERENCES venues(id),
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      points INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (venue_id, phone)
    )`);
  }
  db.pragma('foreign_keys = ON');

  // Više nagrada po bodovima: reward_tiers = JSON [{points, name}], reward_tiers_from = od kojeg dana vrijede (prazno = odmah).
  const vCols = db.prepare('PRAGMA table_info(venues)').all().map(c => c.name);
  if (!vCols.includes('reward_tiers')) {
    db.transaction(() => {
      db.exec('ALTER TABLE venues ADD COLUMN reward_tiers TEXT; ALTER TABLE venues ADD COLUMN reward_tiers_from TEXT;');
      // NOMAd: novi sustav nagrađivanja od 1.1.2027. (upisuje se samo jednom; poslije se mijenja u Admin → Postavke). Bodovi gostiju se ne diraju.
      db.prepare('UPDATE venues SET reward_tiers=?, reward_tiers_from=? WHERE id=?').run(JSON.stringify(NOMAD_TIERS_2027), '2027-01-01', DEFAULT_VENUE_ID);
    })();
  }
  // Popis nagrada: preuzimanje bilo koje nagrade vraća saldo na 0 (1) ili oduzima samo cijenu nagrade (0).
  if (!vCols.includes('reward_reset')) {
    db.transaction(() => {
      db.exec('ALTER TABLE venues ADD COLUMN reward_reset INTEGER NOT NULL DEFAULT 0');
      db.prepare('UPDATE venues SET reward_reset=1 WHERE id=?').run(DEFAULT_VENUE_ID);
    })();
  }
  // Dražen, 26.12.2026.: umanjenje računa je 20 % (prije 25 %). Ispravi već spremljeni popis – samo jednom, da kasnije izmjene u Postavkama ostanu.
  if (db.pragma('user_version', { simple: true }) < 1) {
    db.transaction(() => {
      db.prepare('UPDATE venues SET reward_tiers = replace(reward_tiers, ?, ?) WHERE id=?')
        .run('Umanjenje računa za 25 % (najviše 5 €)', 'Umanjenje računa za 20 % (najviše 5 €)', DEFAULT_VENUE_ID);
      db.pragma('user_version = 1');
    })();
  }
}

// ostale tablice dobivaju venue_id (poziva se nakon što tablice postoje)
function addVenueColumns(db, tables) {
  for (const t of tables) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    if (cols.length && !cols.includes('venue_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN venue_id INTEGER NOT NULL DEFAULT ${DEFAULT_VENUE_ID}`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_users_venue ON users(venue_id);
    CREATE INDEX IF NOT EXISTS idx_receipts_venue_day ON receipts(venue_id, zg_day);
    CREATE INDEX IF NOT EXISTS idx_rewards_venue ON rewards(venue_id);
    CREATE INDEX IF NOT EXISTS idx_adjustments_venue ON adjustments(venue_id);`);
}

// Osoblje zadanog lokala dolazi iz varijabli okoline (PIN-ovi nikad iz koda); ostali lokali upravljaju osobljem u panelu.
function syncEnvStaff(db, members) {
  const sel = db.prepare('SELECT * FROM venue_staff WHERE venue_id=? AND name=?');
  for (const m of members) {
    const row = sel.get(DEFAULT_VENUE_ID, m.name);
    if (!m.pin || m.pin.length < 4) { if (row) db.prepare('UPDATE venue_staff SET active=0 WHERE id=?').run(row.id); continue; }
    if (!row) db.prepare('INSERT INTO venue_staff (venue_id, name, pin_hash, role) VALUES (?,?,?,?)').run(DEFAULT_VENUE_ID, m.name, hashPin(m.pin), m.owner ? 'owner' : 'staff');
    else if (!row.active || !checkPin(m.pin, row.pin_hash) || row.role !== (m.owner ? 'owner' : 'staff'))
      db.prepare('UPDATE venue_staff SET pin_hash=?, active=1, role=? WHERE id=?').run(hashPin(m.pin), m.owner ? 'owner' : 'staff', row.id);
  }
}

// ---------- Pogledi ----------
function venueState(v, now = Date.now()) {
  if (v.status === 'suspended') return 'suspended';
  if (v.status === 'trial') {
    const end = v.trial_ends_at ? new Date(v.trial_ends_at.replace(' ', 'T') + 'Z').getTime() : 0;
    return end > now ? 'trial' : 'expired';
  }
  return 'active';
}
const isOpen = v => ['trial', 'active'].includes(venueState(v));
function trialDaysLeft(v, now = Date.now()) {
  if (v.status !== 'trial' || !v.trial_ends_at) return null;
  const end = new Date(v.trial_ends_at.replace(' ', 'T') + 'Z').getTime();
  return Math.max(0, Math.ceil((end - now) / 86400e3));
}
// ---------- Nagrade po bodovima ----------
function zgDay(now) { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now)); }
function storedTiers(v) {
  try { const t = JSON.parse(v.reward_tiers || '[]'); return Array.isArray(t) ? t : []; } catch { return []; }
}
const tiersStarted = (v, now) => !v.reward_tiers_from || zgDay(now) >= v.reward_tiers_from;
// Nagrade koje vrijede sada, od najmanje bodova prema najviše
function activeTiers(v, now = Date.now()) {
  const t = storedTiers(v);
  return t.length && tiersStarted(v, now) ? t : [{ points: v.reward_points, name: v.reward_name }];
}
// Najavljene nagrade koje još ne vrijede (ili null)
function nextTiers(v, now = Date.now()) {
  const t = storedTiers(v);
  return t.length && !tiersStarted(v, now) ? { from: v.reward_tiers_from, tiers: t } : null;
}
// Saldo se vraća na 0 samo dok vrijedi popis nagrada; stari sustav s jednom nagradom i dalje oduzima njezinu cijenu.
const resetsPoints = (v, now = Date.now()) => !!v.reward_reset && storedTiers(v).length > 0 && tiersStarted(v, now);
function rules(v, now = Date.now()) {
  const tiers = activeTiers(v, now);
  return {
    rewardTiers: tiers, rewardNext: nextTiers(v, now), rewardReset: resetsPoints(v, now), rewardResetNext: !!v.reward_reset,
    proofMode: v.proof_mode, checkOib: !!v.check_oib, pointsMode: v.points_mode,
    pointsPerReceipt: v.points_per_receipt, pointsPerEuro: v.points_per_euro,
    rewardPoints: tiers[0].points, rewardName: tiers[0].name, rewardValidDays: v.reward_valid_days,
    maxReceiptsPerDay: v.max_receipts_per_day, receiptMaxAgeMinutes: v.receipt_max_age_minutes, minReceiptCents: v.min_receipt_cents,
  };
}
function publicView(v, defaultSlug) {
  return Object.assign({
    slug: v.slug, name: v.name, legalName: v.legal_name || v.name, oib: v.oib, address: v.address || '', tagline: v.tagline || '',
    contactEmail: v.contact_email || '', accent: v.accent || '', state: venueState(v),
    wifiSsid: v.wifi_ssid || '', wifiPassword: v.wifi_password || '',
    logoUrl: v.logo_mime ? `/api/venue/logo?v=${encodeURIComponent(v.slug)}&t=${v.logo ? v.logo.length : 0}` : (v.slug === defaultSlug ? '/logo-192.png' : ''),
  }, rules(v));
}

// Bodovi za jedan račun / posjet
function pointsFor(v, amountCents) {
  if (v.points_mode === 'euro' && amountCents != null && amountCents > 0)
    return Math.max(1, Math.floor(amountCents * v.points_per_euro / 100));
  return v.points_per_receipt;
}

// ---------- Provjera postavki ----------
function intIn(v, lo, hi, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < lo || n > hi) return { error: `${label}: unesi cijeli broj od ${lo} do ${hi}.` };
  return { v: n };
}
function text(v, min, max, label) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim();
  if (s.length < min || s.length > max) return { error: min ? `${label}: ${min}–${max} znakova.` : `${label}: najviše ${max} znakova.` };
  return { v: s };
}
// Vraća { values } (stupci za UPDATE) ili { error }. Mijenjaju se samo polja koja su poslana.
function validateSettings(b) {
  const out = {};
  const put = (col, r) => { if (r.error) throw new Error(r.error); out[col] = r.v; };
  try {
    if ('name' in b) put('name', text(b.name, 2, 60, 'Naziv lokala'));
    if ('legalName' in b) put('legal_name', text(b.legalName, 0, 100, 'Naziv tvrtke/obrta'));
    if ('address' in b) put('address', text(b.address, 0, 120, 'Adresa'));
    if ('tagline' in b) put('tagline', text(b.tagline, 0, 40, 'Podnaslov'));
    if ('contactEmail' in b) {
      const r = text(b.contactEmail, 0, 100, 'E-mail'); if (r.error) throw new Error(r.error);
      if (r.v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.v)) throw new Error('E-mail nije ispravan.');
      out.contact_email = r.v;
    }
    if ('accent' in b) {
      const a = String(b.accent || '').trim();
      if (a && !/^#[0-9a-fA-F]{6}$/.test(a)) throw new Error('Boja mora biti u obliku #RRGGBB.');
      out.accent = a;
    }
    if ('proofMode' in b) { if (!PROOF_MODES.includes(b.proofMode)) throw new Error('Način dokaza posjeta nije ispravan.'); out.proof_mode = b.proofMode; }
    if ('checkOib' in b) out.check_oib = b.checkOib ? 1 : 0;
    if ('pointsMode' in b) { if (!POINTS_MODES.includes(b.pointsMode)) throw new Error('Način bodovanja nije ispravan.'); out.points_mode = b.pointsMode; }
    if ('pointsPerReceipt' in b) put('points_per_receipt', intIn(b.pointsPerReceipt, 1, 1000, 'Bodova po računu'));
    if ('pointsPerEuro' in b) put('points_per_euro', intIn(b.pointsPerEuro, 1, 1000, 'Bodova po euru'));
    if ('rewardPoints' in b) put('reward_points', intIn(b.rewardPoints, 1, 100000, 'Bodova za nagradu'));
    if ('rewardName' in b) put('reward_name', text(b.rewardName, 2, 80, 'Naziv nagrade'));
    if ('rewardTiers' in b) {
      if (!Array.isArray(b.rewardTiers) || b.rewardTiers.length > MAX_TIERS) throw new Error(`Nagrade: najviše ${MAX_TIERS}.`);
      const list = b.rewardTiers.map(t => {
        const p = intIn(t && t.points, 1, 100000, 'Bodova za nagradu'), n = text(t && t.name, 2, 80, 'Naziv nagrade');
        if (p.error || n.error) throw new Error(p.error || n.error);
        return { points: p.v, name: n.v };
      }).sort((x, y) => x.points - y.points);
      if (new Set(list.map(t => t.points)).size !== list.length) throw new Error('Dvije nagrade ne mogu imati isti broj bodova.');
      out.reward_tiers = list.length ? JSON.stringify(list) : null;
    }
    if ('rewardReset' in b) out.reward_reset = b.rewardReset ? 1 : 0;
    if ('rewardTiersFrom' in b) {
      const d = String(b.rewardTiersFrom || '').trim();
      if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)))) throw new Error('Datum početka nagrada nije ispravan.');
      out.reward_tiers_from = d || null;
    }
    if ('rewardValidDays' in b) put('reward_valid_days', intIn(b.rewardValidDays, 1, 365, 'Rok nagrade (dana)'));
    if ('maxReceiptsPerDay' in b) put('max_receipts_per_day', intIn(b.maxReceiptsPerDay, 1, 20, 'Računa dnevno'));
    if ('receiptMaxAgeMinutes' in b) put('receipt_max_age_minutes', intIn(b.receiptMaxAgeMinutes, 5, 2880, 'Starost računa (minuta)'));
    if ('minReceiptCents' in b) put('min_receipt_cents', intIn(b.minReceiptCents, 0, 100000, 'Najmanji iznos računa (centi)'));
    if ('wifiSsid' in b) put('wifi_ssid', text(b.wifiSsid, 0, 40, 'Naziv Wi-Fi mreže'));
    if ('wifiPassword' in b) put('wifi_password', text(b.wifiPassword, 0, 64, 'Wi-Fi lozinka'));
  } catch (e) { return { error: e.message }; }
  return { values: out };
}

function uniqueSlug(db, base) {
  let s = slugify(base) || 'lokal';
  if (s.length < 3) s = (s + '-lokal').slice(0, 30);
  if (RESERVED_SLUGS.has(s)) s += '-lokal';
  let cand = s, n = 2;
  while (db.prepare('SELECT 1 FROM venues WHERE slug=?').get(cand)) cand = `${s.slice(0, 26)}-${n++}`;
  return cand;
}

function randomPin(len = 6) {
  return Array.from(crypto.randomBytes(len), b => b % 10).join('');
}

module.exports = { DEFAULT_VENUE_ID, RESERVED_SLUGS, TRIAL_DAYS, PROOF_MODES, POINTS_MODES, hashPin, checkPin, slugify, init, addVenueColumns,
  syncEnvStaff, venueState, isOpen, trialDaysLeft, activeTiers, nextTiers, storedTiers, resetsPoints, rules, publicView, pointsFor, validateSettings, uniqueSlug, randomPin };
