'use strict';
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const agent = require('../agent/agent');

const vrijeme = 'Sada: 3 °C, magla, vjetar 4 km/h\n2026-12-08: oblačno, 1–6 °C, kiša 20 %';
let server, base, vanjski = [], sada = '2026-12-26T12:00:00Z';

test.before(async () => {
  const app = express();
  app.set('trust proxy', true); // svako pitanje kao drugi gost, da ne udarimo u ograničenje 20/10 min
  agent.mount(app, {
    sada: () => Date.parse(sada),
    obavijesti: () => [{ tekst: 'U subotu svira bend od 19 h.', vrijedi_do: '2099-01-01', created_at: '2026-12-01' }],
    fetchImpl: async (u) => {
      vanjski.push(String(u));
      return { ok: true, json: async () => ({
        current: { temperature_2m: 3, weather_code: 45, wind_speed_10m: 4 },
        daily: { time: ['2026-12-08'], weather_code: [3], temperature_2m_min: [1], temperature_2m_max: [6], precipitation_probability_max: [20] },
      }) };
    },
  });
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

let gost = 0;
async function pitaj(q) {
  const r = await fetch(base + '/agent/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.0.0.${++gost}` }, body: JSON.stringify({ messages: [{ role: 'user', content: q }] }) });
  assert.equal(r.status, 200, q);
  return (await r.json()).reply;
}
const WA = /https:\/\/wa\.me\/385919345741\?text=/;

test('odgovara bez ključa i bez ijednog poziva plaćenom AI-ju', async () => {
  const stari = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'proba';
  try {
    await pitaj('Radno vrijeme');
    await pitaj('Prognoza za danas');
    assert.ok(vanjski.every(u => u.startsWith('https://api.open-meteo.com/')), vanjski.join());
    const ping = await (await fetch(base + '/agent/ping')).json();
    assert.equal(ping.ai, false);
  } finally { if (stari === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = stari; }
});

test('radno vrijeme i obavijest vlasnika', async () => {
  const o = await pitaj('Do koliko radite?');
  assert.match(o, /07:30/); assert.match(o, /08:00/); assert.match(o, /22:00/);
  assert.match(o, /bend/);
});

test('cijena uvijek ima sidrenu ispred trenutne', async () => {
  const o = await pitaj('Koliko košta espresso?');
  assert.match(o, /Espresso kava: sidrena 1,80 € → cijena 1,80 €/);
});

test('cijene po kategoriji', async () => {
  const o = await pitaj('Cijene kave');
  assert.match(o, /Kava s mlijekom mala: sidrena 2,20 € → cijena 2,20 €/);
  const p = await pitaj('pošto je pivo');
  assert.match(p, /Ožujsko 0,50 l: sidrena 3,80 € → cijena 3,80 €/);
});

test('ponuda: kategorije i ponuda dana sa sidrenom cijenom', async () => {
  const o = await pitaj('Što nudite?');
  assert.match(o, /Topli napici/); assert.match(o, /Sladoled/);
  assert.match(o, /sidrena 3,50 € → cijena 3,50 €/);
});

test('sastav pića uz napomenu o alergenima', async () => {
  const o = await pitaj('Od čega se sastoji Aperol Spritz?');
  assert.match(o, /APEROL/i);
  assert.match(o, /osoblj/);
});

test('prognoza, novosti, kartica, djeca, pušenje, rezervacije, adresa', async () => {
  assert.match(await pitaj('Prognoza za danas'), /3 °C/);
  assert.match(await pitaj('Što je novo?'), /bend/);
  assert.match(await pitaj('Kartica vjernosti'), /50 bodova/);
  assert.match(await pitaj('Mogu li doći s djecom?'), /kutić/);
  assert.match(await pitaj('Smije li se pušiti na terasi?'), /nepušački/);
  assert.match(await pitaj('Želim rezervirati stol'), WA);
  assert.match(await pitaj('Gdje se nalazite?'), /Mihanovića 3/);
});

test('nepoznato pitanje ide na WhatsApp s tekstom pitanja', async () => {
  const o = await pitaj('Primate li bonove (Sodexo)?');
  assert.match(o, WA);
  const url = o.match(/\((https:\/\/wa\.me\/[^\s)]+)\)/)[1];
  assert.match(decodeURIComponent(url.split('?text=')[1]), /Primate li bonove \(Sodexo\)\?/);
});

test('plaćanje karticom nije kartica vjernosti', async () => {
  for (const q of ['Može li se platiti karticom?', 'Primate li kartice?', 'Mogu li platiti mobitelom?']) {
    const o = await pitaj(q);
    assert.match(o, /gotovinom, karticom i mobitelom/, q);
    assert.doesNotMatch(o, /bodova/, q);
  }
  assert.match(await pitaj('Kartica vjernosti'), /50 bodova/);
});

test('parking i psi', async () => {
  assert.match(await pitaj('Imate li parking?'), /besplatan parking/);
  for (const q of ['Smiju li psi?', 'Mogu li doći sa psom?', 'Jeste li pet friendly?'])
    assert.match(await pitaj(q), /unutra i na terasi/, q);
  assert.match(await pitaj('pet kava'), /cijena/);
});

test('topla čokolada nije cijeli popis toplih napitaka; hrana nudi kolače', async () => {
  const o = await pitaj('Imate li toplu čokoladu?');
  assert.match(o, /Vruća čokolada/); assert.doesNotMatch(o, /Espresso kava/);
  assert.match(await pitaj('Imate li nešto za jesti?'), /Kroasan punjeni: sidrena 1,70 € → cijena 1,70 €/);
});

test('nove cijene vrijede od 30.12.2026., sidrena ostaje stara', async () => {
  try {
    sada = '2026-12-29T22:59:00Z';
    assert.match(await pitaj('Koliko košta espresso?'), /Espresso kava: sidrena 1,80 € → cijena 1,80 €/);
    sada = '2026-12-29T23:01:00Z';
    assert.match(await pitaj('Koliko košta espresso?'), /Espresso kava: sidrena 1,80 € → cijena 2,00 €/);
  } finally { sada = '2026-12-26T12:00:00Z'; }
});

test('svaka nova cijena pogađa artikl u cjeniku', () => {
  const mapa = m => new Map(m.flatMap(k => k[3].map(x => [x[0] + '|' + x[1], x])));
  const stare = mapa(agent.loadMeni(Date.parse('2026-12-29T12:00:00Z'))), nove = mapa(agent.loadMeni(Date.parse('2026-12-30T12:00:00Z')));
  const promjene = [...nove].filter(([k, x]) => x[2] !== stare.get(k)[2]);
  assert.equal(promjene.length, 42);
  for (const [k, x] of promjene) assert.equal(x[3], stare.get(k)[3] || stare.get(k)[2], k);
});

test('novo radno vrijeme od 1.1.2027. u chatu i na webu', async () => {
  const skripta = async () => (await fetch(base + '/agent-nomad.js')).text();
  try {
    sada = '2026-12-31T22:59:00Z';
    assert.match(await pitaj('Do koliko radite?'), /22:00[\s\S]*Od 1\.1\.2027/);
    assert.doesNotMatch(await skripta(), /Ponedjeljak: zatvoreno/);
    sada = '2026-12-31T23:01:00Z';
    const o = await pitaj('Do koliko radite?');
    assert.match(o, /utorak–subota 07:30–21:00/); assert.doesNotMatch(o, /22:00/);
    assert.match(await skripta(), /Ponedjeljak: zatvoreno/);
    new (require('node:vm').Script)(await skripta());
  } finally { sada = '2026-12-26T12:00:00Z'; }
});
