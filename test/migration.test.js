'use strict';
// Postojeća jednolokalna baza (NOMAd, prije višelokalnosti) mora se preseliti bez gubitka podataka.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kartica-migr-'));
process.env.DB_FILE = path.join(dir, 'stara.db');
process.env.INVENTURA_DB_FILE = path.join(dir, 'inv.db');
process.env.ADMIN_PIN = '9876';
process.env.WIFI_PASSWORD = 'tajna-lozinka';

// stara shema (točno kakva je bila prije izmjene)
const old = new Database(process.env.DB_FILE);
old.exec(`
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, pin_hash TEXT NOT NULL, token TEXT NOT NULL UNIQUE, points INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE receipts (id INTEGER PRIMARY KEY AUTOINCREMENT, receipt_key TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id), receipt_time TEXT, amount_cents INTEGER, points INTEGER NOT NULL, zg_day TEXT NOT NULL, raw TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE adjustments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id), points INTEGER NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), staff TEXT);
CREATE TABLE rewards (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', expires_at TEXT NOT NULL, redeemed_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), redeemed_by TEXT);
CREATE TABLE obavijesti (id INTEGER PRIMARY KEY AUTOINCREMENT, tekst TEXT NOT NULL, vrijedi_do TEXT, autor TEXT, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE trusted_devices (id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT NOT NULL UNIQUE, label TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_used_at TEXT, expires_at TEXT NOT NULL);
`);
for (let i = 1; i <= 3; i++) old.prepare('INSERT INTO users (name, phone, pin_hash, token, points) VALUES (?,?,?,?,?)').run('Gost ' + i, '+38591000000' + i, 'x:y', 'tok' + i, i * 10);
old.prepare('INSERT INTO receipts (receipt_key, user_id, amount_cents, points, zg_day) VALUES (?,?,?,?,?)').run('jir:1', 1, 450, 10, '2026-11-01');
old.prepare('INSERT INTO adjustments (user_id, points, note, staff) VALUES (?,?,?,?)').run(2, 5, 'test', 'Marina');
old.prepare(`INSERT INTO rewards (code, user_id, name, expires_at) VALUES ('NMD-AAAA-BBBB', 3, 'Kava', datetime('now','+5 days'))`).run();
old.prepare(`INSERT INTO obavijesti (tekst) VALUES ('Stara obavijest')`).run();
old.prepare(`INSERT INTO trusted_devices (token_hash, expires_at) VALUES ('abc', datetime('now','+5 days'))`).run();
old.close();

const { app, db } = require('../server');
let base, server;
test.before(async () => { server = app.listen(0); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server && server.close());

test('stari podaci pripadaju zadanom lokalu (NOMAd) i ostaju netaknuti', () => {
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, 3);
  assert.deepEqual(db.prepare('SELECT id, name, phone, points, venue_id FROM users ORDER BY id').all().map(u => [u.id, u.name, u.points, u.venue_id]), [[1, 'Gost 1', 10, 1], [2, 'Gost 2', 20, 1], [3, 'Gost 3', 30, 1]]);
  for (const t of ['receipts', 'adjustments', 'rewards', 'obavijesti', 'trusted_devices']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE venue_id=1`).get().n, 1, t);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const v = db.prepare('SELECT * FROM venues WHERE id=1').get();
  assert.equal(v.slug, 'nomad'); assert.equal(v.status, 'active'); assert.equal(v.oib, '53253782263'); assert.equal(v.reward_points, 50); assert.equal(v.wifi_password, 'tajna-lozinka');
});

test('stari token gosta i dalje radi, a novi lokal smije imati isti broj', async () => {
  const me = await (await fetch(base + '/api/me', { headers: { 'X-Token': 'tok2' } })).json();
  assert.equal(me.name, 'Gost 2'); assert.equal(me.points, 20); assert.equal(me.cardNo, '000002');
  db.prepare(`INSERT INTO venues (slug, name, oib) VALUES ('drugi', 'Drugi', '11111111119')`).run();
  assert.doesNotThrow(() => db.prepare(`INSERT INTO users (venue_id, name, phone, pin_hash, token) VALUES (2, 'Isti broj', '+385910000001', 'x:y', 'tokX')`).run());
  assert.throws(() => db.prepare(`INSERT INTO users (venue_id, name, phone, pin_hash, token) VALUES (1, 'Dupli', '+385910000001', 'x:y', 'tokY')`).run(), /UNIQUE/);
  // novi gost dobiva sljedeći broj kartice (nema preklapanja s postojećima)
  const r = await (await fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Novi', phone: '0917770000', pin: '1234', consent: true }) })).json();
  assert.ok(parseInt(r.me.cardNo, 10) > 4);
});

test('ponovno pokretanje ne mijenja podatke (migracija je idempotentna)', () => {
  const V = require('../lib/venues');
  const before = db.prepare('SELECT COUNT(*) n FROM users').get().n;
  V.init(db, { defaultSlug: 'nomad', oib: '53253782263' });
  V.addVenueColumns(db, ['receipts', 'adjustments', 'rewards', 'obavijesti', 'trusted_devices']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM users').get().n, before);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM venues WHERE id=1').get().n, 1);
});
