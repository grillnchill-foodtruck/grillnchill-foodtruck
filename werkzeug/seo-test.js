#!/usr/bin/env node
/* Hält die Angaben zusammen, die Google und KI-Assistenten lesen: Startseite,
   Unterseiten, JSON-LD, llms.txt, sitemap.xml und Weiterleitungen dürfen sich
   nicht widersprechen. Aufruf: node werkzeug/seo-test.js (nach seiten-bauen.js) */
const fs = require('fs');
const path = require('path');
const W = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(W, f), 'utf8');
let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || !info ? '' : '\n   ' + info)); if (!b) fehler++; };
const text = (x) => x.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;| /g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const daten = (html) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const vomTyp = (html, typ) => daten(html).find((d) => [].concat(d['@type']).includes(typ));

const index = lies('index.html'), llms = lies('llms.txt');
const SEITEN = ['index.html', 'catering.html', 'halal.html', 'liefergebiet.html', 'firmen.html', 'gutscheine.html', 'agb.html'];
const SPRACHEN = ['i18n.js', 'i18n-en.js', 'i18n-tr.js', 'i18n-it.js', 'i18n-es.js', 'i18n-pt.js', 'i18n-fr.js', 'i18n-nl.js'];
const wert = (datei, k) => { const m = lies(datei).match(new RegExp('"' + k.replace('.', '\\.') + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"')); return m ? JSON.parse('"' + m[1] + '"') : ''; };

/* 1. Liefergebiet: Maßstab sind die gerechneten Zonen auf /liefergebiet */
const zonen = [...lies('liefergebiet.html').matchAll(/<ul class="orte"[^>]*>([\s\S]*?)<\/ul>/g)]
  .map((m) => [...m[1].matchAll(/<li>([^<]+?) <span>/g)].map((x) => x[1]));
const orte = zonen.flat();
const fehlt = (s, liste) => liste.filter((o) => !new RegExp('(^|[^\\p{L}])' + o + '($|[^\\p{L}])', 'u').test(s));
ok('/liefergebiet nennt drei Zonen mit Orten', zonen.length === 3 && orte.length >= 12, JSON.stringify(zonen));
for (const f of SPRACHEN) {
  const [a3, z1, z2, z3] = ['faq.a3', 'faq.a8_z1', 'faq.a8_z2', 'faq.a8_z3'].map((k) => wert(f, k));
  ok(f + ': faq.a3 nennt alle Orte', !fehlt(a3, orte).length, 'fehlt: ' + fehlt(a3, orte));
  ok(f + ': Zone 1 und 3 passen zu den gerechneten Orten',
    !fehlt(z3, zonen[2]).length && !zonen[1].concat(zonen[2]).some((o) => !fehlt(z1, [o]).length) && !zonen[0].some((o) => !fehlt(z3, [o]).length), z1 + ' | ' + z3);
  ok(f + ': Zone 2 nennt ihre Orte und Ummeln nicht', !fehlt(z2, zonen[1]).length && fehlt(z2, ['Ummeln']).length === 1, z2);
}
const chips = [...index.matchAll(/<span class="zone-chip">([^<]+)<\/span>/g)].map((m) => m[1]);
ok('Startseite: Ortsliste gleich /liefergebiet', chips.slice().sort().join() === orte.slice().sort().join(), chips.join(', '));
const laden = vomTyp(index, 'Restaurant');
ok('JSON-LD areaServed nennt alle Orte', !orte.filter((o) => !laden.areaServed.includes(o)).length, laden.areaServed.join(', '));
ok('llms.txt nennt alle Orte', !fehlt((llms.match(/^Belieferte Orte: .*$/m) || [''])[0], orte).length);

/* 2. Standort und Bewertung */
const [, tLat, tLon] = lies('werkzeug/seiten-bauen.js').match(/const TRUCK = \{ lat: ([\d.]+), lon: ([\d.]+) \}/).map(Number);
const abstand = (a, b) => Math.hypot((a - tLat) * 111.2, (b - tLon) * 68.5);
ok('JSON-LD-Koordinaten liegen am Truck', abstand(+laden.geo.latitude, +laden.geo.longitude) < 0.15, laden.geo.latitude + ' / ' + laden.geo.longitude);
const [mLat, mLon] = (index.match(/name="geo\.position" content="([^"]+)"/) || ['', ''])[1].split(';').map(Number);
ok('Meta geo.position liegt am Truck', abstand(mLat, mLon) < 0.15, mLat + ' / ' + mLon);
ok('Keine Google-Bewertung als eigenes aggregateRating', !SEITEN.some((s) => /"aggregateRating"/.test(lies(s))));

/* 3. FAQ-Daten gleich sichtbarem Text */
const sichtbar = {
  'index.html': [...index.matchAll(/<span data-i18n="faq\.q(\d+)">([\s\S]*?)<\/span>/g)].map((m) => text(m[2])),
};
for (const s of ['catering.html', 'halal.html', 'liefergebiet.html', 'firmen.html']) {
  sichtbar[s] = [...lies(s).matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>/g)].map((m) => text(m[1]));
}
for (const [s, fragen] of Object.entries(sichtbar)) {
  const faq = vomTyp(lies(s), 'FAQPage');
  const drin = faq ? faq.mainEntity.map((q) => q.name) : [];
  ok(s + ': FAQ-Daten gleich sichtbaren Fragen (' + fragen.length + ')', fragen.length > 0 && fragen.slice().sort().join('|') === drin.slice().sort().join('|'), 'Daten: ' + drin.join(' | '));
}
const alleTexte = text(index.slice(index.indexOf('<body')));
const fremd = (vomTyp(index, 'FAQPage').mainEntity).filter((q) => !alleTexte.includes(q.acceptedAnswer.text.slice(0, 60)));
ok('Startseite: FAQ-Antworten stehen so auf der Seite', !fremd.length, fremd.map((q) => q.name).join(' | '));

/* 4. Verknüpfung der Unterseiten mit dem Laden */
const LADEN = 'https://grillnchill-foodtruck.de/#restaurant';
ok('Startseite: Laden trägt die feste @id', laden['@id'] === LADEN);
ok('catering.html: Anbieter ist der Laden', (vomTyp(lies('catering.html'), 'Service').provider || {})['@id'] === LADEN);
ok('gutscheine.html: Verkäufer ist der Laden', (vomTyp(lies('gutscheine.html'), 'Product').offers.seller || {})['@id'] === LADEN);
for (const s of SEITEN.filter((x) => !['index.html', 'agb.html'].includes(x))) ok(s + ': Brotkrumen vorhanden', !!vomTyp(lies(s), 'BreadcrumbList'));

/* 5. Kopfangaben */
for (const s of SEITEN) {
  const h = lies(s), d = text((h.match(/<meta name="description" content="([^"]*)"/) || ['', ''])[1]);
  ok(s + ': eine H1, Beschreibung bis 160 Zeichen', (h.match(/<h1[\s>]/g) || []).length === 1 && d.length > 50 && d.length <= 160, d.length + ' Zeichen');
}

/* 5b. Rechenbeispiel auf /catering: muss zu den Paketpreisen derselben Seite passen */
const zahl = (s) => +((s.match(/(\d+)(?:&nbsp;|\s)*€/) || [])[1] || NaN);
const pauschalen = [...wert('i18n.js', 'cat.t34').matchAll(/(\d+)(?:&nbsp;|\s)*€/g)].slice(0, 2).map((m) => +m[1]);
const beispiele = ['cat.t14', 'cat.t21'].flatMap((k) => pauschalen.map((p) => 40 * zahl(wert('i18n.js', k)) + p));
for (const f of SPRACHEN) {
  const genannt = [...wert(f, 'cat.t66').matchAll(/\b(\d)[.,](\d{3})(?=&nbsp;€)/g)].map((m) => +(m[1] + m[2]));
  ok(f + ': Beispiel für 40 Personen stimmt (' + beispiele.join(', ') + ')', beispiele.every((b) => b > 0) && genannt.slice().sort().join() === beispiele.slice().sort().join(), 'im Text: ' + genannt.join(', '));
}
ok('catering.html: Titel, Beschreibung und Text sagen „mieten“', ['<title data-i18n="cat.titel">Foodtruck mieten', 'name="description" content="Foodtruck mieten', 'Wie miete ich den Foodtruck?'].every((s) => lies('catering.html').includes(s)));

/* 6. Sitemap und Weiterleitungen */
const urls = [...lies('sitemap.xml').matchAll(/<loc>https:\/\/grillnchill-foodtruck\.de(\/[^<]*)<\/loc>\s*<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)];
ok('Sitemap: jede Adresse hat eine Datei', urls.length === 8 && urls.every((u) => u[1] === '/tr/' || fs.existsSync(path.join(W, u[1] === '/' ? 'index.html' : u[1].slice(1) + '.html'))));
const regeln = lies('netlify.toml').split(/^\[\[redirects\]\]\s*$/m).slice(1).map((b) => { const w = (k) => (b.match(new RegExp('^\\s*' + k + '\\s*=\\s*"?([^"\\n]+?)"?\\s*$', 'm')) || [])[1]; return { from: w('from'), to: w('to'), status: w('status') }; });
const rechtstexte = index.slice(index.indexOf('LEGAL = {'));
for (const [von, nach] of [['/speisekarte', '/#menu'], ['/menu', '/#menu'], ['/kontakt', '/#kontakt'], ['/impressum', '/#impressum'], ['/datenschutz', '/#datenschutz']]) {
  const r = regeln.find((x) => x.from === von) || {}, anker = nach.slice(2);
  ok(von + ' führt auf ' + nach, r.to === nach && r.status === '301' && (index.includes('id="' + anker + '"') || new RegExp('^\\s*' + anker + ':', 'm').test(rechtstexte)), JSON.stringify(r));
}
const ico = regeln.find((x) => x.from === '/favicon.ico') || {};
ok('/favicon.ico liefert ein vorhandenes Bild', ico.status === '200' && fs.existsSync(path.join(W, (ico.to || '/x').slice(1))));

console.log('\n' + (fehler ? n - fehler + ' von ' + n + ' grün, ' + fehler + ' FEHLER' : '✅ Alle ' + n + ' Prüfungen grün'));
process.exit(fehler ? 1 : 0);
