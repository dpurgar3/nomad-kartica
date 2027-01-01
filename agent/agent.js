// Agent NOMAd – besplatni chat za web nomadinfo.space (bez AI-ja i bez ključeva)
// Rute: GET /agent-nomad.js (widget), GET /agent/ping, POST /agent/chat, GET /agent/fb-test
// Odgovori: agent/odgovori.js (cjenik, normativi, prognoza, obavijesti); ostalo ide na WhatsApp.
// Varijable okruženja (Render -> Environment):
//   FB_PAGE_TOKEN      (neobavezno – token Facebook stranice za čitanje objava)
//   FB_PAGE_ID         (neobavezno, zadano "me")
'use strict';
const fs = require('fs');
const path = require('path');
const express = require('express');
const { odgovori } = require('./odgovori');
const dogadanja = require('./dogadanja');

const ALLOWED = [/^https:\/\/(www\.)?nomadinfo\.space$/, /^https:\/\/[a-z0-9-]+\.netlify\.app$/, /^http:\/\/localhost(:\d+)?$/,
  /^https:\/\/nomad-kartica\.onrender\.com$/];

// ---------- Podaci ----------
const zgDatum = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(new Date(now));
function loadPodaci(now = Date.now()) {
  try { const p = JSON.parse(fs.readFileSync(path.join(__dirname, 'podaci.json'), 'utf8')); delete p._upute;
    const n = p.radno_vrijeme_novo; delete p.radno_vrijeme_novo;
    if (n) p.radno_vrijeme = zgDatum(now) >= n.od ? n.tekst : p.radno_vrijeme + '\n' + n.najava;
    return p; }
  catch (e) { console.error('agent: podaci.json', e.message); return {}; }
}
// Novo radno vrijeme na nomadinfo.space od 1.1.2027.: odjeljak Kontakt i podaci za Google. Ako stranica već ima novo vrijeme, ne radi ništa.
const VRIJEME_SKRIPTA = `
;(function () {
  function dan(d, o) { return { '@type': 'OpeningHoursSpecification', dayOfWeek: d, opens: o, closes: '21:00' }; }
  function obidi(o) {
    if (!o || typeof o !== 'object') return false;
    var p = false;
    if (o.openingHoursSpecification) { o.openingHoursSpecification = [dan(['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], '07:30'), dan(['Sunday', 'PublicHolidays'], '08:00')]; p = true; }
    if (o.openingHours) { o.openingHours = ['Tu-Sa 07:30-21:00', 'Su 08:00-21:00']; p = true; }
    Object.keys(o).forEach(function (k) { if (k !== 'openingHoursSpecification' && obidi(o[k])) p = true; });
    return p;
  }
  function zamijeni() {
    document.querySelectorAll('small').forEach(function (s) {
      var p = s.parentNode;
      if (!/radno vrijeme/i.test(s.textContent) || !/22:00/.test(p.textContent)) return;
      while (s.nextSibling) p.removeChild(s.nextSibling);
      s.textContent = 'Radno vrijeme';
      ['Utorak–subota: 07:30–21:00', 'Nedjelja i blagdani: 08:00–21:00', 'Ponedjeljak: zatvoreno'].forEach(function (t, i) {
        if (i) p.appendChild(document.createElement('br'));
        p.appendChild(document.createTextNode(t));
      });
    });
    document.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
      try { var j = JSON.parse(s.textContent); if (obidi(j)) s.textContent = JSON.stringify(j); } catch (e) {}
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', zamijeni); else zamijeni();
})();
`;
// Traka na vrhu nomadinfo.space: kad počnu vrijediti nove nagrade, zamijeni se samo tekst trake (naslov + opis).
function trakaSkripta(t) {
  const d = JSON.stringify(t).replace(/</g, '\\u003c');
  return `
;(function (t) {
  function zamijeni() {
    document.querySelectorAll('strong').forEach(function (s) {
      if (!/^\\s*NOVO od .*Kartica vjernosti/.test(s.textContent)) return;
      var p = s.parentNode;
      while (s.nextSibling) p.removeChild(s.nextSibling);
      s.textContent = t.naslov; p.appendChild(document.createTextNode(' ' + t.opis));
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', zamijeni); else zamijeni();
})(${d});
`;
}
// Cjenik se čita iz TV menija (public/meni.html) da cijene budu uvijek iste
function loadMeni(now = Date.now()) {
  try {
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'meni.html'), 'utf8');
    const m = html.match(/const MENI = (\[[\s\S]*?\n\]);/);
    const meni = m ? Function('"use strict";return ' + m[1])() : [];
    // nove cijene od zadanog datuma; sidrena ostaje ista
    const od = (html.match(/const NOVE_CIJENE_OD = '([\d-]+)'/) || [])[1], nm = html.match(/const NOVE_CIJENE = (\{[\s\S]*?\n\});/);
    if (!od || !nm || zgDatum(now) < od) return meni;
    const nove = Function('"use strict";return (' + nm[1] + ')')();
    return meni.map(([k, nap, ik, st]) => [k, nap, ik, st.map(([n, kol, c, sid, z]) => (nove[n + '|' + kol] ? [n, kol, nove[n + '|' + kol], sid || c, z] : [n, kol, c, sid, z]))]);
  } catch (e) { console.error('agent: cjenik', e.message); return []; }
}

