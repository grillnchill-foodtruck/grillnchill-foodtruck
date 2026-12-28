#!/usr/bin/env node
/* Der Standort des Trucks steht an mehreren Stellen fest im Code: als Rückfall
   in Kasse, /liefergebiet und /firmen, für Touren und Ankunftszeiten und als
   Startpunkt der Karte. Alle müssen gleich TRUCK in seiten-bauen.js sein, sonst
   rechnet die Kasse bei einem Ausfall der Adresssuche mit falschen Zonen.
   Aufruf: node werkzeug/standort-test.js */
const fs = require('fs');
const path = require('path');
const W = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(W, f), 'utf8');
const SK = require('../speisekarte.js');
const L = require('../netlify/functions/lib/lieferung');
let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || !info ? '' : '\n   ' + info)); if (!b) fehler++; };
const punkt = (s, rx) => { const m = s.match(rx); return m ? { lat: +m[1], lng: +m[2] } : { lat: NaN, lng: NaN }; };

const bauen = lies('werkzeug/seiten-bauen.js');
const SOLL = punkt(bauen, /const TRUCK = \{ lat: ([\d.]+), lon: ([\d.]+) \}/);
ok('seiten-bauen.js: Standort lesbar', SOLL.lat > 51.9 && SOLL.lng > 8.4);

const STELLEN = {
  'Kasse (index.html, LOCATIONS)': punkt(lies('index.html'), /id: 'brackwede',[\s\S]*?lat: ([\d.]+),\s*lon: ([\d.]+),/),
  '/liefergebiet (Rückfall)': punkt(lies('liefergebiet.html'), /TRUCK_FALLBACK = \{ lat: ([\d.]+), lon: ([\d.]+) \}/),
  '/firmen (Rückfall)': punkt(lies('firmen.html'), /TRUCK_FALLBACK = \{ lat: ([\d.]+), lon: ([\d.]+) \}/),
  'Touren und Ankunft (lib/lieferung.js)': L.TRUCK,
  'Karte (karte.js, Startpunkt)': punkt(lies('karte.js'), /var st = \{ lat: ([\d.]+), lng: ([\d.]+), z: \d+ \}/),
};
for (const [name, p] of Object.entries(STELLEN)) {
  ok(name + ' gleich seiten-bauen.js', p.lat === SOLL.lat && p.lng === SOLL.lng,
    p.lat + ' / ' + p.lng + ', ' + Math.round(L.km(p, SOLL) * 1000) + ' m daneben');
}

/* Mit jedem Rückfallpunkt muss dieselbe Zone herauskommen, die /liefergebiet nennt */
const mitte = Object.fromEntries([...bauen.matchAll(/\{ name: '([^']+)', lat: ([\d.]+), lon: ([\d.]+)/g)].map((m) => [m[1], { lat: +m[2], lng: +m[3] }]));
const zonen = [...lies('liefergebiet.html').matchAll(/<ul class="orte"[^>]*>([\s\S]*?)<\/ul>/g)]
  .map((m) => [...m[1].matchAll(/<li>([^<]+?) <span>/g)].map((x) => x[1]));
const zone = (km) => (km > SK.MAX_DELIVERY_KM ? -1 : SK.DELIVERY_ZONES.findIndex((z) => km <= z.maxKm));
ok('/liefergebiet nennt alle Orte aus seiten-bauen.js', zonen.flat().length > 11 && zonen.flat().every((o) => mitte[o]));
for (const [name, p] of Object.entries(STELLEN).slice(0, 3)) {
  const anders = zonen.flatMap((orte, i) => orte.filter((o) => zone(L.km(p, mitte[o])) !== i));
  ok(name + ': alle Orte in der genannten Zone', !anders.length, 'andere Zone: ' + anders.join(', '));
}

console.log('\n' + (fehler ? n - fehler + ' von ' + n + ' grün, ' + fehler + ' FEHLER' : '✅ Alle ' + n + ' Prüfungen grün'));
process.exit(fehler ? 1 : 0);
