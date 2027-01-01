// Događanja iz javnog Google kalendara „Događanja za goste” (bez ključa). Glavni, privatni kalendar se NE čita.
'use strict';
const KALENDAR = process.env.DOGADANJA_ICS ||
  'https://calendar.google.com/calendar/ical/abdae60692d1a1836aad91aa57c807147626190aab2da022b85402dded42c32d%40group.calendar.google.com/public/basic.ics';
const ZONA = 'Europe/Zagreb', DAN = 864e5;
const cisto = s => String(s || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// zagrebački datum i sat trenutka t
function zg(t) {
  const o = {};
  new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(t)).forEach(p => { o[p.type] = p.value; });
  return { dan: `${o.year}-${o.month}-${o.day}`, sat: `${+o.hour}:${o.minute}`, min: +o.hour * 60 + +o.minute };
}
const danUtc = d => Date.parse(d + 'T00:00:00Z');
const pomak = (d, n) => new Date(danUtc(d) + n * DAN).toISOString().slice(0, 10);
const uTjednu = d => new Date(danUtc(d)).getUTCDay();

function vrijednost(ime, v) {
  const m = v.match(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z?))?$/);
  if (!m) return null;
  const dan = `${m[1]}-${m[2]}-${m[3]}`;
  if (!m[4]) return { dan, cijeli: true };
  if (m[7]) return zg(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]));
  return { dan, sat: `${+m[4]}:${m[5]}`, min: +m[4] * 60 + +m[5] }; // TZID: kalendar je u zagrebačkoj zoni
}
const tekst = s => s.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

function citajIcs(ics) {
  const out = [];
  for (const blok of String(ics).replace(/\r?\n[ \t]/g, '').split('BEGIN:VEVENT').slice(1)) {
    const e = {};
    for (const l of blok.split('END:VEVENT')[0].split(/\r?\n/)) {
      const m = l.match(/^([A-Z-]+)(;[^:]*)?:(.*)$/);
      if (m && !(m[1] in e)) e[m[1]] = m[3];
    }
    const od = e.DTSTART && vrijednost('od', e.DTSTART);
    if (!od || !e.SUMMARY || e.STATUS === 'CANCELLED') continue;
    const kraj = (e.DTEND && vrijednost('do', e.DTEND)) || od;
    out.push({ naziv: tekst(e.SUMMARY), opis: tekst(e.DESCRIPTION || ''), mjesto: tekst(e.LOCATION || ''), od,
      // cjelodnevni završetak je u ICS-u dan poslije
      kraj: kraj.cijeli ? { dan: kraj.dan > od.dan ? pomak(kraj.dan, -1) : od.dan, min: 1440 } : kraj });
  }
  return out.sort((a, b) => (a.od.dan + String(a.od.min || 0).padStart(4, '0')).localeCompare(b.od.dan + String(b.od.min || 0).padStart(4, '0')));
}

let kes = { at: 0, list: null };
// null = kalendar se ne može dohvatiti
async function dohvati(fetchImpl, sada = Date.now()) {
  if (sada - kes.at < 10 * 60e3) return kes.list;
  try {
    const r = await fetchImpl(KALENDAR, { signal: AbortSignal.timeout(6000) });
    const t = await r.text();
    if (!r.ok || !t.includes('BEGIN:VCALENDAR')) throw new Error('HTTP ' + r.status);
    kes = { at: sada, list: citajIcs(t) };
  } catch (e) { console.error('agent: kalendar', e.message); kes.at = sada - 8 * 60e3; } // ponovi za 2 min, do tada stari popis
  return kes.list;
}

const DANI = ['ned', 'pon', 'uto', 'sri', 'čet', 'pet', 'sub'];
const DAN_RE = [/\bnedjelj/, /\bponedjelj/, /\butor/, /\bsrijed/, /\bcetvrt/, /\bpet(ak|ka|kom)\b/, /\bsubot/];
const MJESECI = ['sijec', 'veljac', 'ozuj', 'travn', 'svibn', 'lipn', 'srpn', 'kolovoz', 'rujn', 'listopad', 'studen', 'prosin'];
const VRSTE = [[/koncert|svira|glazb/, /koncert|glazb|svirk/], [/\bkin[ou]|film/, /\bkin[oau]\b|film/], [/predstav|kazalist|teatar/, /kazalis|teatar/], [/izlozb/, /izlozb/],
  [/radionic/, /radionic/], [/stand ?up/, /stand up/], [/kajkavsk/, /kajkavsk/], [/slikovnic/, /slikovnic/], [/\bdjec|dijete/, /djec|slikovnic|animiran|vrtic/]];

