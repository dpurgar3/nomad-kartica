// Agent NOMAd – besplatni odgovori iz naših podataka (bez AI-ja, bez ključeva).
// Što agent ne zna, šalje na WhatsApp s već upisanim pitanjem.
'use strict';
const D = require('./dogadanja');

const cisto = s => String(s || '').toLowerCase().replace(/đ/g, 'd').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

const PRAZNE = new Set(('koliko kosta kostaju cijena cijene cijenu cijenik cjenik posto sto sta koja koji koje kakva kakve kakav imate ima nudite ponuda ponudu ' +
  'vas vam kod molim mogu moze danas dobar dan bok pozdrav cega sastoji sastoje sastav sastojci unutra jedan jedna jedno vase vasa ' +
  'sam bih htio htjela zanima ste smo ali ili').split(' '));

const korijen = w => w.slice(0, Math.min(5, Math.max(3, w.length - 1)));
const rijeci = s => cisto(s).split(' ').filter(w => w.length >= 3 && !/^\d+$/.test(w));
const upit = q => rijeci(q).filter(w => !PRAZNE.has(w));
// koliko se riječi iz pitanja nalazi u nazivu
function poklapanje(q, naziv) {
  const n = rijeci(naziv);
  return q.filter(w => n.some(x => x.startsWith(korijen(w)) || w.startsWith(korijen(x)))).length;
}

function waLink(broj, pitanje) {
  const t = encodeURIComponent(`Pozdrav NOMAd! ${pitanje || ''}`.trim()).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `https://wa.me/${String(broj || '').replace(/\D/g, '')}?text=${t}`;
}

// Sidrena cijena uvijek ide ispred trenutne (NN 101/2026)
const redak = ([naziv, kol, cijena, sidrena]) => `- ${naziv}${kol ? ' ' + kol : ''}: sidrena ${sidrena || cijena} € → cijena ${cijena} €`;

function cijene(pitanje, meni) {
  const q = upit(pitanje);
  if (!q.length) return '';
  let najStavke = 0, najKat = 0, stavke = [], kategorije = [];
  for (const [kat, , , st] of meni) {
    const k = poklapanje(q, kat.replace(/^(Topli|Domaće|Prirodni|Mješana) /, ''));
    if (k > najKat) { najKat = k; kategorije = []; }
    if (k && k === najKat) kategorije.push([kat, st]);
    for (const s of st) {
      const b = poklapanje(q, s[0]);
      if (b > najStavke) { najStavke = b; stavke = []; }
      if (b && b === najStavke) stavke.push(s);
    }
  }
  if (najKat && najKat >= najStavke) return kategorije.map(([kat, st]) => `**${kat}**\n${st.map(redak).join('\n')}`).join('\n\n');
  if (!najStavke) return '';
  return stavke.slice(0, 15).map(redak).join('\n') + (stavke.length > 15 ? '\n… i još. Napiši točniji naziv.' : '');
}

function sastav(pitanje, normativi) {
  const q = upit(pitanje).filter(w => !/^(alergen|gluten|laktoz)/.test(w));
  if (!q.length) return '';
  let naj = 0, nadeni = [];
  for (const l of String(normativi || '').split('\n')) {
    const naziv = l.split(':')[0];
    const b = poklapanje(q, naziv);
    if (b > naj) { naj = b; nadeni = []; }
    if (b && b === naj) nadeni.push(l);
  }
  return nadeni.slice(0, 4).join('\n');
}