// ---------- Normativi (sastav pića i jela) iz aplikacije Inventura ----------
function cistiNaziv(n) {
  return String(n || '')
    .replace(/\bzadu[žz]n\w*\b/gi, '')
    .replace(/\s+\d+\/\d+\s*l\.?/gi, '')
    .replace(/\s+(kg|lit|l\.|ml\.|kom)\s*$/i, '')
    .replace(/\s{2,}/g, ' ').trim();
}
function kolicina(q, unit) {
  const n = Number(q);
  if (!Number.isFinite(n)) return '';
  const r = x => String(x >= 1 ? Math.round(x * 10) / 10 : Number(x.toPrecision(2))).replace('.', ',');
  if (unit === 'kg') return r(n * 1000) + ' g';
  if (unit === 'l') return r(n * 1000) + ' ml';
  if (unit === 'dl') return r(n * 100) + ' ml';
  if (unit === 'porcija') return r(n) + ' porcija';
  return r(n) + ' ' + unit;
}
let norm = { at: 0, text: '' };
function loadNormativi(db) {
  if (Date.now() - norm.at < 10 * 60e3 && norm.text) return norm.text;
  let list = [];
  try {
    if (db) {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zagreb' }).format(new Date());
      const recs = db.prepare('SELECT id, name FROM recipes WHERE active=1 ORDER BY name').all();
      const ver = db.prepare('SELECT id FROM recipe_versions WHERE recipe_id=? AND valid_from<=? ORDER BY valid_from DESC, version DESC LIMIT 1');
      const lines = db.prepare(`SELECT l.qty_e4, a.name AS a_name, a.unit AS a_unit, r.name AS r_name FROM recipe_lines l
        LEFT JOIN articles a ON a.id=l.article_id LEFT JOIN recipes r ON r.id=l.sub_recipe_id WHERE l.version_id=? ORDER BY l.id`);
      for (const r of recs) {
        const v = ver.get(r.id, today); if (!v) continue;
        list.push({ naziv: r.name, sastojci: lines.all(v.id).map(x => x.a_name
          ? { naziv: x.a_name, kolicina: x.qty_e4 / 1e4, jedinica: x.a_unit }
          : { naziv: x.r_name, kolicina: x.qty_e4 / 1e4, jedinica: 'porcija' }) });
      }
    }
  } catch (e) { console.error('agent: normativi iz baze', e.message); list = []; }
  if (!list.length) {
    try { list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'inventura', 'seed', 'normativi-remaris.json'), 'utf8')).normativi || []; }
    catch (e) { console.error('agent: normativi seed', e.message); }
  }
  norm = { at: Date.now(), text: list.filter(n => !/\(STARI\)/i.test(n.naziv) && (n.sastojci || []).length)
    .map(n => `${n.naziv}: ` + n.sastojci.filter(x => Number(x.kolicina) > 0).map(x => `${cistiNaziv(x.naziv)} ${kolicina(x.kolicina, x.jedinica)}`.trim()).join(', ')).join('\n') };
  return norm.text;
}

