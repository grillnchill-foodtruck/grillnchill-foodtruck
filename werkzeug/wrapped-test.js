#!/usr/bin/env node
/**
 * werkzeug/wrapped-test.js
 * ----------------------------------------------------------------------------
 * Prüft das Burger Wrapped (netlify/functions/burger-wrapped.js und
 * lib/burger-wrapped.js) mit einem Blob-Speicher im Arbeitsspeicher:
 *
 *   node werkzeug/wrapped-test.js
 *
 * Abgedeckt: Formate (1.234, 58 %, 4,9), Jahr-Vorgabe vom 1. bis 15. Januar,
 * Eingaben speichern, verwerfen und begrenzen, Kennzahlen aus festen
 * Tageswerten (Menü-Burger zählen mit), jede Folien-Bedingung mit Grenzwert,
 * Rollen (ohne Sitzung 401, staff 403, admin und superadmin 200), erster Tag
 * aus 'cockpit' und 'orders' (kein Nachrechnen davor), keine Personendaten,
 * kein Umsatz und kein Google-Abruf in der Antwort.
 * ----------------------------------------------------------------------------
 */

const Module = require('module');
const path = require('path');

const W = path.join(__dirname, '..');
const F = path.join(W, 'netlify', 'functions');
const daten = new Map();
const lesen = [];
const kaputt = new Set();   // Stores, deren list() scheitert
const store = (name) => ({
  async get(k, o) { lesen.push(name + '|' + k); const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async setJSON(k, v) { daten.set(name + '|' + k, JSON.stringify(v)); },
  async set(k, v) { daten.set(name + '|' + k, String(v)); },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) { if (kaputt.has(name)) throw new Error('list kaputt'); return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).sort().map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
process.env.ADMIN_PASSWORD = 'kubi-test-passwort';
delete process.env.ZWEI_FAKTOR;
delete process.env.GOOGLE_PLACES_API_KEY;
const abrufe = [];
global.fetch = async (url) => {
  abrufe.push(String(url));
  return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
};
console.warn = () => {};
console.error = () => {};

/* Feste Uhr: Dienstag, 08.12.2026, 12:00 Uhr in Berlin */
const ECHT = Date.now;
let uhr = Date.parse('2026-12-08T11:00:00Z');
Date.now = () => uhr;

const SK = require(path.join(W, 'speisekarte.js'));
const tw = require(F + '/lib/tageswerte.js');
const bw = require(F + '/lib/burger-wrapped.js');
const zf = require(F + '/lib/zweifaktor.js');
const team = require(F + '/team.js');
const wrapped = require(F + '/burger-wrapped.js');

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '\n   ' + info)); if (!b) fehler++; };
const nah = (a, b, eps) => Math.abs(a - b) < (eps || 1e-9);
const ohneStrich = (t) => !/[\u2013\u2014]/.test(String(t));
let ip = 1;
const post = async (h, body, eigeneIp, kopf) => {
  const r = await h.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': eigeneIp || ('10.2.0.' + ip), ...(kopf || {}) }, body: JSON.stringify(body), queryStringParameters: {} });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d, roh: r.body };
};
const get = async (token, q, eigeneIp) => {
  const headers = { 'x-nf-client-connection-ip': eigeneIp || ('10.3.0.' + ip) };
  if (token) headers['x-gnc-sitzung'] = token;
  const r = await wrapped.handler({ httpMethod: 'GET', headers, queryStringParameters: q || {} });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d, roh: r.body };
};
const codeJetzt = (geheim) => zf.hotp(zf.base32lesen(geheim), zf.schrittVon(Date.now()));
const mittag = (d) => tw.berlinMitternacht(d) + 12 * 3600000;

/* Bestellung wie im Live-Speicher: Schlüssel = Anlegen, completedAt = Abschluss */
let lfd = 0;
function bestellung(datum, o) {
  const ms = mittag(datum) + (lfd++ % 500) * 1000;
  const korb = o.korb || {};
  daten.set('orders|o:GNC-' + ms, JSON.stringify({
    status: o.status || 'completed',
    kind: o.kind,
    createdAt: new Date(ms).toISOString(),
    completedAt: new Date(ms + 60000).toISOString(),
    order: {
      mode: o.mode || 'pickup', total: 12.5, isTest: !!o.isTest, cartSnapshot: korb, items: [],
      name: 'Ayşe Yılmaz', email: 'ayse@example.com', phone: '0171 2345678',
      deliveryAddress: { street: 'Gütersloher Str. 1' },
    },
  }));
}