function odgovori(pitanje, { podaci = {}, meni = [], normativi = '', prognoza = '', objave = [], obavijesti = [], dogadanja = null, sada = Date.now() }) {
  const p = cisto(pitanje);
  const ima = re => re.test(p);
  const wa = `[💬 Pošalji na WhatsApp](${waLink(podaci.telefon, pitanje)})`;
  const neznam = `Na to ne znam sam odgovoriti, kauboju. 🤠 Pošalji pitanje nama:\n${wa}\nili nazovi ${podaci.telefon}.`;
  const najave = obavijesti.map(o => `📣 ${o.tekst}`).join('\n');

  if (ima(/\bbon(ov|ovi|ove)?\b|sodexo|edenred/)) return neznam;
  if ((ima(/\b(plac|plat)/) && ima(/kartic|gotov|mobitel|\bpay\b|kako/)) || ima(/gotovin|primate .*kartic|karticno|apple pay|google pay/))
    return podaci.placanje || neznam;
  if (ima(/parking|parkir/)) return podaci.parking || neznam;
  if (ima(/\b(pas|psa|psi|pse|psom|psima)\b|psic|ljubim|pet friendly/)) return podaci.psi || neznam;

  if (D.JE_DOGADANJE.test(p) && !ima(/\bgdje\b|adres|kako doci|radno vrijeme|\bradite|domjenak|catering|proslav/))
    return [najave, D.odgovorDogadanja(pitanje, dogadanja, sada, podaci.facebook)].filter(Boolean).join('\n\n');
  if (ima(/sastoj|sastav|unutra|od cega|alergen|gluten|laktoz/)) {
    const s = sastav(pitanje, normativi);
    return s ? `${s}\n\nZa alergene i posebnu prehranu obavezno provjerite s osobljem.` : neznam;
  }
  if (ima(/rezerv|proslav|rodendan|narudz|naruc|catering|domjenak/))
    return `Rezervacije, proslave i veće narudžbe dogovaramo osobno:\n${wa}\nili nazovi ${podaci.telefon}.`;
  if (ima(/kartic|\bbodov|vjernost|nagrad/)) return podaci.kartica_vjernosti || neznam;
  if (ima(/maloljet/)) return 'Alkohol ne poslužujemo osobama mlađim od 18 godina.';
  if (ima(/djec|dijete|\bbeb|igrack/)) return 'Naravno! Imamo kutić za djecu sa slikovnicama i igračkama te prostor za presvlačenje beba.';
  if (ima(/\bpusi|\bpuse|pusen|pusac|cigar|duhan/)) return 'NOMAd je potpuno nepušački, i unutra i na terasi.';
  if (ima(/wi ?fi|internet|lozink/)) return 'Wi-Fi je besplatan za goste, a lozinku daje osoblje.';
  if (ima(/invalid|\bramp|kolica/)) return 'Imamo rampe i toalet prilagođen osobama s invaliditetom.';
  if (ima(/teras/)) return 'Imamo prostranu terasu u zoni bez prometa, a park je odmah ispod kafića.';
  if (ima(/\bgdje\b|adres|lokacij|kako doci/)) return `Nalazimo se na adresi ${podaci.adresa}.`;
  if (ima(/telefon|kontakt|mail|nazvati|broj mobitela/)) return `Telefon: ${podaci.telefon}\nE-mail: ${podaci.email}\n${wa}`;
  if (ima(/prognoz|\bkisa|snijeg|temperatur|stupnj|kakvo (je )?(danas )?vrijeme/))
    return prognoza ? `Vrijeme u Novom Marofu:\n${prognoza}` : 'Prognoza trenutno nije dostupna.';
  if (ima(/radno|radite|\brade\b|otvor|zatvar|zatvor|do koliko|od koliko|nedjelj|blagdan|praznik/))
    return [podaci.radno_vrijeme, najave, ima(/blagdan|praznik/) ? `Za blagdane provjerite:\n${wa}` : ''].filter(Boolean).join('\n\n');
  if (ima(/\bnovo\b|novost|akcij|vikend|happy/)) {
    const fb = objave.slice(0, 3).map(o => `[${o.datum}] ${o.tekst.slice(0, 200)}`).join('\n\n');
    const sl = D.buduca(dogadanja || [], sada);
    return [najave, sl.length ? `Uskoro u kulturnom centru:\n${D.popis(sl, 3).split('\n… i još')[0]}` : '', fb, `Sve novosti pratite na Facebooku: ${podaci.facebook}`].filter(Boolean).join('\n\n');
  }

  if (ima(/\bkada?\b|pocinje|pocetak/)) { const n = D.poNazivu(pitanje, dogadanja, sada); if (n) return n; }
  const c = cijene(ima(/\bjesti\b|pojesti|\bhran/) ? 'pecivo kolači' : pitanje, meni);
  if (c) return c;
  if (ima(/nudite|ponud|cjenik|\bmeni\b|jelovnik|cijen/))
    return [`Imamo: ${meni.map(m => m[0]).join(', ')}.`,
      podaci.ponuda_dana ? `Ponuda dana: ${podaci.ponuda_dana}` : '',
      'Pitajte me za cijenu, npr. „kava” ili „pivo”.'].filter(Boolean).join('\n\n');

  if (ima(/hvala/)) return 'Nema na čemu! Vidimo se u NOMAd-u. 🤠';
  if (ima(/^(bok|pozdrav|dobar dan|dobro jutro|dobra vecer|hej|cao|zdravo)\b/))
    return 'Bok! 🤠 Pitaj me za cijene, radno vrijeme, novosti ili prognozu.';
  return neznam;
}

module.exports = { odgovori, waLink };