// Razdoblje iz pitanja: [od, do, opis] ili null
function razdoblje(p, danas) {
  if (/prekosutra/.test(p)) return [pomak(danas, 2), pomak(danas, 2), 'prekosutra'];
  if (/\bsutra/.test(p)) return [pomak(danas, 1), pomak(danas, 1), 'sutra'];
  if (/\bdanas|veceras|nocas/.test(p)) return [danas, danas, 'danas'];
  const d = p.match(/\b([0-3]?\d) (1[0-2]|0?[1-9])\b(?! h| sat)/);
  if (d && +d[1] >= 1 && +d[1] <= 31) {
    const k = g => `${g}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}`, g = +danas.slice(0, 4), x = k(g) < danas ? k(g + 1) : k(g);
    return [x, x, `${+d[1]}.${+d[2]}.`];
  }
  const t = uTjednu(danas);
  if (/vikend/.test(p) && !/kajkavsk/.test(p)) { const s = t === 0 ? danas : pomak(danas, 6 - t); return [s, t === 0 ? danas : pomak(s, 1), 'za vikend']; }
  const w = DAN_RE.findIndex(r => r.test(p));
  if (w > -1) { const x = pomak(danas, (w - t + 7) % 7); return [x, x, `${DANI[w]} ${+x.slice(8)}.${+x.slice(5, 7)}.`]; }
  if (/tjed/.test(p)) return [danas, pomak(danas, 7), 'u idućih 7 dana'];
  const m = MJESECI.findIndex(x => p.includes(x));
  if (m > -1) { const g = +danas.slice(0, 4) + (m + 1 < +danas.slice(5, 7) ? 1 : 0), x = `${g}-${String(m + 1).padStart(2, '0')}`; return [x + '-01', x + '-31', 'taj mjesec']; }
  return null;
}

function red(e) {
  const d = e.od.dan, mjesto = e.mjesto.replace(/,?\s*Novi Marof/i, '').trim();
  const opis = e.opis.replace(/\s*Kraj je okviran\.?/i, '').slice(0, 160).trim();
  return `• ${DANI[uTjednu(d)]} ${+d.slice(8)}.${+d.slice(5, 7)}.${e.od.sat ? ' u ' + e.od.sat : ''} – **${e.naziv}**${mjesto ? ` (${mjesto})` : ''}${opis ? '\n' + opis : ''}`;
}

const buduca = (list, sada) => { const n = zg(sada); return list.filter(e => e.kraj.dan > n.dan || (e.kraj.dan === n.dan && e.kraj.min > n.min)); };
function popis(l, max = 5) { return l.slice(0, max).map(red).join('\n') + (l.length > max ? `\n… i još ${l.length - max}. Pitaj za određeni dan, npr. „što ima u subotu”.` : ''); }

function odgovorDogadanja(pitanje, list, sada, facebook) {
  const p = cisto(pitanje), vise = `Sve novosti pratite na Facebooku: ${facebook}`;
  if (!list) return `Program događanja trenutno ne mogu dohvatiti.\n${vise}`;
  const sve = buduca(list, sada);
  if (!sve.length) return `Trenutno nemam najavljenih događanja u kulturnom centru.\n${vise}`;
  const r = razdoblje(p, zg(sada).dan), v = VRSTE.filter(([q]) => q.test(p));
  const l = sve.filter(e => (!r || (e.od.dan <= r[1] && e.kraj.dan >= r[0])) && v.every(([, t]) => t.test(cisto(e.naziv + ' ' + e.opis))));
  if (l.length) return `Događanja${r ? ' ' + r[2] : ' koja slijede'}:\n${popis(l)}`;
  return `Za to nemam ništa u programu${r ? ' (' + r[2] + ')' : ''}. Prvo što slijedi:\n${popis(sve, 3).split('\n… i još')[0]}`;
}
// „kad je Gubec”: traži se po nazivu događanja
function poNazivu(pitanje, list, sada) {
  const q = cisto(pitanje).split(' ').filter(w => w.length > 3 && !/^(kada|pocinje|pocetak|danas|sutra|molim|koliko|sati|traje)$/.test(w));
  const l = buduca(list || [], sada).filter(e => { const n = cisto(e.naziv).split(' '); return q.some(w => n.some(x => x.length > 3 && x.slice(0, 5) === w.slice(0, 5))); });
  return l.length ? popis(l, 3).split('\n… i još')[0] : '';
}
const JE_DOGADANJE = /dogada|koncert|predstav|kazalist|teatar|\bkin[oua]\b|\bfilm|izlozb|radionic|stand ?up|kajkavsk|slikovnic|ulaznic|veceras|\bsvira|\bprogram|kultur|\bcent(ar|ru|ra)\b|(sto|sta|cega) (ima|se dogada|je) (danas|sutra|prekosutra|za vikend|ovaj|u (ponedj|utor|srijed|cetvrt|petak|subot|nedjelj))/;

// Kalendar se dohvaća samo kad pitanje ima veze s događanjima
const treba = q => { const p = cisto(q); return JE_DOGADANJE.test(p) || /\bkada?\b|pocinje|pocetak|\bnovo\b|novost|akcij|vikend/.test(p); };

module.exports = { treba, citajIcs, dohvati, odgovorDogadanja, poNazivu, popis, buduca, JE_DOGADANJE };