(async () => {
  /* ---- 1. Formate --------------------------------------------------------- */
  ok('Zahl deutsch: 6.480, 9.860, 1.234.567, 23', bw.zahl(6480) === '6.480' && bw.zahl(9860) === '9.860' && bw.zahl(1234567) === '1.234.567' && bw.zahl(23) === '23');
  ok('Prozent ganz mit schmalem Leerzeichen: 58 %', bw.prozent(0.584) === '58\u202F%');
  ok('Bewertung mit Komma, eine Nachkommastelle: 4,9 und 5,0', bw.komma(4.86) === '4,9' && bw.komma(5) === '5,0');

  /* ---- 2. Jahr ------------------------------------------------------------ */
  ok('Vorgabe 01.01.2027 -> 2026', bw.standardJahr('2027-01-01') === 2026);
  ok('Vorgabe 15.01.2027 -> 2026', bw.standardJahr('2027-01-15') === 2026);
  ok('Vorgabe 16.01.2027 -> 2027', bw.standardJahr('2027-01-16') === 2027);
  ok('Vorgabe 08.12.2026 -> 2026', bw.standardJahr('2026-12-08') === 2026);
  ok('Erlaubt: laufendes Jahr und Vorjahr, sonst null', bw.jahrAus('2026', '2026-12-08') === 2026 && bw.jahrAus('2025', '2026-12-08') === 2025
    && bw.jahrAus('2024', '2026-12-08') === null && bw.jahrAus('2027', '2026-12-08') === null && bw.jahrAus('20x6', '2026-12-08') === null);
  ok('Ohne Wunsch gilt die Vorgabe (10.01.2027 -> 2026)', bw.jahrAus(undefined, '2027-01-10') === 2026 && bw.jahrAus('', '2027-01-10') === 2026);

  /* ---- 3. Eingaben -------------------------------------------------------- */
  let e = bw.pruefeEingaben({ burger: 6480, pommes: '4120', tage: 142, events: 0, km: '', orte: null, highlight: '  Erstes   Festival\nauf dem Kesselbrink ', foo: 'bar', geaendertVon: 'Hacker' });
  ok('Eingaben: Zahl, Ziffern-Text, 0, leer und null', e.ok && e.eingaben.burger === 6480 && e.eingaben.pommes === 4120 && e.eingaben.events === 0 && e.eingaben.km === null && e.eingaben.orte === null);
  ok('Eingaben: unbekannte Felder verworfen', e.ok && !('foo' in e.eingaben) && !('geaendertVon' in e.eingaben));
  ok('Eingaben: Highlight ohne Zeilenumbruch und doppelte Leerzeichen', e.ok && e.eingaben.highlight === 'Erstes Festival auf dem Kesselbrink', JSON.stringify(e));
  ok('Eingaben: 9.999.999 erlaubt', bw.pruefeEingaben({ km: 9999999 }).ok);
  ok('Eingaben: 10.000.000 abgelehnt (Feld km)', (() => { const r = bw.pruefeEingaben({ km: 10000000 }); return !r.ok && r.feld === 'km' && r.error === 'bad_number'; })());
  ok('Eingaben: negativ, Komma, Punkt, Text abgelehnt', ['-1', -1, 1.5, '6.480', '6,5', 'viele', true, [1]].every((v) => !bw.pruefeEingaben({ burger: v }).ok));
  ok('Eingaben: Highlight 60 Zeichen erlaubt, 61 nicht', bw.pruefeEingaben({ highlight: 'x'.repeat(60) }).ok && bw.pruefeEingaben({ highlight: 'x'.repeat(61) }).error === 'too_long');
  ok('Eingaben: 60 Emoji zählen als 60 Zeichen', bw.pruefeEingaben({ highlight: '🍔'.repeat(60) }).ok);
  ok('Eingaben: < und > abgelehnt', bw.pruefeEingaben({ highlight: '<b>Fest</b>' }).error === 'bad_text' && bw.pruefeEingaben({ highlight: 'a > b' }).feld === 'highlight');
  ok('Eingaben: Steuerzeichen und Richtungszeichen entfernt', bw.pruefeEingaben({ highlight: 'Fest\u0007ival\u202Eneu' }).eingaben.highlight === 'Fest ivalneu');
  ok('Eingaben: Highlight kein Text -> abgelehnt, nur Leerzeichen -> leer', bw.pruefeEingaben({ highlight: 42 }).error === 'bad_text' && bw.pruefeEingaben({ highlight: '   ' }).eingaben.highlight === null);
  ok('Eingaben ohne einfaches Objekt: abgelehnt (nichts wird geleert)', ['quatsch', undefined, null, [], 42, true].every((v) => { const r = bw.pruefeEingaben(v); return !r.ok && r.error === 'bad_eingaben'; }));
  ok('Eingaben: leeres Objekt ist erlaubt (alle Felder leer)', (() => { const r = bw.pruefeEingaben({}); return r.ok && bw.FELDER.every((f) => r.eingaben[f] === null) && r.eingaben.highlight === null; })());

  /* ---- 4. Kennzahlen aus festen Tageswerten -------------------------------- */
  const tage = [
    // Freitag: 3 Bestellungen, 1 Lieferung. Classic als Menü steht in haupt UND artikel.
    { date: '2026-10-16', orders: 3, delivery: 1, pickup: 2, revenue: 50,
      haupt: { classic: 2, kubis: 1, pommes: 1 },
      artikel: { classic: [2, 20], kubis: [1, 11], pommes: [3, 9], spommes: [1, 5], 'dip-mango': [2, 1], 'dip-mayo': [1, 0.5], 'extra-double': [1, 2.5] } },
    // Montag: tag:v1 schreibt immer beide Felder
    { date: '2026-10-19', orders: 2, delivery: 0, pickup: 2, revenue: 18, haupt: { cheese: 2 }, artikel: { cheese: [2, 18] } },
    // Samstag: haupt weicht ab; gezählt wird nur artikel (wie Doppelt und Beilagen)
    { date: '2026-10-17', orders: 1, delivery: 1, pickup: 0, revenue: 9, haupt: { crispy: 4, pommes: 7, 'dip-mayo': 9 }, artikel: { crispy: [1, 9], 'dip-mango': [1, 0.5] } },
  ];
  const k = bw.kennzahlen(tage, SK);
  ok('Kennzahlen: 6 Bestellungen', k.basis.bestellungen === 6);
  ok('Kennzahlen: Burger nur aus artikel, Menü-Burger mitgezählt (6 Stück)', k.shop.burger === 6 && k.shop.burgerTop.find((b) => b.id === 'crispy').stueck === 1, JSON.stringify(k.shop));
  ok('Kennzahlen: Top 3 mit Name, Bild, Stück, Anteil', k.shop.burgerTop.length === 3
    && k.shop.burgerTop[0].id === 'classic' && k.shop.burgerTop[0].name === 'Classic Burger' && k.shop.burgerTop[0].bild === '/produktbilder/classic.webp'
    && k.shop.burgerTop[0].stueck === 2 && nah(k.shop.burgerTop[0].anteil, 2 / 6)
    && k.shop.burgerTop[1].id === 'cheese', JSON.stringify(k.shop.burgerTop));
  ok('Kennzahlen: Gleichstand nach Reihenfolge der Speisekarte (Crispy vor Kubis Special)', k.shop.burgerTop.map((b) => b.id).join() === 'classic,cheese,crispy');
  ok('Kennzahlen: Wochentag Freitag mit 50 %', k.shop.wochentag.tag === 5 && k.shop.wochentag.name === 'Freitag' && nah(k.shop.wochentag.anteil, 0.5));
  ok('Kennzahlen: Lieferanteil 2 von 6', nah(k.shop.liefern, 2 / 6));
  ok('Kennzahlen: Beilagen aus artikel (mit Menü-Beilagen), Süßkartoffel 1 von 4', k.shop.beilagen.pommes === 3 && k.shop.beilagen.spommes === 1 && nah(k.shop.beilagen.anteilSuess, 0.25));
  ok('Kennzahlen: Lieblingsdip ohne „Dip: “', k.shop.dipTop && k.shop.dipTop.id === 'dip-mango' && k.shop.dipTop.name === 'Mango-Curry');
  ok('Kennzahlen: doppelt = extra-double + Kubis Special (2 von 6)', k.shop.doppelt.stueck === 2 && nah(k.shop.doppelt.anteil, 2 / 6));
  ok('Kennzahlen: kein Umsatz im Ergebnis', !/revenue|umsatz|brutto/i.test(JSON.stringify(k)));
  const leer = bw.kennzahlen([], SK);
  ok('Kennzahlen ohne Tage: nichts erfunden', leer.basis.bestellungen === 0 && leer.shop.burger === 0 && leer.shop.burgerTop.length === 0
    && leer.shop.wochentag === null && leer.shop.liefern === null && leer.shop.dipTop === null && leer.shop.doppelt === null && leer.shop.beilagen.anteilSuess === null);

  /* ---- 5. Folien-Bedingungen ---------------------------------------------- */
  const voll = () => ({
    jahr: 2026,
    basis: { ab: '2026-08-25', bis: '2026-12-07', bestellungen: 180 },
    shop: {
      burger: 240,
      burgerTop: [
        { id: 'kubis', name: 'Kubis Special', bild: '/produktbilder/kubis.webp', stueck: 80, anteil: 1 / 3 },
        { id: 'cheese', name: 'Cheeseburger', bild: '/produktbilder/cheese.webp', stueck: 60, anteil: 0.25 },
        { id: 'crispy', name: 'Crispy Chicken Burger', bild: '/produktbilder/crispy.webp', stueck: 40, anteil: 1 / 6 },
      ],
      wochentag: { tag: 5, name: 'Freitag', anteil: 0.31 },
      liefern: 0.42,
      beilagen: { pommes: 120, spommes: 70, anteilSuess: 70 / 190 },
      dipTop: { id: 'dip-mango', name: 'Mango-Curry' },
      doppelt: { stueck: 62, anteil: 62 / 240 },
    },
    google: { rating: 4.9, total: 312 },
    eingaben: { burger: 6480, pommes: 4120, tage: 142, events: 23, km: 9860, orte: 17, highlight: 'Erstes Festival auf dem Kesselbrink' },
  });
  const ids = (d) => bw.folien(d).map((f) => f.id).join();
  const ALLE = 'start,burger,pommes,tage,events,km,orte,nummer1,wochentag,liefern,beilage,doppelt,google,highlight,ende';
  ok('Folien: alle 15 in fester Reihenfolge', ids(voll()) === ALLE, ids(voll()));
  const fl = bw.folien(voll());
  const f = (id, d) => (d || fl).find((x) => x.id === id);
  ok('Folie start: „Mein 2026“ und Satz des Trucks', f('start').gross === 'Mein 2026' && f('start').text === "Ich bin der Truck von Grill'n Chill. Hier ist mein Jahr.");
  ok('Folien Zahlen: deutsch formatiert', f('burger').gross === '6.480' && f('km').gross === '9.860' && f('orte').gross === '17' && f('burger').text === 'Burger habe ich für euch gegrillt.');
  ok('Folie nummer1: Name groß, Platz 2 und 3, Quelle, keine Stückzahl', f('nummer1').gross === 'Kubis Special' && f('nummer1').kicker === 'Eure Nummer 1'
    && f('nummer1').text === 'Platz 2: Cheeseburger · Platz 3: Crispy Chicken Burger' && f('nummer1').quelle === 'aus euren Online-Bestellungen'
    && f('nummer1').top[0].bild === '/produktbilder/kubis.webp' && !('stueck' in f('nummer1').top[0]) && !('anteil' in f('nummer1').top[0]));
  ok('Folie wochentag: Freitag', f('wochentag').gross === 'Freitag' && f('wochentag').text === 'war euer Burger-Tag. Da habt ihr am meisten bestellt.');
  ok('Folie liefern: 42 %', f('liefern').gross === '42\u202F%');
  ok('Folie beilage: klassisch 63 %, Lieblingsdip', f('beilage').art === 'klassisch' && f('beilage').gross === '63\u202F%' && f('beilage').text === 'eurer Pommes waren klassisch.' && f('beilage').extra === 'Lieblingsdip: Mango-Curry');
  ok('Folie doppelt: jeder 4. (62 von 240)', f('doppelt').n === 4 && f('doppelt').gross === 'Jeder 4.' && f('doppelt').text === 'Burger lief mit doppeltem Patty.');
  ok('Folie google: 4,9 aus 312', f('google').gross === '4,9' && f('google').text === 'aus 312 Google-Bewertungen. Danke!');
  ok('Folie highlight: Kicker und Text', f('highlight').kicker === 'Mein Highlight' && f('highlight').gross === 'Erstes Festival auf dem Kesselbrink');
  ok('Folie ende: Danke, Bielefeld. Wir sehen uns 2027.', f('ende').gross === 'Danke, Bielefeld.' && f('ende').text === 'Wir sehen uns 2027.' && f('ende').extra === '@grillnchill.bi');
  ok('Folien: kein Gedankenstrich in allen Texten', fl.every((x) => ohneStrich(JSON.stringify(x))));
  ok('Folien: keine Shop-Summen (180 Bestellungen, 240 Burger) und kein Umsatz', !/\b180\b|\b240\b|revenue|Umsatz|€/.test(JSON.stringify(fl)));

  const mit = (fn) => { const d = voll(); fn(d); return ids(d).split(','); };
  for (const feld of bw.FELDER) {
    ok('Folie ' + feld + ': nur bei Eingabe > 0 (0 und leer fallen weg)', !mit((d) => { d.eingaben[feld] = 0; }).includes(feld) && !mit((d) => { d.eingaben[feld] = null; }).includes(feld) && mit((d) => { d.eingaben[feld] = 1; }).includes(feld));
  }
  ok('Folie nummer1: erst ab 20 Bestellungen (19 nein, 20 ja)', !mit((d) => { d.basis.bestellungen = 19; }).includes('nummer1') && mit((d) => { d.basis.bestellungen = 20; }).includes('nummer1'));
  ok('Folie nummer1: ohne Burger keine Folie', !mit((d) => { d.shop.burgerTop = []; }).includes('nummer1'));
  ok('Folie nummer1: nur ein Burger, kein Platz 2', (() => { const d = voll(); d.shop.burgerTop = d.shop.burgerTop.slice(0, 1); const x = bw.folien(d).find((y) => y.id === 'nummer1'); return x && x.text === null; })());
  ok('Folie wochentag: erst ab 20 Bestellungen', !mit((d) => { d.basis.bestellungen = 19; }).includes('wochentag') && mit((d) => { d.basis.bestellungen = 20; }).includes('wochentag'));
  ok('Folie liefern: nicht bei 0, nicht bei 1, nicht unter 20 Bestellungen', !mit((d) => { d.shop.liefern = 0; }).includes('liefern') && !mit((d) => { d.shop.liefern = 1; }).includes('liefern') && !mit((d) => { d.basis.bestellungen = 19; }).includes('liefern'));
  ok('Folie liefern: 0,4 % zeigt 1 %, 99,6 % zeigt 99 %', (() => { const a = voll(); a.shop.liefern = 0.004; const b = voll(); b.shop.liefern = 0.996; return f('liefern', bw.folien(a)).gross === '1\u202F%' && f('liefern', bw.folien(b)).gross === '99\u202F%'; })());
  ok('Folie beilage: ab 10 Portionen (9 nein, 10 ja)', !mit((d) => { d.shop.beilagen = { pommes: 5, spommes: 4 }; }).includes('beilage') && mit((d) => { d.shop.beilagen = { pommes: 5, spommes: 5 }; }).includes('beilage'));
  ok('Folie beilage: über 50 % Süßkartoffel -> „Süßkartoffel“', (() => { const d = voll(); d.shop.beilagen = { pommes: 4, spommes: 6 }; const x = f('beilage', bw.folien(d)); return x.art === 'suess' && x.gross === '60\u202F%' && x.text === 'eurer Pommes waren Süßkartoffel.'; })());
  ok('Folie beilage: ohne Dip kein Lieblingsdip', (() => { const d = voll(); d.shop.dipTop = null; return f('beilage', bw.folien(d)).extra === null; })());
  ok('Folie doppelt: Anteil 0,09 nein, 0,1 ja', !mit((d) => { d.shop.doppelt.anteil = 0.09; }).includes('doppelt') && mit((d) => { d.shop.doppelt.anteil = 0.1; }).includes('doppelt'));
  ok('Folie doppelt: 19 Burger nein, 20 ja', !mit((d) => { d.shop.burger = 19; }).includes('doppelt') && mit((d) => { d.shop.burger = 20; }).includes('doppelt'));
  ok('Folie doppelt: 80 % ergibt „Jeder 2.“, nie „Jeder 1.“', (() => { const d = voll(); d.shop.doppelt.anteil = 0.8; return f('doppelt', bw.folien(d)).gross === 'Jeder 2.'; })());
  ok('Folie google: 4,5 und 20 ja; 4,4 oder 19 nein; ohne Cache nein', mit((d) => { d.google = { rating: 4.5, total: 20 }; }).includes('google')
    && !mit((d) => { d.google = { rating: 4.4, total: 300 }; }).includes('google') && !mit((d) => { d.google = { rating: 5, total: 19 }; }).includes('google') && !mit((d) => { d.google = null; }).includes('google'));
  ok('Folie highlight: leer oder nur Leerzeichen fällt weg', !mit((d) => { d.eingaben.highlight = null; }).includes('highlight') && !mit((d) => { d.eingaben.highlight = '  '; }).includes('highlight'));
  ok('Ohne alles: nur start und ende', ids({ jahr: 2026, basis: { bestellungen: 0 }, shop: leer.shop, google: null, eingaben: {} }) === 'start,ende');

  /* ---- 6. Function: Anmeldung und Rollen ---------------------------------- */
  let r = await post(team, { action: 'anmelden', password: 'kubi-test-passwort' });
  r = await post(team, { action: 'anmelden', password: 'kubi-test-passwort', einrichtung: r.d.einrichtung, code: codeJetzt(r.d.geheim) });
  const tokenKubi = r.d.token;
  ok('Kubi angemeldet (Passwort + Code)', /^gncs_/.test(tokenKubi || ''));
  await post(team, { action: 'add', password: tokenKubi, name: 'Admin Test', staffPassword: 'admin-glut-sesam-77', role: 'admin' });
  await post(team, { action: 'add', password: tokenKubi, name: 'Truck Personal', staffPassword: 'staff-grill-zange-42', role: 'staff' });
  ip++;
  r = await post(team, { action: 'anmelden', password: 'admin-glut-sesam-77' });
  const geheimAdmin = r.d.geheim;
  r = await post(team, { action: 'anmelden', password: 'admin-glut-sesam-77', einrichtung: r.d.einrichtung, code: codeJetzt(geheimAdmin) });
  const tokenAdmin = r.d.token;
  ip++;
  r = await post(team, { action: 'anmelden', password: 'staff-grill-zange-42' });
  if (r.d.einrichtung) r = await post(team, { action: 'anmelden', password: 'staff-grill-zange-42', einrichtung: r.d.einrichtung, code: codeJetzt(r.d.geheim) });
  const tokenStaff = r.d.token;
  ok('Admin und Personal angemeldet', /^gncs_/.test(tokenAdmin || '') && /^gncs_/.test(tokenStaff || ''), JSON.stringify(r.d));

  /* Live-ähnlicher Speicher: Tageswerte 25.08. bis 09.09. aus der Sicherung,
     Bestellungen ab 10.09.; davor nichts. Ein Tageswert von 2025 stört nicht. */
  let erwartet = { orders: 0, liefer: 0, classic: 0, cheese: 0, kubis: 0, pommes: 0, spommes: 0, wtag: [0, 0, 0, 0, 0, 0, 0] };
  const wtag = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
  for (const d of tw.tageVonBis('2026-08-25', '2026-09-09')) {
    daten.set('cockpit|tag:v1:' + d, JSON.stringify({ v: 1, date: d, at: uhr, final: true, orders: 2, revenue: 20, pickup: 1, delivery: 1,
      haupt: { classic: 2 }, artikel: { classic: [2, 16], pommes: [1, 4], 'dip-ket': [1, 0.5] }, ohne: 0 }));
    erwartet.orders += 2; erwartet.liefer += 1; erwartet.classic += 2; erwartet.pommes += 1; erwartet.wtag[wtag(d)] += 2;
  }
  daten.set('cockpit|tag:v1:2025-12-30', JSON.stringify({ v: 1, date: '2025-12-30', at: uhr, final: true, orders: 50, delivery: 50, haupt: { sucuk: 50 }, artikel: { sucuk: [50, 450] } }));
  for (const d of tw.tageVonBis('2026-09-10', '2026-12-07')) {
    const w = wtag(d);
    if (w === 0) continue;   // Sonntag Ruhetag
    if (w === 5) {
      bestellung(d, { mode: 'delivery', korb: { a: { menuId: 'kubis', qty: 1, isMenu: true, side: 'spommes', drink: 'fritz-or', dip: 'dip-mango' } } });
      bestellung(d, { korb: { a: { menuId: 'cheese', qty: 1, double: true }, b: { menuId: 'pommes', qty: 1, dip: 'dip-mango' } } });
      bestellung(d, { korb: { a: { menuId: 'classic', qty: 1 } } });
      erwartet.orders += 3; erwartet.liefer += 1; erwartet.kubis += 1; erwartet.cheese += 1; erwartet.classic += 1;
      erwartet.spommes += 1; erwartet.pommes += 1; erwartet.wtag[5] += 3;
    } else {
      bestellung(d, { korb: { a: { menuId: 'classic', qty: 1, isMenu: true, side: 'pommes', drink: 'fritz-kola', dip: 'dip-mayo' } } });
      erwartet.orders += 1; erwartet.classic += 1; erwartet.pommes += 1; erwartet.wtag[w] += 1;
    }
  }
  // Zählt nicht: offen, Test, Gutschein-Kauf, heute
  bestellung('2026-10-01', { status: 'pending', korb: { a: { menuId: 'sucuk', qty: 9 } } });
  bestellung('2026-10-02', { isTest: true, korb: { a: { menuId: 'sucuk', qty: 9 } } });
  daten.set('orders|o:GNC-GC-' + mittag('2026-10-03'), JSON.stringify({ status: 'completed', kind: 'giftcard', createdAt: new Date(mittag('2026-10-03')).toISOString(), order: { total: 50 } }));
  bestellung('2026-12-08', { korb: { a: { menuId: 'sucuk', qty: 9 } } });
  daten.set('google-reviews|data:de', JSON.stringify({ rating: 4.9, total: 312, fetchedAt: uhr - 3600000, reviews: [{ name: 'Heike S.', text: 'Lecker' }] }));

  ip++;
  r = await get(null, { jahr: '2026' });
  ok('Ohne Sitzung -> 401', r.s === 401 && r.d.error === 'unauthorized');
  ip++;
  r = await get('kubi-test-passwort', {});
  ok('Reines Hauptpasswort ohne Code -> 401', r.s === 401);
  ip++;
  const vorStaff = [...daten.keys()].filter((x) => x.startsWith('cockpit|tag:v1:')).length;
  r = await get(tokenStaff, {});
  ok('Personal (staff) -> 403, nichts gelesen oder geschrieben', r.s === 403 && r.d.error === 'forbidden' && !r.d.folien
    && [...daten.keys()].filter((x) => x.startsWith('cockpit|tag:v1:')).length === vorStaff);
  ip++;
  r = await post(wrapped, { jahr: 2026, eingaben: { burger: 1 } }, null, { 'x-gnc-sitzung': tokenStaff });
  ok('Personal darf nichts speichern -> 403', r.s === 403 && !daten.has('cockpit|wrapped:eingaben:2026'));

  ip++;
  lesen.length = 0;
  const t0 = ECHT();
  r = await get(tokenAdmin, {});
  const dauer = ECHT() - t0;
  ok('Admin -> 200 mit Jahr 2026 (Vorgabe im Dezember)', r.s === 200 && r.d.ok === true && r.d.jahr === 2026, r.roh.slice(0, 300));
  ok('Basis: ab 25.08. (Tageswert aus der Sicherung) bis gestern 07.12.', r.d.basis && r.d.basis.ab === '2026-08-25' && r.d.basis.bis === '2026-12-07', JSON.stringify(r.d.basis));
  ok('Basis: Bestellungen ohne offene, Test, Gutschein und heute', r.d.basis.bestellungen === erwartet.orders, r.d.basis.bestellungen + ' statt ' + erwartet.orders);
  const frueh = [...daten.keys()].filter((x) => /^cockpit\|tag:v1:2026-(0[1-7]|08-(0\d|1\d|2[0-4]))/.test(x));
  const fruehGelesen = lesen.filter((x) => /^cockpit\|tag:v1:2026-(0[1-7]|08-(0\d|1\d|2[0-4]))/.test(x));
  ok('Kein Nachrechnen vor dem ersten Tag: kein Tageswert vor 25.08. gelesen oder geschrieben', frueh.length === 0 && fruehGelesen.length === 0, frueh.slice(0, 3).join() + fruehGelesen.slice(0, 3).join());
  ok('Tageswerte bis gestern lückenlos gemerkt, heute nicht', tw.tageVonBis('2026-08-25', '2026-12-07').every((d) => daten.has('cockpit|tag:v1:' + d)) && !daten.has('cockpit|tag:v1:2026-12-08'));
  ok('Tageswert von 2025 bleibt unberührt und zählt nicht', JSON.parse(daten.get('cockpit|tag:v1:2025-12-30')).orders === 50 && !r.d.shop.burgerTop.some((b) => b.id === 'sucuk'));
  const top = r.d.shop.burgerTop;
  ok('Shop: Menü-Burger zählen mit (Classic vorn, dann Cheese, Kubis)', top.map((b) => b.id).join() === 'classic,cheese,kubis' && top[0].stueck === erwartet.classic && top[1].stueck === erwartet.cheese && top[2].stueck === erwartet.kubis, JSON.stringify(top));
  ok('Shop: Wochentag Freitag', r.d.shop.wochentag.tag === 5 && nah(r.d.shop.wochentag.anteil, erwartet.wtag[5] / erwartet.orders));
  ok('Shop: Lieferanteil', nah(r.d.shop.liefern, erwartet.liefer / erwartet.orders));
  ok('Shop: Pommes und Süßkartoffel inklusive Menü-Beilagen', r.d.shop.beilagen.pommes === erwartet.pommes && r.d.shop.beilagen.spommes === erwartet.spommes, JSON.stringify(r.d.shop.beilagen));
  ok('Shop: Lieblingsdip Mayo (aus den Menüs)', r.d.shop.dipTop && r.d.shop.dipTop.name === 'Mayo');
  const burgerSumme = erwartet.classic + erwartet.cheese + erwartet.kubis;
  ok('Shop: doppelt = Double Patty + Kubis Special', nah(r.d.shop.doppelt.anteil, (erwartet.cheese + erwartet.kubis) / burgerSumme));
  ok('Google aus dem Zwischenspeicher: 4,9 aus 312, ohne Rezensionen', r.d.google && r.d.google.rating === 4.9 && r.d.google.total === 312 && !/Heike|Lecker/.test(r.roh));
  ok('Kein Abruf bei Google oder sonst im Netz', abrufe.length === 0, abrufe.join());
  ok('Folien ohne Eingaben: start, Shop-Folien, google, ende', r.d.folien.map((x) => x.id).join() === 'start,nummer1,wochentag,liefern,beilage,doppelt,google,ende', r.d.folien.map((x) => x.id).join());
  ok('Antwort ohne Personendaten (Name, Mail, Telefon, Anschrift)', !/Ayşe|Yılmaz|ayse@|0171|Gütersloher|deliveryAddress|email|phone/i.test(r.roh));
  ok('Antwort ohne Umsatz und Beträge', !/revenue|umsatz|total"?:\s*\d+\.\d|brutto|12\.5/i.test(r.roh.replace(/"total":312/, '')));
  ok('Antwort schnell genug (unter 2 s im Test)', dauer < 2000, dauer + ' ms');

  ip++;
  r = await get(tokenKubi, { jahr: '2026' });
  ok('Superadmin -> 200', r.s === 200 && r.d.jahr === 2026);
  ip++;
  r = await get(tokenAdmin, { jahr: '2024' });
  ok('Jahr 2024 -> 400', r.s === 400 && r.d.error === 'bad_jahr');
  ip++;
  r = await get(tokenAdmin, { jahr: '2025' });
  ok('Vorjahr 2025: erlaubt, nur der Tageswert vom 30.12.2025 (Sucuk, alles Lieferung)', r.s === 200 && r.d.jahr === 2025 && r.d.basis.ab === '2025-12-30' && r.d.basis.bis === '2025-12-31'
    && r.d.folien.map((x) => x.id).join() === 'start,nummer1,wochentag,google,ende' && r.d.folien[1].gross === 'Sucuk Burger', r.d.folien && r.d.folien.map((x) => x.id).join());

  /* ---- 7. Eingaben speichern ---------------------------------------------- */
  ip++;
  const vorAudit = [...daten.keys()].filter((x) => x.startsWith('audit|')).length;
  r = await post(wrapped, { jahr: 2026, eingaben: { burger: 6480, pommes: '4120', tage: 142, events: 23, km: 9860, orte: 17, highlight: 'Erstes Festival auf dem Kesselbrink', foo: 'bar' } }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('POST als Admin -> 200, Antwort wie GET mit allen 15 Folien', r.s === 200 && r.d.folien && r.d.folien.map((x) => x.id).join() === ALLE, r.roh.slice(0, 200));
  const gesp = JSON.parse(daten.get('cockpit|wrapped:eingaben:2026') || '{}');
  ok('Gespeichert unter wrapped:eingaben:2026 mit Name und Zeit, ohne foo', gesp.burger === 6480 && gesp.pommes === 4120 && gesp.geaendertVon === 'Admin Test' && /^2026-12-08T/.test(gesp.geaendertAm) && !('foo' in gesp));
  ok('Antwort: Eingaben ohne Namen des Ändernden', r.d.eingaben.burger === 6480 && r.d.eingaben.highlight === 'Erstes Festival auf dem Kesselbrink' && !('geaendertVon' in r.d.eingaben) && !/Admin Test/.test(r.roh));
  const neueAudit = [...daten.keys()].filter((x) => x.startsWith('audit|')).map((x) => JSON.parse(daten.get(x)));
  ok('Protokoll-Eintrag im Store audit', neueAudit.length === vorAudit + 1 && neueAudit.some((a) => a.action === 'Burger Wrapped' && a.name === 'Admin Test' && /2026/.test(a.detail)));
  ip++;
  const vorOhne = daten.get('cockpit|wrapped:eingaben:2026');
  r = await post(wrapped, { jahr: 2026 }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('POST ohne eingaben -> 400, gespeicherte Zahlen bleiben', r.s === 400 && r.d.error === 'bad_eingaben' && daten.get('cockpit|wrapped:eingaben:2026') === vorOhne, r.s + ' ' + r.roh.slice(0, 120));
  ip++;
  r = await post(wrapped, { jahr: 2026, eingaben: 'alles weg' }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('POST mit eingaben als Text -> 400, gespeicherte Zahlen bleiben', r.s === 400 && daten.get('cockpit|wrapped:eingaben:2026') === vorOhne);
  ip++;
  r = await post(wrapped, { jahr: 2026, eingaben: { burger: 6480, km: 10000000 } }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('Zu große Zahl -> 400 mit Feld, alter Stand bleibt', r.s === 400 && r.d.feld === 'km' && JSON.parse(daten.get('cockpit|wrapped:eingaben:2026')).km === 9860);
  ip++;
  r = await post(wrapped, { jahr: 2026, eingaben: { highlight: '<script>' } }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('Highlight mit < -> 400', r.s === 400 && r.d.feld === 'highlight');
  ip++;
  r = await post(wrapped, { jahr: 2024, eingaben: { burger: 1 } }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('POST für 2024 -> 400, nichts gespeichert', r.s === 400 && !daten.has('cockpit|wrapped:eingaben:2024'));
  ip++;
  r = await post(wrapped, { jahr: 2026, eingaben: { burger: '', pommes: null, tage: 0, events: 0, km: 0, orte: 0, highlight: '' } }, null, { 'x-gnc-sitzung': tokenKubi });
  ok('Felder leeren: nur noch Shop-Folien', r.s === 200 && r.d.folien.map((x) => x.id).join() === 'start,nummer1,wochentag,liefern,beilage,doppelt,google,ende');
  ok('Leeren als Superadmin: Name „Kubi“ gemerkt', JSON.parse(daten.get('cockpit|wrapped:eingaben:2026')).geaendertVon === 'Kubi');

  /* ---- 8. Jahr-Vorgabe im Januar über die Function ------------------------ */
  // Die Tab-Sitzung läuft nach 12 Stunden ab: zur neuen Uhrzeit neu anmelden
  const neuAnmelden = async () => {
    ip++;
    const a = await post(team, { action: 'anmelden', password: 'admin-glut-sesam-77', code: codeJetzt(geheimAdmin) });
    return a.d.token;
  };
  uhr = Date.parse('2027-01-10T11:00:00Z');
  let tokenJan = await neuAnmelden();
  ip++;
  r = await get(tokenJan, {});
  ok('Am 10.01.2027 ohne jahr: 2026 bis 31.12.', r.s === 200 && r.d.jahr === 2026 && r.d.basis.bis === '2026-12-31', r.s + ' ' + r.roh.slice(0, 200));
  ip++;
  r = await get(tokenJan, { jahr: '2026' });
  ok('Am 10.01.2027 mit jahr=2026 erlaubt, 2025 nicht mehr', r.s === 200 && (await get(tokenJan, { jahr: '2025' }, '10.9.9.9')).s === 400);
  uhr = Date.parse('2027-01-16T11:00:00Z');
  tokenJan = await neuAnmelden();
  ip++;
  r = await get(tokenJan, {});
  ok('Am 16.01.2027 ohne jahr: 2027, ohne Shop-Basis', r.s === 200 && r.d.jahr === 2027 && r.d.basis.bestellungen === 0 && r.d.basis.ab === null, r.s + ' ' + r.roh.slice(0, 200));
  uhr = Date.parse('2026-12-08T11:00:00Z');

  /* ---- 9. Erster Tag nur aus den Bestellungen ----------------------------- */
  daten.set('orders|o:GNC-' + mittag('2025-12-30'), JSON.stringify({ status: 'completed', createdAt: new Date(mittag('2025-12-30')).toISOString(), order: { mode: 'pickup', total: 9 } }));
  for (const x of [...daten.keys()]) if (x.startsWith('cockpit|tag:v1:2025-')) daten.delete(x);
  ok('Erster Tag ohne Tageswerte: aus o:GNC-<ms> (30.12.2025)', (await wrapped._intern.ersterTag(2025)) === '2025-12-30');
  ok('Erster Tag 2026: 25.08. (Tageswert früher als erste Bestellung)', (await wrapped._intern.ersterTag(2026)) === '2026-08-25');

  /* ---- 10. Listenfehler: Shop-Teil meldet Fehler, Truck-Folien bleiben ---- */
  daten.set('cockpit|wrapped:eingaben:2026', JSON.stringify({ burger: 6480, tage: 142 }));
  for (const name of ['orders', 'cockpit']) {
    kaputt.add(name);
    ip++;
    r = await get(tokenAdmin, { jahr: '2026' });
    kaputt.delete(name);
    ok('Liste ' + name + ' scheitert: basis.fehler, kein späterer Starttag, Truck-Folien bleiben', r.s === 200 && r.d.basis && r.d.basis.fehler === true && r.d.basis.ab === null
      && r.d.folien.map((x) => x.id).join() === 'start,burger,tage,google,ende', r.s + ' ' + JSON.stringify(r.d.basis) + ' ' + (r.d.folien || []).map((x) => x.id).join());
  }

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('❌ Abbruch: ' + (e && e.stack)); process.exit(1); });