// ---------- Vrijeme (Open-Meteo, Novi Marof) ----------
const WMO = { 0: 'vedro', 1: 'pretežno vedro', 2: 'djelomično oblačno', 3: 'oblačno', 45: 'magla', 48: 'magla s injem',
  51: 'slaba rosulja', 53: 'rosulja', 55: 'jaka rosulja', 61: 'slaba kiša', 63: 'kiša', 65: 'jaka kiša', 66: 'ledena kiša',
  67: 'jaka ledena kiša', 71: 'slab snijeg', 73: 'snijeg', 75: 'jak snijeg', 77: 'snježna zrnca', 80: 'pljuskovi',
  81: 'pljuskovi', 82: 'jaki pljuskovi', 85: 'snježni pljuskovi', 86: 'jaki snježni pljuskovi', 95: 'grmljavina',
  96: 'grmljavina s tučom', 99: 'jaka grmljavina s tučom' };
let wx = { at: 0, text: '' };
async function vrijeme(fetchImpl) {
  if (Date.now() - wx.at < 30 * 60e3 && wx.text) return wx.text;
  try {
    const u = 'https://api.open-meteo.com/v1/forecast?latitude=46.1667&longitude=16.3333&timezone=Europe%2FZagreb&forecast_days=3' +
      '&current=temperature_2m,weather_code,wind_speed_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max';
    const r = await fetchImpl(u, { signal: AbortSignal.timeout(6000) });
    const j = await r.json();
    const c = j.current, d = j.daily;
    const dani = d.time.map((t, i) => `${t}: ${WMO[d.weather_code[i]] || '—'}, ${Math.round(d.temperature_2m_min[i])}–${Math.round(d.temperature_2m_max[i])} °C, kiša ${d.precipitation_probability_max[i] ?? 0} %`);
    wx = { at: Date.now(), text: `Sada: ${Math.round(c.temperature_2m)} °C, ${WMO[c.weather_code] || ''}, vjetar ${Math.round(c.wind_speed_10m)} km/h\n` + dani.join('\n') };
  } catch (e) { console.error('agent: vrijeme', e.message); }
  return wx.text;
}

// ---------- Facebook objave ----------
let fb = { at: 0, posts: [] };
async function fbObjave(fetchImpl) {
  const token = process.env.FB_PAGE_TOKEN;
  if (!token) return [];
  if (Date.now() - fb.at < 15 * 60e3) return fb.posts;
  try {
    const since = Math.floor((Date.now() - 90 * 864e5) / 1000);
    const u = `https://graph.facebook.com/v21.0/${process.env.FB_PAGE_ID || 'me'}/posts?fields=message,created_time,permalink_url&limit=25&since=${since}&access_token=${encodeURIComponent(token)}`;
    const j = await (await fetchImpl(u, { signal: AbortSignal.timeout(8000) })).json();
    if (j.error) throw new Error(j.error.message);
    fb = { at: Date.now(), posts: (j.data || []).filter(p => p.message).map(p => ({
      datum: p.created_time.slice(0, 10), tekst: p.message.slice(0, 700), link: p.permalink_url })) };
  } catch (e) { console.error('agent: facebook', e.message); fb.at = Date.now() - 10 * 60e3; }
  return fb.posts;
}

