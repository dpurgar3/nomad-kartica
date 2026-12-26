'use strict';
// Višelokalnost: svaki lokal ima svoje goste, osoblje, pravila i podatke; ništa se ne miješa među lokalima.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kartica-venues-'));
process.env.DB_FILE = path.join(dir, 'k.db');
process.env.INVENTURA_DB_FILE = path.join(dir, 'inv.db');
process.env.ADMIN_PIN = '9876';
process.env.STAFF_PIN_MARINA = '7311';
process.env.PLATFORM_PIN = 'platforma-pin-1';
process.env.VENUE_INVITE_CODE = 'pozivnica-test';
const { app, db } = require('../server');

function oibWith(prefix) { // valjan OIB (ISO 7064, MOD 11,10)
  let a = 10;
  for (const ch of prefix) { a = (a + +ch) % 10; if (a === 0) a = 10; a = (a * 2) % 11; }
  return prefix + ((11 - a) % 10);
}

let base, server, ip = 10;
test.before(async () => { server = app.listen(0); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
// stari sustav nagrada (jedna nagrada) neovisno o datumu pokretanja testa
test.before(() => db.prepare('UPDATE venues SET reward_tiers=NULL, reward_tiers_from=NULL WHERE id=1').run());
test.after(() => server && server.close());

// svaki poziv dolazi s drugog "IP-a" da ograničenja pokušaja ne smetaju
async function call(method, p, { venue, token, admin, platform, body } = {}) {
  const h = { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.1.${Math.floor(++ip / 250)}.${ip % 250}` };
  if (venue) h['X-Venue'] = venue; if (token) h['X-Token'] = token; if (admin) h['X-Admin'] = admin; if (platform) h['X-Platform'] = platform;
  const r = await fetch(base + p, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, body: j, headers: r.headers };
}
const get = (p, o) => call('GET', p, o), post = (p, body, o = {}) => call('POST', p, { ...o, body: body || {} });

const S = {};
test('platforma: prijava i izrada lokala', async () => {
  assert.equal((await post('/api/platform/login', { pin: 'kriva-sifra' })).status, 401);
  assert.equal((await get('/api/platform/venues')).status, 401);
  S.platform = (await post('/api/platform/login', { pin: 'platforma-pin-1' })).body.token;
  assert.ok(S.platform);
  const bad = await post('/api/platform/venues', { name: 'Bar', oib: '12345678900', ownerName: 'Ana' }, { platform: S.platform });
  assert.equal(bad.status, 400); // neispravan OIB
  const r = await post('/api/platform/venues', { name: 'Bar Test', oib: oibWith('1234567890'), ownerName: 'Vlasnica Ana', address: 'Ulica 1, Zagreb', contactEmail: 'ana@primjer.hr' }, { platform: S.platform });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.venue.slug, 'bar-test'); assert.equal(r.body.venue.state, 'trial'); assert.match(r.body.ownerPin, /^\d{6}$/);
  S.ownerPin = r.body.ownerPin; S.oib = r.body.venue.oib; S.id = r.body.venue.id;
  const dup = await post('/api/platform/venues', { name: 'Drugi', oib: S.oib, ownerName: 'X Y' }, { platform: S.platform });
  assert.equal(dup.status, 409);
});

test('svaki lokal ima vlastitu konfiguraciju', async () => {
  const a = (await get('/api/config')).body, b = (await get('/api/config', { venue: 'bar-test' })).body;
  assert.equal(a.slug, 'nomad'); assert.equal(a.name, 'NOMAd'); assert.equal(a.rewardPoints, 50);
  assert.equal(b.slug, 'bar-test'); assert.equal(b.name, 'Bar Test'); assert.equal(b.address, 'Ulica 1, Zagreb');
  assert.equal(b.logoUrl, ''); assert.equal(a.logoUrl, '/logo-192.png');
  assert.equal((await get('/api/config', { venue: 'nema-ga' })).status, 404);
});

test('isti broj mobitela u dva lokala = dvije odvojene kartice', async () => {
  const reg = (venue, name) => post('/api/register', { name, phone: '091 555 1234', pin: '1234', consent: true }, { venue });
  const a = await reg(undefined, 'Gost Nomad'), b = await reg('bar-test', 'Gost Bar');
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.notEqual(a.body.token, b.body.token);
  assert.equal((await reg('bar-test', 'Opet')).status, 409); // unutar lokala je broj jedinstven
  S.tokA = a.body.token; S.tokB = b.body.token; S.cardB = b.body.me.cardNo;
  // token lokala A ne vrijedi u lokalu B
  assert.equal((await get('/api/me', { token: S.tokA, venue: 'bar-test' })).status, 401);
  assert.equal((await get('/api/me', { token: S.tokB, venue: 'bar-test' })).body.name, 'Gost Bar');
  // prijava je također po lokalu
  assert.equal((await post('/api/login', { phone: '0915551234', pin: '1234' }, { venue: 'bar-test' })).body.me.name, 'Gost Bar');
  assert.equal((await post('/api/login', { phone: '0915551234', pin: '1234' })).body.me.name, 'Gost Nomad');
});

test('vlasnik lokala: prijava samo svojim PIN-om, postavke se spremaju', async () => {
  assert.equal((await post('/api/admin/login', { pin: S.ownerPin })).status, 401); // PIN vlasnice ne vrijedi u NOMAd-u
  assert.equal((await post('/api/admin/login', { pin: '9876' }, { venue: 'bar-test' })).status, 401); // a PIN NOMAd-a ne u Bar Testu
  const l = await post('/api/admin/login', { pin: S.ownerPin }, { venue: 'bar-test' });
  assert.equal(l.status, 200); assert.equal(l.body.owner, true);
  S.admB = l.body.token;
  S.admA = (await post('/api/admin/login', { pin: '9876' })).body.token;
  S.staffA = (await post('/api/admin/login', { pin: '7311' })).body.token;
  // sesija lokala B ne radi u lokalu A
  assert.equal((await get('/api/admin/stats', { admin: S.admB, venue: 'nomad' })).status, 401);

  assert.equal((await call('PUT', '/api/admin/venue', { admin: S.admB, body: { rewardPoints: 0 } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/venue', { admin: S.admB, body: { accent: 'crvena' } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/venue', { admin: S.admB, body: { proofMode: 'bilo-sto' } })).status, 400);
  const ok = await call('PUT', '/api/admin/venue', { admin: S.admB, body: { pointsPerReceipt: 1, rewardPoints: 3, rewardName: 'Pivo gratis', maxReceiptsPerDay: 3, proofMode: 'both', accent: '#3366CC', wifiSsid: 'BarWifi', wifiPassword: 'lozinka123' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const cfg = (await get('/api/config', { venue: 'bar-test' })).body;
  assert.equal(cfg.rewardName, 'Pivo gratis'); assert.equal(cfg.rewardPoints, 3); assert.equal(cfg.proofMode, 'both'); assert.equal(cfg.accent, '#3366CC'); assert.equal(cfg.wifiSsid, 'BarWifi');
  // NOMAd je netaknut
  assert.equal((await get('/api/config')).body.rewardName, 'Velika kava s mlijekom + kroasan');
  // osoblje (ne vlasnik) ne može mijenjati postavke
  assert.equal((await call('PUT', '/api/admin/venue', { admin: S.staffA, body: { rewardPoints: 1 } })).status, 403);
});

test('osoblje potvrđuje posjete (QR kartice), nagrada vrijedi samo u svom lokalu', async () => {
  // dodaj člana osoblja u Bar Test
  assert.equal((await post('/api/admin/staff', { name: 'Konobar Ivo', pin: '2468' }, { admin: S.admB })).status, 200);
  assert.equal((await post('/api/admin/staff', { name: 'Drugi Konobar', pin: '2468' }, { admin: S.admB })).status, 409); // PIN već zauzet
  assert.equal((await post('/api/admin/staff', { name: 'Konobar Ivo', pin: '1357' }, { admin: S.admB })).status, 409); // ime zauzeto
  S.staffB = (await post('/api/admin/login', { pin: '2468' }, { venue: 'bar-test' })).body.token;
  assert.ok(S.staffB);

  // skenirani QR kartice "KRT:<broj>"; 3 posjeta dnevno = 3 boda = nagrada
  for (let i = 0; i < 3; i++) {
    const r = await post('/api/admin/visit', { cardNo: 'KRT:' + S.cardB }, { admin: S.staffB });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.added, 1);
  }
  assert.equal((await post('/api/admin/visit', { cardNo: S.cardB }, { admin: S.staffB })).status, 429); // dnevni limit
  const me = (await get('/api/me', { token: S.tokB, venue: 'bar-test' })).body;
  assert.equal(me.points, 3);
  // posjet gosta iz drugog lokala po broju kartice ne prolazi
  assert.equal((await post('/api/admin/visit', { cardNo: 'KRT:' + (await get('/api/me', { token: S.tokA })).body.cardNo }, { admin: S.staffB })).status, 404);
  const rw = await post('/api/reward', {}, { token: S.tokB });
  assert.equal(rw.status, 200); assert.match(rw.body.code, /^NMD-/);
  // kod nagrade ne postoji za osoblje drugog lokala
  assert.equal((await post('/api/admin/redeem', { code: rw.body.code }, { admin: S.staffA })).status, 404);
  const red = await post('/api/admin/redeem', { code: rw.body.code }, { admin: S.staffB });
  assert.equal(red.status, 200); assert.equal(red.body.item, 'Pivo gratis');
});

test('fiskalni način: osoblje ne može dodavati posjete, gost ne može slati račun kad je samo osoblje', async () => {
  await call('PUT', '/api/admin/venue', { admin: S.admB, body: { proofMode: 'receipt' } });
  assert.equal((await post('/api/admin/visit', { cardNo: S.cardB }, { admin: S.staffB })).status, 400);
  await call('PUT', '/api/admin/venue', { admin: S.admB, body: { proofMode: 'staff', pointsMode: 'euro', pointsPerEuro: 2, minReceiptCents: 300 } });
  const scan = await post('/api/scan', { qr: 'x', image: 'data:image/jpeg;base64,AAAA' }, { token: S.tokB, venue: 'bar-test' });
  assert.equal(scan.status, 400); assert.match(scan.body.error, /osoblje/i);
  // bodovi po euru: 5,00 € x 2 = 10 bodova; premali iznos se odbija
  assert.equal((await post('/api/admin/visit', { cardNo: S.cardB, amountEur: '2,00' }, { admin: S.staffB })).status, 400);
  assert.equal((await post('/api/admin/visit', { cardNo: S.cardB }, { admin: S.staffB })).status, 400);
  await call('PUT', '/api/admin/venue', { admin: S.admB, body: { maxReceiptsPerDay: 5 } });
  const v = await post('/api/admin/visit', { cardNo: S.cardB, amountEur: '5,00' }, { admin: S.staffB });
  assert.equal(v.status, 200, JSON.stringify(v.body)); assert.equal(v.body.added, 10);
});

test('nadzorna ploča i statistika računaju samo svoj lokal', async () => {
  const dB = (await get('/api/admin/dashboard?od=sve', { admin: S.admB })).body;
  const dA = (await get('/api/admin/dashboard?od=sve', { admin: S.admA })).body;
  assert.equal(dB.totals.guests, 1); assert.equal(dA.totals.guests, 1);
  assert.equal(dB.totals.scans, 4); assert.equal(dA.totals.scans, 0);
  assert.equal(dB.rules.rewardName, 'Pivo gratis');
  assert.equal((await get('/api/admin/stats', { admin: S.staffB })).body.guests, 1);
  // pretraga gosta ne probija granicu lokala
  assert.equal((await get('/api/admin/lookup?q=0915551234', { admin: S.staffB })).body.name, 'Gost Bar');
  assert.equal((await get('/api/admin/lookup?q=0915551234', { admin: S.staffA })).body.name, 'Gost Nomad');
  const csv = await fetch(base + '/api/admin/export/gosti.csv', { headers: { 'X-Admin': S.admB } });
  const txt = await csv.text(); assert.match(txt, /Gost Bar/); assert.doesNotMatch(txt, /Gost Nomad/);
});

test('osoblje: uklanjanje i promjena PIN-a', async () => {
  const list = (await get('/api/admin/staff', { admin: S.admB })).body.list;
  const ivo = list.find(m => m.name === 'Konobar Ivo');
  assert.equal((await post(`/api/admin/staff/${ivo.id}/pin`, { pin: '864200' }, { admin: S.admB })).status, 200);
  assert.equal((await post('/api/admin/login', { pin: '2468' }, { venue: 'bar-test' })).status, 401);
  assert.equal((await post('/api/admin/login', { pin: '864200' }, { venue: 'bar-test' })).status, 200);
  assert.equal((await post(`/api/admin/staff/${ivo.id}/remove`, {}, { admin: S.admB })).status, 200);
  assert.equal((await post('/api/admin/login', { pin: '864200' }, { venue: 'bar-test' })).status, 401);
  // vlasnika se ne može ukloniti; osoblje drugog lokala se ne vidi
  const owner = list.find(m => m.role === 'owner');
  assert.equal((await post(`/api/admin/staff/${owner.id}/remove`, {}, { admin: S.admB })).status, 409);
  assert.equal((await post(`/api/admin/staff/${owner.id}/remove`, {}, { admin: S.admA })).status, 404);
  // člana zadanog lokala (iz okoline) panel ne dira
  const marina = (await get('/api/admin/staff', { admin: S.admA })).body.list.find(m => m.name === 'Marina Markova');
  assert.equal((await post(`/api/admin/staff/${marina.id}/pin`, { pin: '5555' }, { admin: S.admA })).status, 409);
});

test('probno razdoblje: istek zaključava nove goste, produljenje otključava', async () => {
  db.prepare(`UPDATE venues SET trial_ends_at=datetime('now','-1 day') WHERE id=?`).run(S.id);
  const cfg = (await get('/api/config', { venue: 'bar-test' })).body;
  assert.equal(cfg.state, 'expired');
  const r = await post('/api/register', { name: 'Novi Gost', phone: '0911112222', pin: '1111', consent: true }, { venue: 'bar-test' });
  assert.equal(r.status, 403); assert.match(r.body.error, /prob/i);
  assert.equal((await post('/api/admin/visit', { cardNo: S.cardB }, { admin: S.admB })).status, 403); // ni osoblje ne može dodavati posjete
  const ext = await post(`/api/platform/venues/${S.id}`, { extendDays: 10 }, { platform: S.platform });
  assert.equal(ext.status, 200); assert.equal(ext.body.venue.state, 'trial'); assert.ok(ext.body.venue.trialDaysLeft >= 9);
  assert.equal((await post('/api/register', { name: 'Novi Gost', phone: '0911112222', pin: '1111', consent: true }, { venue: 'bar-test' })).status, 200);
  await post(`/api/platform/venues/${S.id}`, { status: 'suspended' }, { platform: S.platform });
  assert.equal((await post('/api/register', { name: 'Treći Gost', phone: '0913334444', pin: '1111', consent: true }, { venue: 'bar-test' })).status, 403);
  await post(`/api/platform/venues/${S.id}`, { status: 'active' }, { platform: S.platform });
  assert.equal((await get('/api/config', { venue: 'bar-test' })).body.state, 'active');
  assert.equal((await post('/api/platform/venues/1', { status: 'suspended' }, { platform: S.platform })).status, 409); // zadani lokal ostaje aktivan
});

test('samostalna registracija lokala traži pozivnu šifru', async () => {
  assert.equal((await get('/api/venues/registration')).body.open, true);
  const body = { name: 'Kafić Sunce', oib: oibWith('9876543210'), ownerName: 'Marko Marić', ownerPin: '135790', address: 'Split', contactEmail: 'm@sunce.hr', consent: true };
  assert.equal((await post('/api/venues/register', { ...body, inviteCode: 'kriva' })).status, 403);
  const r = await post('/api/venues/register', { ...body, inviteCode: 'pozivnica-test' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.slug, 'kafic-sunce');
  assert.equal((await post('/api/admin/login', { pin: '135790' }, { venue: 'kafic-sunce' })).status, 200);
  const weak = await post('/api/venues/register', { ...body, oib: oibWith('1111111111'), name: 'Slab', ownerPin: '1234', inviteCode: 'pozivnica-test' });
  assert.equal(weak.status, 400);
});

test('stranice lokala, manifest, ikona, logotip i QR', async () => {
  const page = await fetch(base + '/v/bar-test/');
  const html = await page.text();
  assert.equal(page.status, 200); assert.match(html, /<title>Bar Test – kartica vjernosti<\/title>/); assert.match(html, /\/v\/bar-test\/manifest\.webmanifest/);
  assert.equal((await fetch(base + '/v/bar-test', { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(base + '/v/ne-postoji/')).status, 404);
  assert.equal((await fetch(base + '/v/%3Cscript%3E/')).status, 404);
  const mf = await (await fetch(base + '/v/bar-test/manifest.webmanifest')).json();
  assert.equal(mf.start_url, '/v/bar-test/'); assert.equal(mf.scope, '/v/bar-test/');
  const ic = await fetch(base + '/api/venue/icon.png?v=bar-test&s=192');
  assert.equal(ic.headers.get('content-type'), 'image/png');
  const buf = Buffer.from(await ic.arrayBuffer()); assert.equal(buf.subarray(1, 4).toString(), 'PNG');
  assert.equal((await fetch(base + '/v/bar-test/osoblje')).status, 200);
  assert.equal((await fetch(base + '/v/bar-test/admin')).status, 200);
  const qr = await fetch(base + '/api/venue/qr.svg?v=bar-test'); assert.match(await qr.text(), /<svg/);
  assert.match(await (await fetch(base + '/api/card/000012/qr.svg')).text(), /<svg/);
  // logotip: neispravna datoteka se odbija, ispravan PNG prolazi i postaje ikona
  assert.equal((await post('/api/admin/venue/logo', { image: 'data:image/png;base64,AAAA' }, { admin: S.admB })).status, 400);
  const Jimp = require('jimp');
  const png = await new Jimp(64, 64, 0xff0000ff).getBufferAsync('image/png');
  const up = await post('/api/admin/venue/logo', { image: 'data:image/png;base64,' + png.toString('base64') }, { admin: S.admB });
  assert.equal(up.status, 200); assert.ok(up.body.logoUrl.startsWith('/api/venue/logo'));
  const lg = await fetch(base + '/api/venue/logo?v=bar-test'); assert.equal(lg.headers.get('content-type'), 'image/png');
  assert.equal((await fetch(base + '/api/venue/logo?v=nomad')).status, 404);
});

test('pouzdani uređaj vrijedi samo za lokal u kojem je zapamćen', async () => {
  const r = await post('/api/admin/trust', {}, { admin: S.admB });
  const dev = (r.headers.get('set-cookie') || '').match(/nmd_dev=([^;]*)/)[1];
  const call2 = async v => fetch(base + '/api/admin/device-login', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'nmd_dev=' + dev, ...(v ? { 'X-Venue': v } : {}), 'X-Forwarded-For': '10.9.9.' + (++ip % 250) }, body: '{}' });
  assert.equal((await call2('bar-test')).status, 200);
  assert.equal((await call2()).status, 401); // isti kolačić u NOMAd-u ne prolazi
});
