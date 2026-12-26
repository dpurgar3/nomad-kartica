'use strict';
// Više nagrada po bodovima i prijelaz na novi sustav 1.1.2027. bez gubitka bodova i starih nagrada.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kartica-nagrade-'));
process.env.DB_FILE = path.join(dir, 'k.db');
process.env.INVENTURA_DB_FILE = path.join(dir, 'inv.db');
process.env.ADMIN_PIN = '9876'; process.env.STAFF_PIN_MARINA = '7311';
const { app, db } = require('../server');
const V = require('../lib/venues');
let base, server, ip = 0, tok, uid, adm;
test.before(async () => { server = app.listen(0); await new Promise(r => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server && server.close());
async function call(method, p, body, h = {}) {
  const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.7.0.${++ip}`, ...h }, body: body && JSON.stringify(body) });
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch {}
  return { status: r.status, body: j, text: t };
}
const od = d => db.prepare('UPDATE venues SET reward_tiers_from=? WHERE id=1').run(d);
const bodovi = n => db.prepare('UPDATE users SET points=? WHERE id=?').run(n, uid);
const uzmi = b => call('POST', '/api/reward', b, { 'X-Token': tok });

test('prijelaz je točno u ponoć 1.1.2027. po hrvatskom vremenu', () => {
  const v = db.prepare('SELECT * FROM venues WHERE id=1').get();
  assert.equal(v.reward_tiers_from, '2027-01-01');
  assert.deepEqual(V.activeTiers(v, Date.parse('2026-12-31T22:59:59Z')).map(t => t.points), [50]);
  assert.equal(V.activeTiers(v, Date.parse('2026-12-31T22:59:59Z'))[0].name, 'Velika kava s mlijekom + kroasan');
  assert.deepEqual(V.activeTiers(v, Date.parse('2026-12-31T23:00:00Z')), [
    { points: 50, name: 'Kava po izboru' }, { points: 80, name: 'Kava i kroasan' }, { points: 90, name: 'Piće po želji i kolač' }, { points: 100, name: 'Umanjenje računa za 20 % (najviše 5 €)' }]);
});
test('prije datuma vrijedi stari sustav, novi je najavljen', async () => {
  od('2999-01-01');
  const r = await call('POST', '/api/register', { name: 'Gost', phone: '0915550000', pin: '1234', consent: true });
  tok = r.body.token; uid = +r.body.me.cardNo; bodovi(130);
  const c = (await call('GET', '/api/config')).body;
  assert.equal(c.rewardTiers.length, 1); assert.equal(c.rewardNext.tiers.length, 4);
  assert.ok(!(await call('GET', '/agent-nomad.js')).text.includes('NOVE NAGRADE')); // web traka se još ne mijenja
  const w = await uzmi({ points: 50, name: 'Velika kava s mlijekom + kroasan' });
  assert.equal(w.status, 200); assert.equal(w.body.me.points, 80);
  const stari = (await call('GET', '/meni')).text;
  assert.match(stari, /a za <b>50 bodova<\/b> nagrada je Velika kava s mlijekom \+ kroasan/); assert.ok(!stari.includes('<ul class="nagrade">'));
  assert.match(stari, /data-od="2999-01-01"/); // slajd s najavom novih nagrada
});
test('nakon datuma: bodovi i stara nagrada ostaju, gost bira, saldo ide na 0', async () => {
  od('2020-01-01');
  let me = (await call('GET', '/api/me', null, { 'X-Token': tok })).body;
  assert.equal(me.points, 80); assert.equal(me.rewards[0].name, 'Velika kava s mlijekom + kroasan');
  assert.equal((await uzmi({})).status, 400);
  assert.equal((await uzmi({ points: 50, name: 'Velika kava s mlijekom + kroasan' })).status, 409); // stara otvorena stranica
  assert.equal((await uzmi({ points: 60 })).status, 409);
  assert.equal((await uzmi({ points: 90 })).status, 400);
  assert.equal((await call('GET', '/api/me', null, { 'X-Token': tok })).body.points, 80);
  adm = { 'X-Admin': (await call('POST', '/api/admin/login', { pin: '7311' })).body.token };
  assert.equal((await call('POST', '/api/admin/redeem', { code: me.rewards[0].code }, adm)).body.item, 'Velika kava s mlijekom + kroasan');
  for (const [p, name] of [[50, 'Kava po izboru'], [80, 'Kava i kroasan'], [90, 'Piće po želji i kolač'], [100, 'Umanjenje računa za 20 % (najviše 5 €)']]) {
    bodovi(110);
    const r = await uzmi({ points: p, name });
    assert.equal(r.status, 200, r.text); assert.equal(r.body.me.points, 0);
    assert.equal((await call('POST', '/api/admin/redeem', { code: r.body.code }, adm)).body.item, name);
  }
});
test('bez vraćanja na 0 oduzima se samo cijena nagrade', async () => {
  db.prepare('UPDATE venues SET reward_reset=0 WHERE id=1').run(); bodovi(110);
  assert.equal((await uzmi({ points: 80 })).body.me.points, 30);
  db.prepare('UPDATE venues SET reward_reset=1 WHERE id=1').run();
});
test('sigurnosno zaglavlje dopušta skriptu TV menija', async () => {
  const r = await fetch(base + '/meni'), h = await r.text();
  const hash = require('crypto').createHash('sha256').update(h.match(/<script>([^]*?)<\/script>/)[1]).digest('base64');
  assert.ok(r.headers.get('content-security-policy').includes(`'sha256-${hash}'`));
});
test('već spremljeni popis s 25 % prelazi na 20 % samo jednom', () => {
  const staro = db.prepare('SELECT reward_tiers t FROM venues WHERE id=1').get().t;
  const s25 = staro.replace('20 %', '25 %');
  const stavi = () => db.prepare('UPDATE venues SET reward_tiers=? WHERE id=1').run(s25), sad = () => db.prepare('SELECT reward_tiers t FROM venues WHERE id=1').get().t;
  assert.notEqual(s25, staro);
  db.pragma('user_version = 0'); stavi(); V.init(db, {}); assert.equal(sad(), staro);
  stavi(); V.init(db, {}); assert.equal(sad(), s25); // vlasnikova kasnija izmjena ostaje
  db.prepare('UPDATE venues SET reward_tiers=? WHERE id=1').run(staro);
});
test('TV meni i chat navode nove nagrade', async () => {
  const m = (await call('GET', '/meni')).text;
  for (const n of ['50 bodova</b><span>Kava po izboru', '80 bodova</b><span>Kava i kroasan', '90 bodova</b><span>Piće po želji i kolač', '100 bodova</b><span>Umanjenje računa za 20 % (najviše 5 €)']) assert.ok(m.includes(n), n); assert.ok(!/dobivaš veliku kavu/.test(m));
  const r = await call('POST', '/agent/chat', { messages: [{ role: 'user', content: 'Kakve su nagrade na kartici?' }] }, { Origin: 'https://nomadinfo.space' });
  assert.match(r.body.reply, /Nakon preuzimanja nagrade stanje bodova se vraća na 0/);
  assert.match(r.body.reply, /90 bodova – Piće po želji i kolač/);
});
test('web traka se mijenja tek kad nagrade vrijede', async () => {
  const js = (await call('GET', '/agent-nomad.js')).text;
  new Function(js); // ispravna sintaksa
  const traka = js.slice(js.lastIndexOf(';(function (t)'));
  const strong = { textContent: 'NOVO od 15.10.2026: Kartica vjernosti', nextSibling: { stari: 1 } };
  let opis = '';
  strong.parentNode = { removeChild() { strong.nextSibling = null; }, appendChild(n) { opis = n; } };
  const drugi = { textContent: 'Zimsko radno vrijeme' };
  new Function('document', traka)({ readyState: 'complete', querySelectorAll: () => [strong, drugi], createTextNode: s => s });
  assert.match(strong.textContent, /^NOVE NAGRADE od 1\.1\.2020\.: Kartica vjernosti$/);
  assert.match(opis, /50 = kava po izboru · 80 = kava i kroasan · 90 = piće po želji i kolač · 100 = umanjenje računa za 20 % \(najviše 5 €\)/);
  assert.equal(strong.nextSibling, null); assert.equal(drugi.textContent, 'Zimsko radno vrijeme');
});
test('vlasnik uređuje popis; ponovno pokretanje ga ne prepisuje', async () => {
  const h = { 'X-Admin': (await call('POST', '/api/admin/login', { pin: '9876' })).body.token };
  const put = b => call('PUT', '/api/admin/venue', b, h);
  assert.equal((await put({ rewardTiers: [{ points: 50, name: 'Aa' }, { points: 50, name: 'Bb' }] })).status, 400);
  assert.equal((await put({ rewardTiersFrom: '1.1.2027' })).status, 400);
  const ok = await put({ rewardTiers: [{ points: 70, name: 'Čaj' }, { points: 40, name: 'Espresso' }], rewardTiersFrom: '' });
  assert.deepEqual(ok.body.rewardTiers.map(t => t.points), [40, 70]); assert.equal(ok.body.baseRewardPoints, 50);
  V.init(db, {});
  assert.equal(V.activeTiers(db.prepare('SELECT * FROM venues WHERE id=1').get()).length, 2);
  assert.equal((await call('GET', '/api/admin/dashboard', null, h)).body.rules?.rewardTiers.length, 2);
});