// ---------- Ograničenje: 20 poruka / 10 min po IP ----------
const hits = new Map();
function rate(ip) {
  const now = Date.now(), arr = (hits.get(ip) || []).filter(t => now - t < 10 * 60e3);
  arr.push(now); hits.set(ip, arr);
  return arr.length <= 20;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some(t => now - t < 10 * 60e3)) hits.delete(k); }, 600e3).unref();

function cors(req, res) {
  const o = req.get('Origin');
  if (o && ALLOWED.some(r => r.test(o))) {
    res.set('Access-Control-Allow-Origin', o);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '86400');
    return true;
  }
  return !o;
}

function cleanMessages(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const m of list.slice(-12)) {
    const role = m && (m.role === 'assistant' ? 'assistant' : m.role === 'user' ? 'user' : null);
    const content = m && typeof m.content === 'string' ? m.content.trim().slice(0, 800) : '';
    if (!role || !content) continue;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n' + content;
    else out.push({ role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return null;
  return out;
}

function mount(app, { fetchImpl = globalThis.fetch, sada = Date.now, inventuraDb = null, obavijesti = () => [], kartica = null, traka = null } = {}) {
  const widget = path.join(__dirname, 'widget.js');
  app.get('/agent-nomad.js', (req, res) => {
    res.set('Cache-Control', 'public, max-age=600');
    res.set('Access-Control-Allow-Origin', '*');
    fs.readFile(widget, 'utf8', (err, js) => {
      if (err) return res.status(500).end();
      let t = null;
      try { t = traka && traka(); } catch (e) { console.error('agent: traka', e.message); }
      res.type('application/javascript').send(js + (t ? trakaSkripta(t) : '') + (zgDatum(sada()) >= '2027-01-01' ? VRIJEME_SKRIPTA : ''));
    });
  });
  app.get('/agent/ping', (req, res) => res.json({ ok: true, ai: false, facebook: !!process.env.FB_PAGE_TOKEN }));
  app.get('/agent/fb-test', async (req, res) => {
    if (!process.env.FB_PAGE_TOKEN) return res.json({ ok: false, error: 'FB_PAGE_TOKEN nije postavljen na Renderu.' });
    fb.at = 0; const posts = await fbObjave(fetchImpl);
    res.json({ ok: posts.length > 0, broj: posts.length, posts: posts.slice(0, 5) });
  });
  app.options('/agent/chat', (req, res) => { cors(req, res); res.sendStatus(204); });
  app.post('/agent/chat', express.json({ limit: '40kb' }), async (req, res) => {
    if (!cors(req, res)) return res.status(403).json({ error: 'Nije dopušteno.' });
    if (!rate(req.ip)) return res.status(429).json({ error: 'Puno pitanja zaredom, kauboju! Pričekaj par minuta ili nas nazovi.' });
    const messages = cleanMessages(req.body && req.body.messages);
    if (!messages) return res.status(400).json({ error: 'Prazna poruka.' });
    try {
      const pitanje = messages[messages.length - 1].content;
      const [prognoza, objave, program] = await Promise.all([vrijeme(fetchImpl), fbObjave(fetchImpl), dogadanja.treba(pitanje) ? dogadanja.dohvati(fetchImpl) : null]);
      let najave = [];
      try { najave = obavijesti(); } catch (e) { console.error('agent: obavijesti', e.message); }
      const podaci = loadPodaci(sada());
      try { if (kartica) podaci.kartica_vjernosti = kartica(); } catch (e) { console.error('agent: kartica', e.message); }
      const reply = odgovori(pitanje, { podaci, meni: loadMeni(sada()),
        normativi: loadNormativi(inventuraDb), prognoza, objave, obavijesti: najave, dogadanja: program, sada: sada() });
      res.json({ reply });
    } catch (e) {
      console.error('agent: odgovor', e.message);
      res.status(502).json({ error: 'Trenutno ne mogu odgovoriti. Nazovi nas na +385 91 934 5741.' });
    }
  });
}

module.exports = { mount, loadMeni, cleanMessages, loadPodaci, loadNormativi };
