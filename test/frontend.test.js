'use strict';
// Sučelja: svaki element kojem skripta pristupa mora postojati u HTML-u, stranice se poslužuju ispravno
// i u kodu koji dobiva svaki posjetitelj nema tajni.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kartica-fe-'));
process.env.DB_FILE = path.join(dir, 'k.db');
process.env.INVENTURA_DB_FILE = path.join(dir, 'inv.db');
process.env.ADMIN_PIN = '9876';
process.env.STAFF_PIN_MARINA = '7311';
process.env.PLATFORM_PIN = 'platforma-pin-1';
process.env.VENUE_INVITE_CODE = 'pozivnica-test';
const { app } = require('../server');

const PUB = path.join(__dirname, '..', 'public');
const read = f => fs.readFileSync(path.join(PUB, f), 'utf8');
const DYNAMIC = new Set(['mClose']); // stvaraju se skriptom (modal gosta)
const idsIn = html => new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
// ID-ovi kojima skripta pristupa kroz $('...') ili getElementById('...'); dinamički stvoreni elementi se ne broje
function usedIds(js) {
  const out = new Set();
  for (const m of js.matchAll(/\$\('([A-Za-z][\w-]*)'\)/g)) out.add(m[1]);
  for (const m of js.matchAll(/getElementById\('([^']+)'\)/g)) out.add(m[1]);
  return out;
}
const PAIRS = [
  ['index.html', ['app.js']],
  ['osoblje.html', ['osoblje.js']],
  ['admin.html', ['admin.js', 'postavke.js']],
  ['registracija.html', ['registracija.js']],
  ['platforma.html', ['platforma.js']],
];
for (const [html, scripts] of PAIRS) {
  test(`${html}: svi elementi koje skripta traži postoje`, () => {
    const have = idsIn(read(html));
    for (const s of scripts) {
      const missing = [...usedIds(read(s))].filter(i => !have.has(i) && !DYNAMIC.has(i));
      assert.deepEqual(missing, [], `${s} traži elemente kojih nema u ${html}: ${missing.join(', ')}`);
    }
  });
}

test('klijentski kod ne sadrži ključeve ni tajne', () => {
  const bad = [/-----BEGIN/, /\bsk-[A-Za-z0-9]{16,}/, /\b[A-Fa-f0-9]{40,}\b/, /(?:api[_-]?key|secret|token)\s*[:=]\s*['"][A-Za-z0-9+/_-]{20,}['"]/i, /ADMIN_PIN|PLATFORM_PIN|STAFF_PIN/];
  for (const f of fs.readdirSync(PUB).filter(f => /\.(js|html)$/.test(f))) {
    const t = read(f);
    for (const re of bad) assert.ok(!re.test(t), `${f} sadrži sumnjiv sadržaj (${re})`);
  }
});

test('poslužene stranice: lokal, osoblje i admin dobivaju venue.js točno jednom', async () => {
  const server = app.listen(0); await new Promise(r => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = async (p, ip) => { const r = await fetch(base + p, { headers: { 'X-Forwarded-For': ip }, redirect: 'manual' }); return { status: r.status, text: await r.text(), loc: r.headers.get('location') }; };
    const root = await get('/', '10.9.0.1');
    assert.equal(root.status, 200); assert.equal((root.text.match(/venue\.js/g) || []).length, 1);
    for (const p of ['/osoblje', '/admin']) {
      const r = await get(p, '10.9.0.2'); assert.equal(r.status, 200);
      assert.equal((r.text.match(/\/venue\.js/g) || []).length, 1, p); assert.equal((r.text.match(/\/uredjaj\.js/g) || []).length, 1, p);
      assert.ok(r.text.indexOf('/venue.js') < r.text.indexOf('/uredjaj.js'), p);
    }
    assert.equal((await get('/platforma', '10.9.0.3')).status, 200);
    assert.equal((await get('/registracija', '10.9.0.4')).status, 200);
    assert.equal((await get('/v/nema-takvog/', '10.9.0.5')).status, 404);
    const nm = await get('/v/nomad', '10.9.0.6'); assert.equal(nm.status, 302); assert.equal(nm.loc, '/v/nomad/');
    const pg = await get('/v/nomad/', '10.9.0.7'); assert.equal(pg.status, 200); assert.match(pg.text, /id="vName">NOMAd</);
    const st = await get('/v/nomad/osoblje', '10.9.0.8'); assert.equal(st.status, 200);
    assert.ok(!/admin-192\.png|logo-96\.png/.test(st.text), 'ikone lokala umjesto NOMAd ikona');
  } finally { server.close(); }
});
