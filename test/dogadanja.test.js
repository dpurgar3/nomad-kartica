'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../agent/dogadanja');
const { odgovori } = require('../agent/odgovori');
const podaci = { telefon: '+385 91 934 5741', facebook: 'https://facebook.com/nomadcaffebar', radno_vrijeme: 'RADNO', adresa: 'ADRESA', parking: 'PARKING' };
const ev = (od, kraj, naziv, opis, mjesto = 'Novi Marof', jos = '') => `BEGIN:VEVENT\r\nDTSTART${od}\r\nDTEND${kraj}\r\nSUMMARY:${naziv}\r\nDESCRIPTION:${opis}\r\nLOCATION:${mjesto}\r\n${jos}END:VEVENT\r\n`;
const ICS = 'BEGIN:VCALENDAR\r\n' +
  ev(':20270123T180000Z', ':20270123T190000Z', 'Kvartet Gubec uz pratnju pijanista Darka Berovića – cjeloveč\r\n ernji koncert', 'Ulaznica 15\\,00 €. Kraj je okviran.') +
  ev(':20270120T180000Z', ':20270120T190000Z', 'Nosila je rubac črleni – projekcija filma', 'Ulaz slobodan. Kraj je okviran.') +
  ev(':20270119T073000Z', ':20270119T083000Z', 'Štefekovi jadi – čitanje slikovnice', 'Kraj je okviran.', 'Mala dvorana\\, Novi Marof') +
  ev(';VALUE=DATE:20270210', ';VALUE=DATE:20270211', 'Dan otvorenih vrata', '') +
  ev(':20261212T160000Z', ':20261212T170000Z', 'Stara predstava', '') +
  ev(':20270121T180000Z', ':20270121T190000Z', 'Otkazano', '', '', 'STATUS:CANCELLED\r\n') + 'END:VCALENDAR\r\n';
const list = D.citajIcs(ICS);
const pitaj = (q, sada = '2027-01-19T05:00:00Z', dogadanja = list) => odgovori(q, { podaci, dogadanja, sada: Date.parse(sada), meni: [['Kava', '', '', [['Espresso', '', '1,70', '1,70']]]] });

test('kalendar: lokalno vrijeme, prelomljeni redak, otkazano se preskače', () => {
  assert.equal(list.length, 5);
  const g = list.find(e => /Gubec/.test(e.naziv));
  assert.deepEqual([g.od.dan, g.od.sat], ['2027-01-23', '19:00']);
  assert.match(g.naziv, /cjelovečernji koncert/);
});
test('pitanja o događanjima', () => {
  assert.match(pitaj('Što ima danas u kulturnom centru?'), /danas:\n• uto 19\.1\. u 8:30 – \*\*Štefekovi jadi.*\(Mala dvorana\)/);
  assert.match(pitaj('kad je koncert'), /sub 23\.1\. u 19:00 – \*\*Kvartet Gubec.*\nUlaznica 15,00 €\.$/);
  assert.match(pitaj('ima li kakav film u kinu'), /rubac/);
  const v = pitaj('što ima za vikend u centru');
  assert.match(v, /Gubec/); assert.doesNotMatch(v, /rubac|Dan otvorenih/);
  assert.match(pitaj('kad nastupa Gubec'), /23\.1\. u 19:00/);
  assert.match(pitaj('Događanja 20.1.'), /20\.1\.:\n.*rubac/);
  assert.match(pitaj('događanja u veljači'), /10\.2\. – \*\*Dan otvorenih vrata/);
  assert.match(pitaj('događanja sutra'), /rubac/);
  assert.match(pitaj('koncert sutra'), /nemam ništa.*sutra.*slijedi/s);
  assert.match(pitaj('Što je novo?'), /Uskoro u kulturnom centru/);
});
test('prošla događanja se ne spominju, a prazan i nedostupan kalendar imaju jasan odgovor', () => {
  for (const q of ['Događanja u centru', 'predstava']) assert.doesNotMatch(pitaj(q), /Stara predstava/);
  assert.doesNotMatch(pitaj('događanja', '2027-01-19T09:00:00Z'), /Štefekovi/);
  assert.match(pitaj('koncert', '2028-01-01T00:00:00Z'), /nemam najavljenih/);
  assert.match(pitaj('koncert', undefined, null), /ne mogu dohvatiti/);
});
test('ostala pitanja rade kao prije', () => {
  assert.match(pitaj('Radno vrijeme'), /^RADNO/);
  assert.match(pitaj('Gdje je kulturni centar?'), /ADRESA/);
  assert.match(pitaj('ima li parking kod kulturnog centra'), /PARKING/);
  assert.match(pitaj('Cijene kave'), /Espresso/);
  assert.equal(D.treba('Cijene kave'), false);
});
