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
 *
 * Teil D (lib/sumup-jahr.js): SumUp nur über fetch-Attrappen. Seitenwechsel
 * über links, Abschluss, Fortsetzen ohne Doppelzählung am Zeitrand, etag-
 * Konflikt, Gutscheine und Pässe ausgenommen, REFUND und Status ignoriert,
 * 401/403 und andere Fehler, Zeitbudget mit falscher Uhr (kein Warten),
 * Berlin-Zeit an Sommerzeit- und Jahresgrenze, Artikel-Probe, keine IDs,
 * Mails oder Beträge im Zustand und in der Antwort, neue Folien.
 * ----------------------------------------------------------------------------
 */

const Module = require('module');
const path = require('path');

const W = path.join(__dirname, '..');
const F = path.join(W, 'netlify', 'functions');
const daten = new Map();
const lesen = [];
const kaputt = new Set();   // Stores, deren list() scheitert
const kaputtKey = new Set();   // Schlüssel (store|key), deren get() scheitert
const etags = new Map();
let etagNr = 0;
const store = (name) => ({
  async get(k, o) { lesen.push(name + '|' + k); if (kaputtKey.has(name + '|' + k)) throw new Error('get kaputt'); const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async getWithMetadata(k) {
    lesen.push(name + '|' + k);
    const v = daten.get(name + '|' + k);
    if (v === undefined) return null;
    if (!etags.has(name + '|' + k)) etags.set(name + '|' + k, '"e' + (++etagNr) + '"');
    return { data: JSON.parse(v), etag: etags.get(name + '|' + k), metadata: {} };
  },
  async setJSON(k, v, o) {
    const key = name + '|' + k;
    if (o && o.onlyIfNew && daten.has(key)) return { modified: false };
    if (o && o.onlyIfMatch && (!daten.has(key) || etags.get(key) !== o.onlyIfMatch)) return { modified: false };
    daten.set(key, JSON.stringify(v));
    etags.set(key, '"e' + (++etagNr) + '"');
    return { modified: true, etag: etags.get(key) };
  },
  async set(k, v) { daten.set(name + '|' + k, String(v)); etags.delete(name + '|' + k); },
  async delete(k) { daten.delete(name + '|' + k); etags.delete(name + '|' + k); },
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
const sj = require(F + '/lib/sumup-jahr.js');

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
  const ALLE = 'start,burger,pommes,tage,wochentag,events,km,orte,nummer1,liefern,beilage,doppelt,google,highlight,ende';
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
  ok('Folien ohne Eingaben: start, Shop-Folien, google, ende', r.d.folien.map((x) => x.id).join() === 'start,wochentag,nummer1,liefern,beilage,doppelt,google,ende', r.d.folien.map((x) => x.id).join());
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
    && r.d.folien.map((x) => x.id).join() === 'start,wochentag,nummer1,google,ende' && r.d.folien[2].gross === 'Sucuk Burger', r.d.folien && r.d.folien.map((x) => x.id).join());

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
  ok('Felder leeren: nur noch Shop-Folien', r.s === 200 && r.d.folien.map((x) => x.id).join() === 'start,wochentag,nummer1,liefern,beilage,doppelt,google,ende');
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
  ok('Erster Tag ohne Tageswerte: aus o:GNC-<ms> (30.12.2025)', (await wrapped._intern.ersterTag(2025, Date.parse('2026-01-05T11:00:00Z'))) === '2025-12-30');
  ok('Erster Tag 2026: 25.08. (Tageswert früher als erste Bestellung)', (await wrapped._intern.ersterTag(2026, Date.parse('2026-12-08T11:00:00Z'))) === '2026-08-25');
  // Verirrte alte Bestellung (älter als 92 Tage): vollständige Bestellungen sind nach 90 Tagen gelöscht
  daten.set('orders|o:GNC-' + mittag('2026-02-10'), JSON.stringify({ status: 'completed', createdAt: new Date(mittag('2026-02-10')).toISOString(), order: { mode: 'pickup', total: 9 } }));
  ok('Erster Tag: verirrte Bestellung vom 10.02. (über 92 Tage alt) zählt nicht, 25.08. bleibt', (await wrapped._intern.ersterTag(2026, Date.parse('2026-12-08T11:00:00Z'))) === '2026-08-25');
  ok('Erster Tag: 2025 ohne Tageswerte und mit nur alter Bestellung -> null', (await wrapped._intern.ersterTag(2025, Date.parse('2026-12-08T11:00:00Z'))) === null);
  ok('Erster Tag: Bestellung vor 91 Tagen zählt noch, vor 93 nicht',
    (await wrapped._intern.ersterTag(2026, Date.parse('2026-05-12T11:00:00Z'))) === '2026-02-10' && (await wrapped._intern.ersterTag(2026, Date.parse('2026-05-14T11:00:00Z'))) === '2026-08-25');
  daten.delete('orders|o:GNC-' + mittag('2026-02-10'));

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

  /* ==== 11. TEIL D: SUMUP (lib/sumup-jahr.js) ============================== */
  const SCHLUESSEL = 'test-schluessel-geheim';
  const antwortVon = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  let tnr = 0;
  /* Zahlung wie in der SumUp-Liste, mit allem, was nie gespeichert werden darf */
  const zahlung = (iso, art, o) => {
    o = o || {};
    tnr++;
    return { id: 'tx-id-' + tnr + '-geheim', transaction_code: 'TC' + String(tnr).padStart(6, '0'), amount: 47.11, currency: 'EUR',
      timestamp: iso, status: o.status || 'SUCCESSFUL', payment_type: art, type: o.type || 'PAYMENT',
      product_summary: o.text || 'Classic Burger, Pommes', entry_mode: 'contactless', user: 'kubi.kasse@example.com', card_type: 'VISA' };
  };
  /* SumUp-Attrappe: Liste aufsteigend mit oldest_time/newest_time/oldest_ref,
     Seiten über links (rel next, nur Querystring), Einzelabruf mit products.
     Status- und Typfilter beachtet sie absichtlich nicht. */
  function sumupAttrappe(alle, o) {
    o = o || {};
    const seite = o.seite || 3;
    const f = async (url, opt) => {
      f.aufrufe.push(String(url));
      const nr = f.aufrufe.filter((x) => x.includes('/history')).length;
      if (o.vorher) await o.vorher(String(url));
      if (o.wirft) throw new Error('Netz weg');
      if (o.status) return antwortVon(o.status, { message: 'nein' });
      const h = (opt && opt.headers) || {};
      if (h.Authorization !== 'Bearer ' + SCHLUESSEL) return antwortVon(401, {});
      const u = new URL(url);
      if (u.origin !== 'https://api.sumup.com') return antwortVon(404, {});
      if (u.pathname === '/v2.1/merchants/MTEST/transactions/history') {
        const q = u.searchParams;
        let liste = alle.slice().sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
        if (!o.ohneZeitfilter && q.get('oldest_time')) liste = liste.filter((t) => Date.parse(t.timestamp) >= Date.parse(q.get('oldest_time')));
        if (!o.ohneZeitfilter && q.get('newest_time')) liste = liste.filter((t) => Date.parse(t.timestamp) <= Date.parse(q.get('newest_time')));
        if (q.get('oldest_ref')) liste = liste.slice(liste.findIndex((t) => t.id === q.get('oldest_ref')) + 1);
        const teil = liste.slice(0, seite);
        if (o.absteigendAb && String(url).includes('/history') && nr >= o.absteigendAb) teil.reverse();
        const links = liste.length > seite ? [{ rel: 'next', href: 'limit=' + seite + '&order=ascending&oldest_ref=' + teil[teil.length - 1].id }] : [];
        return antwortVon(200, { items: teil, links });
      }
      if (u.pathname === '/v2.1/merchants/MTEST/transactions') {
        f.details.push(u.searchParams.get('id'));
        const t = alle.find((x) => x.id === u.searchParams.get('id'));
        if (!t) return antwortVon(404, {});
        return antwortVon(200, Object.assign({}, t, { products: o.produkte ? o.produkte(t) : [] }));
      }
      return antwortVon(404, {});
    };
    f.aufrufe = [];
    f.details = [];
    return f;
  }
  /* Speicher mit etag für die reine Logik */
  const speicher = () => {
    const m = new Map();
    let v = 0;
    return {
      m,
      roh: (k) => (m.get(k) || {}).w,
      async get(k) { const e = m.get(k); return e ? JSON.parse(e.w) : null; },
      async getWithMetadata(k) { const e = m.get(k); return e ? { data: JSON.parse(e.w), etag: e.etag, metadata: {} } : null; },
      async setJSON(k, w, o) {
        o = o || {};
        const e = m.get(k);
        if (o.onlyIfNew && e) return { modified: false };
        if (o.onlyIfMatch && (!e || e.etag !== o.onlyIfMatch)) return { modified: false };
        const etag = '"s' + (++v) + '"';
        m.set(k, { w: JSON.stringify(w), etag });
        return { modified: true, etag };
      },
    };
  };
  const JETZT = Date.parse('2026-12-08T11:00:00Z');
  const lauf = (st, holen, extra) => sj.weiter(Object.assign({ jahr: 2026, store: st, holen, merchant: 'MTEST', apiKey: SCHLUESSEL, jetzt: JETZT }, extra || {}));
  const bisFertig = async (st, holen, extra, max) => {
    let r = null, n = 0;
    for (; n < (max || 40); n++) { r = await lauf(st, holen, extra); if (sj.zustandVon(r.zustand) !== 'laeuft') break; }
    return { r, etappen: n + 1 };
  };
  const zaehlwerte = (z) => JSON.stringify({ a: z.anzahl, t: z.tage, s: z.stunden, w: z.wochentage });

  /* Datensatz A: Seitenrand mitten in drei Zahlungen derselben Sekunde */
  const A = [
    zahlung('2026-08-14T10:15:00Z', 'POS'),                                                          // 1  Fr 12:15
    zahlung('2026-08-14T10:20:00Z', 'CASH'),                                                         // 2  Fr 12:20
    zahlung('2026-08-14T10:20:00Z', 'POS'),                                                          // 3  gleiche Zeit
    zahlung('2026-08-14T10:20:00Z', 'CASH'),                                                         // 4  gleiche Zeit, nächste Seite
    zahlung('2026-08-14T16:05:00Z', 'ECOM', { text: 'Grilln Chill Bestellung' }),                    // 5  online
    zahlung('2026-08-15T11:00:00Z', 'ECOM', { text: 'Grilln Chill Geschenkgutschein 50 EUR - Ayşe Yılmaz' }),
    zahlung('2026-08-15T11:05:00Z', 'ECOM', { text: 'Grilln Chill Burger-Pass 4 Menues - Max Muster' }),
    zahlung('2026-08-15T11:06:00Z', 'ECOM', { text: 'Grilln Chill Burger-Pass 4 Menues' }),
    zahlung('2026-08-15T11:30:00Z', 'POS', { type: 'REFUND' }),
    zahlung('2026-08-15T11:31:00Z', 'POS', { status: 'FAILED' }),
    zahlung('2026-08-15T11:32:00Z', 'CASH', { status: 'REFUNDED' }),
    zahlung('2026-08-15T11:40:00Z', 'POS'),                                                          // 12 Sa 13:40
    zahlung('2026-08-15T11:45:00Z', 'MOTO'),                                                         // 13 sonst
    zahlung('2026-08-21T10:10:00Z', 'POS'),                                                          // 14 Fr 12:10
  ];
  ok('Gutschein und Pass erkannt, Bestellung und Catering nicht', sj.istGutscheinOderPass('Grilln Chill Geschenkgutschein 50 EUR') && sj.istGutscheinOderPass('Grilln Chill Geschenkgutschein 25 EUR - Ayşe')
    && sj.istGutscheinOderPass('Grilln Chill Burger-Pass 4 Menues') && sj.istGutscheinOderPass('Grilln Chill Burger-Pass 4 Menues - Max Muster') && sj.istGutscheinOderPass('Grilln Chill Mein Pass 10 Menues')
    && !sj.istGutscheinOderPass('Grilln Chill Bestellung') && !sj.istGutscheinOderPass('Classic Burger, Pommes') && !sj.istGutscheinOderPass(null));
  ok('K1 Catering-Anzahlung wird ausgenommen (wie Gutscheine), Bestellung und Catering-Wort sonst nicht',
    sj.istGutscheinOderPass('Grilln Chill Catering-Anzahlung A-1') && sj.istGutscheinOderPass('Grilln Chill Catering-Anzahlung 2026-0042') && sj.istGutscheinOderPass('  Grilln Chill Catering-Anzahlung A-1')
    && !sj.istGutscheinOderPass('Grilln Chill Catering-Anzahlungen') && !sj.istGutscheinOderPass('Catering-Anzahlung A-1') && !sj.istGutscheinOderPass('Grilln Chill Catering'));
  ok('Pass-Muster 4: Passname über 40 Zeichen, mit und ohne Namen; Ähnliches bleibt Bestellung',
    sj.istGutscheinOderPass('Grilln Chill Burger-Pass Sommer Spezial Edition Extra Lang Name Limitiert 10 Menues')
    && sj.istGutscheinOderPass('Grilln Chill Burger-Pass Sommer Spezial Edition Extra Lang Name Limitiert 10 Menues - Max Muster')
    && !sj.istGutscheinOderPass('Grilln Chill 10 Menues') && !sj.istGutscheinOderPass('Grilln Chill Bestellung 10 Menues extra') && !sj.istGutscheinOderPass('Grilln Chill Burger-Pass 4 Menuesx'));

  let st = speicher();
  let su = sumupAttrappe(A);
  let erg = await lauf(st, su);
  let z = erg.zustand;
  const KEY = 'wrapped:sumup:2026';
  ok('SumUp: Schlüssel wrapped:sumup:2026, Version 1', sj.KEY(2026) === KEY && st.m.has(KEY) && z.v === 1);
  ok('SumUp: Seitenwechsel über links (5 Seiten), danach fertig', su.aufrufe.filter((u) => u.includes('/history')).length === 5 && z.fertig === true && sj.zustandVon(z) === 'fertig', su.aufrufe.length + ' ' + JSON.stringify(z.anzahl));
  const erste = new URL(su.aufrufe[0]);
  ok('SumUp: Abfrage aufsteigend, 100 je Seite, nur erfolgreiche Zahlungen, Jahr in Berlin-Zeit', erste.searchParams.get('order') === 'ascending' && erste.searchParams.get('limit') === '100'
    && erste.searchParams.getAll('statuses[]').join() === 'SUCCESSFUL' && erste.searchParams.getAll('types[]').join() === 'PAYMENT'
    && erste.searchParams.get('oldest_time') === '2025-12-31T23:00:00.000Z' && erste.searchParams.get('newest_time') === '2026-12-07T22:59:59.999Z', su.aufrufe[0]);
  ok('SumUp: Zählung nach Zahlart (Gutschein, Pässe, REFUND, FAILED, REFUNDED nicht)', JSON.stringify(z.anzahl) === '{"POS":4,"CASH":2,"ECOM":1,"sonst":1}', JSON.stringify(z.anzahl));
  ok('SumUp: Tage [gesamt, truck] in Berlin-Zeit', JSON.stringify(z.tage) === '{"2026-08-14":[5,4],"2026-08-15":[2,2],"2026-08-21":[1,1]}', JSON.stringify(z.tage));
  ok('SumUp: Stunden nur Truck (12 Uhr: 5, 13 Uhr: 2, online um 18 Uhr nicht)', z.stunden.length === 24 && z.stunden[12] === 5 && z.stunden[13] === 2 && z.stunden[18] === 0 && z.stunden.reduce((a, b) => a + b, 0) === 7);
  ok('SumUp: Wochentage gesamt (Freitag 6, Samstag 2)', z.wochentage.length === 7 && z.wochentage[5] === 6 && z.wochentage[6] === 2 && z.wochentage.reduce((a, b) => a + b, 0) === 8);
  ok('SumUp: bis = letzte Zahlung, amRand = ihr Code, produkte null', z.bis === '2026-08-21T10:10:00.000Z' && z.amRand.join() === 'TC000014' && z.produkte === null);
  const REFERENZ = zaehlwerte(z);
  const gespeichert = st.roh(KEY);
  ok('SumUp: Zustand ohne IDs, Mails, Beträge, Beschreibungen, Kartentyp', !/tx-id|geheim|@|47\.11|4711|Classic Burger, Pommes|Ayşe|Max Muster|VISA|contactless|amount|product_summary|Grilln Chill|history|oldest_ref/.test(gespeichert), gespeichert.slice(0, 300));
  ok('SumUp: Zustand ohne weiter-Link (oldest_ref wäre eine SumUp-Kennung)', !('weiter' in z) || z.weiter === null || z.weiter === false);
  const oeff = sj.fuerAntwort(z);
  ok('SumUp öffentlich: nur Zählwerte und Zustand', oeff.zustand === 'fertig' && oeff.anzahl === 8 && oeff.bis === '2026-08-21' && oeff.bar === 29 && oeff.fehler === null
    && !/TC0|tx-id|@|47\.11|amRand|stunden|tage/.test(JSON.stringify(oeff)), JSON.stringify(oeff));
  ok('SumUp öffentlich: ohne Zustand „nie“', sj.fuerAntwort(null).zustand === 'nie' && sj.fuerAntwort(null).anzahl === 0);

  // K1: Catering-Anzahlung zählt nie, steht aber am Rand (kein Doppelzählen beim Fortsetzen)
  const K1 = [
    zahlung('2026-09-01T10:00:00Z', 'POS'),
    zahlung('2026-09-02T10:00:00Z', 'ECOM', { text: 'Grilln Chill Catering-Anzahlung 2026-0042' }),
  ];
  z = (await lauf(speicher(), sumupAttrappe(K1))).zustand;
  ok('K1: Catering-Anzahlung zählt nicht (ECOM 0, Tag und Woche ohne sie), bis und amRand tragen sie',
    z.anzahl.ECOM === 0 && z.anzahl.POS === 1 && z.tage['2026-09-02'] === undefined && z.wochentage.reduce((a, b) => a + b, 0) === 1
    && z.bis === '2026-09-02T10:00:00.000Z' && z.amRand.length === 1, JSON.stringify(z));

  // Ein späterer Abgleich holt nur das Neue, ab bis
  const vorher = su.aufrufe.length;
  A.push(zahlung('2026-11-06T17:00:00Z', 'CASH'));   // Fr 18:00
  erg = await lauf(st, su, { jetzt: JETZT + 3600000 });
  const neueAbfrage = new URL(su.aufrufe[vorher]);
  ok('SumUp: späterer Abgleich beginnt bei bis und zählt nur das Neue', neueAbfrage.searchParams.get('oldest_time') === '2026-08-21T10:10:00.000Z'
    && erg.zustand.anzahl.CASH === 3 && erg.zustand.anzahl.POS === 4 && erg.zustand.tage['2026-11-06'][1] === 1 && erg.zustand.tage['2026-08-21'][0] === 1, su.aufrufe[vorher] + ' ' + JSON.stringify(erg.zustand.anzahl));
  A.pop();

  // Abbruch nach jeder Seite (falsche Uhr, 1 s je Abruf, Budget 1 s): gleiche Zählung
  let uhrSu = 0;
  const t0su = ECHT();
  st = speicher();
  su = sumupAttrappe(A, { vorher: async () => { uhrSu += 1000; } });
  const budget = { uhr: () => uhrSu, budgetMs: 1000 };
  erg = await lauf(st, su, Object.assign({ start: uhrSu }, budget));
  ok('Zeitbudget: erste Etappe endet nach einer Seite, Zustand „läuft“', su.aufrufe.length === 1 && erg.zustand.fertig === false && sj.zustandVon(erg.zustand) === 'laeuft'
    && sj.fuerAntwort(erg.zustand).zustand === 'laeuft' && erg.zustand.amRand.join() === 'TC000002,TC000003', su.aufrufe.length + ' ' + JSON.stringify(erg.zustand.amRand));
  const etappen = [];
  for (let i = 0; i < 20 && sj.zustandVon(erg.zustand) === 'laeuft'; i++) {
    erg = await lauf(st, su, Object.assign({ start: uhrSu }, budget));
    etappen.push(erg.zustand.anzahl.CASH + erg.zustand.anzahl.POS);
  }
  ok('Fortsetzen über oldest_time = bis: Rand mit gleicher Sekunde nicht doppelt', su.aufrufe.some((u, i) => i > 0 && new URL(u).searchParams.get('oldest_time') === '2026-08-14T10:20:00.000Z') && etappen[0] === 4, etappen.join());
  ok('Fortsetzen: nach ' + (etappen.length + 1) + ' Etappen gleiche Zählung wie in einem Lauf', zaehlwerte(erg.zustand) === REFERENZ && erg.zustand.fertig === true, zaehlwerte(erg.zustand));
  ok('Zeitbudget: kein echtes Warten', ECHT() - t0su < 1500, (ECHT() - t0su) + ' ms');
  const abrufeVorher = su.aufrufe.length;
  erg = await lauf(st, su, { start: 0, uhr: () => 5000, budgetMs: 1000 });
  ok('Zeitbudget schon verbraucht: kein Abruf, Stand unverändert', su.aufrufe.length === abrufeVorher && zaehlwerte(erg.zustand) === REFERENZ, (su.aufrufe.length - abrufeVorher) + ' Abrufe');

  // Zeitrahmen der ganzen Etappe: Frist je Abruf aus der Restzeit, auch das Lesen des Körpers
  ok('Etappe hat eine feste Obergrenze unter dem Function-Limit', typeof sj.GRENZEN.etappeMs === 'number' && sj.GRENZEN.etappeMs <= 8500 && sj.GRENZEN.etappeMs > sj.GRENZEN.zeitMs, String(sj.GRENZEN.etappeMs));
  st = speicher();
  const langsamerKoerper = async (url, opt) => ({ ok: true, status: 200, json: () => new Promise((fertig, ab) => {
    const t = setTimeout(() => fertig({ items: [], links: [] }), 2500);
    opt.signal.addEventListener('abort', () => { clearTimeout(t); ab(new Error('abgebrochen')); });
  }) });
  const tKoerper = ECHT();
  erg = await lauf(st, langsamerKoerper, { uhr: ECHT, grenzeMs: 1000 });
  const dauerKoerper = ECHT() - tKoerper;
  ok('Zeitrahmen: langsamer Körper wird nach der Restzeit (1 s) abgebrochen, nicht nach 3 s', dauerKoerper < 1500 && erg.zustand.fehler === 'nicht_erreichbar', dauerKoerper + ' ms ' + erg.zustand.fehler);
  su = sumupAttrappe(A);
  erg = await lauf(speicher(), su, { uhr: () => 7800, start: 0, budgetMs: 99999, grenzeMs: 8500 });
  ok('Zeitrahmen: unter 0,8 s Restzeit keine neue Seite', su.aufrufe.length === 0 && erg.zustand.anzahl.POS === 0, su.aufrufe.length + ' Abrufe');
  su = sumupAttrappe(A);
  erg = await lauf(speicher(), su, { uhr: () => 7600, start: 0, budgetMs: 99999, grenzeMs: 8500 });
  ok('Zeitrahmen: ab 0,8 s Restzeit wird noch abgerufen', su.aufrufe.length >= 1, su.aufrufe.length + ' Abrufe');


  // Schlimmster Fall einer Etappe: letzte Seite beginnt am Ende der Zugabe und
  // braucht die volle Frist; dazu Speichern. Muss unter dem 10-s-Limit bleiben.
  ok('Etappe bleibt im Function-Limit: Budget + Zugabe + Frist je Abruf höchstens 9 s',
    sj.GRENZEN.zeitMs + sj.GRENZEN.leerZugabeMs + sj.GRENZEN.abrufMs <= 9000,
    String(sj.GRENZEN.zeitMs + sj.GRENZEN.leerZugabeMs + sj.GRENZEN.abrufMs));

  // Eine Seite ohne Neues: kurze Zugabe über das Budget, aber nie endlos
  st = speicher();
  await lauf(st, sumupAttrappe([A[0]]));
  let klebrig = 0;
  uhrSu = 0;
  const klebt = async () => { klebrig++; uhrSu += 1000; return antwortVon(200, { items: [A[0]], links: [{ rel: 'next', href: 'limit=1&oldest_ref=x' }] }); };
  erg = await lauf(st, klebt, { uhr: () => uhrSu, start: 0, budgetMs: 1000 });
  ok('Seite ohne Neues: eine Seite in der Zugabe von 0,5 s, dann Schluss, nichts doppelt', klebrig === 2 && erg.zustand.anzahl.POS === 1 && sj.zustandVon(erg.zustand) === 'laeuft', klebrig + ' Abrufe');

  // etag: zwei gleichzeitige Abgleiche zählen nicht doppelt
  st = speicher();
  su = sumupAttrappe(A);
  let [e1, e2] = await Promise.all([lauf(st, su), lauf(st, su)]);
  ok('etag: zwei Erstläufe gleichzeitig, einer verliert und bekommt den Stand', (e1.konflikt === true) !== (e2.konflikt === true), JSON.stringify([e1.konflikt, e2.konflikt]));
  ok('etag: Zählung trotzdem einfach', zaehlwerte(JSON.parse(st.roh(KEY))) === REFERENZ, st.roh(KEY).slice(0, 200));
  st = speicher();
  uhrSu = 0;
  su = sumupAttrappe(A, { vorher: async () => { uhrSu += 1000; } });
  await lauf(st, su, Object.assign({ start: 0 }, budget));
  // Während Lauf B auf SumUp wartet, rechnet Lauf A alles fertig und speichert
  let andere = null;
  su = sumupAttrappe(A, { vorher: async () => { if (!andere) { andere = lauf(st, sumupAttrappe(A)); await andere; } } });
  const verlierer = await lauf(st, su);
  ok('etag: Fortsetzung gleichzeitig (onlyIfMatch), Verlierer bekommt den gespeicherten Stand', verlierer.konflikt === true && (await andere).konflikt !== true && JSON.stringify(verlierer.zustand) === st.roh(KEY));
  ok('etag: Fortsetzung gleichzeitig zählt einfach', zaehlwerte(JSON.parse(st.roh(KEY))) === REFERENZ);

  // Fehler
  for (const [status, code] of [[401, 'nicht_erlaubt'], [403, 'nicht_erlaubt'], [500, 'nicht_erreichbar'], [429, 'nicht_erreichbar']]) {
    st = speicher();
    erg = await lauf(st, sumupAttrappe(A, { status }));
    ok('SumUp ' + status + ' -> fehler ' + code + ', gespeichert, nichts gezählt', erg.zustand.fehler === code && sj.zustandVon(erg.zustand) === 'fehler' && sj.fuerAntwort(erg.zustand).fehler === code
      && JSON.parse(st.roh(KEY)).fehler === code && JSON.stringify(erg.zustand.anzahl) === '{"POS":0,"CASH":0,"ECOM":0,"sonst":0}');
  }
  erg = await lauf(speicher(), sumupAttrappe(A, { wirft: true }));
  ok('SumUp nicht erreichbar (Netzfehler) -> nicht_erreichbar', erg.zustand.fehler === 'nicht_erreichbar');
  su = sumupAttrappe(A);
  st = speicher();
  erg = await lauf(st, su, { apiKey: '' });
  ok('Ohne Schlüssel kein Abruf -> nicht_eingerichtet, gespeichert', erg.zustand.fehler === 'nicht_eingerichtet' && su.aufrufe.length === 0 && sj.zustandVon(erg.zustand) === 'fehler'
    && sj.fuerAntwort(erg.zustand).fehler === 'nicht_eingerichtet' && JSON.parse(st.roh(KEY)).fehler === 'nicht_eingerichtet' && sj.fuerAntwort(JSON.parse(st.roh(KEY))).fehler === 'nicht_eingerichtet', erg.zustand.fehler);
  erg = await lauf(speicher(), su, { merchant: '' });
  ok('Ohne Händlercode kein Abruf -> nicht_eingerichtet', erg.zustand.fehler === 'nicht_eingerichtet' && su.aufrufe.length === 0);

  // I1: SumUp liefert eine Folgeseite absteigend -> nichts von dieser Seite zählen, Fehler reihenfolge
  st = speicher();
  su = sumupAttrappe(A, { absteigendAb: 2 });
  erg = await lauf(st, su);
  ok('Reihenfolge: zweite Seite absteigend -> Fehler reihenfolge, gespeichert, nicht fertig', erg.zustand.fehler === 'reihenfolge' && sj.zustandVon(erg.zustand) === 'fehler' && erg.zustand.fertig === false
    && sj.fuerAntwort(erg.zustand).fehler === 'reihenfolge' && JSON.parse(st.roh(KEY)).fehler === 'reihenfolge', JSON.stringify(erg.zustand.fehler));
  ok('Reihenfolge: Stand vor der Seite bleibt (nur die erste Seite gezählt), kein Weiterlesen', su.aufrufe.filter((u) => u.includes('/history')).length === 2
    && JSON.stringify(erg.zustand.anzahl) === '{"POS":2,"CASH":1,"ECOM":0,"sonst":0}' && erg.zustand.bis === '2026-08-14T10:20:00.000Z', JSON.stringify(erg.zustand.anzahl) + ' ' + erg.zustand.bis);
  st = speicher();
  su = sumupAttrappe(A, { absteigendAb: 1 });
  erg = await lauf(st, su);
  ok('Reihenfolge: schon die erste Seite absteigend -> nichts gezählt, Fehler reihenfolge', erg.zustand.fehler === 'reihenfolge' && erg.zustand.bis === null && erg.zustand.anzahl.POS === 0 && erg.zustand.anzahl.CASH === 0);
  st = speicher();
  su = sumupAttrappe(A, { absteigendAb: 2 });
  await lauf(st, su);
  erg = await lauf(st, sumupAttrappe(A));
  ok('Reihenfolge: nächster Lauf mit richtiger Reihenfolge räumt den Fehler weg, gleiche Zählung', erg.zustand.fehler === null && zaehlwerte(erg.zustand) === REFERENZ);

  // 7: nur fertige Tage lesen (Ende = Berliner Mitternacht von heute)
  const H = [zahlung('2026-12-07T10:00:00Z', 'POS'), zahlung('2026-12-08T09:00:00Z', 'POS'), zahlung('2026-12-08T10:30:00Z', 'CASH')];
  st = speicher();
  su = sumupAttrappe(H, { ohneZeitfilter: true });
  erg = await lauf(st, su);
  ok('Heute wird nicht gelesen: nur der 07.12. zählt, bis = 07.12.', erg.zustand.anzahl.POS === 1 && erg.zustand.anzahl.CASH === 0 && erg.zustand.tage['2026-12-08'] === undefined
    && sj.fuerAntwort(erg.zustand).bis === '2026-12-07' && erg.zustand.fertig === true, JSON.stringify(erg.zustand.anzahl) + ' ' + JSON.stringify(erg.zustand.tage));
  ok('Heute nicht gelesen: newest_time = Mitternacht minus 1 ms (22:59:59.999 UTC)', new URL(su.aufrufe[0]).searchParams.get('newest_time') === '2026-12-07T22:59:59.999Z', su.aufrufe[0]);
  erg = await lauf(st, sumupAttrappe(H, { ohneZeitfilter: true }), { jetzt: JETZT + 86400000 });
  ok('Am nächsten Tag: Zahlungen vom 08.12. werden nachgeholt, nichts übersprungen', erg.zustand.anzahl.POS === 2 && erg.zustand.anzahl.CASH === 1 && erg.zustand.tage['2026-12-08'][0] === 2 && sj.fuerAntwort(erg.zustand).bis === '2026-12-08', JSON.stringify(erg.zustand.anzahl));
  st = speicher();
  await lauf(st, sumupAttrappe(A, { status: 503 }));
  erg = await lauf(st, sumupAttrappe(A));
  ok('Nach einem Fehler: nächster Lauf räumt den Fehler weg und zählt', erg.zustand.fehler === null && zaehlwerte(erg.zustand) === REFERENZ);

  // Berlin-Zeit an Jahres- und Sommerzeitgrenze; Fenster prüft die Logik selbst
  const B = [
    zahlung('2025-12-31T22:59:59Z', 'POS'),   // 31.12.2025 23:59:59 Berlin
    zahlung('2025-12-31T23:00:00Z', 'POS'),   // 01.01.2026 00:00 Berlin (Donnerstag)
    zahlung('2026-03-29T00:30:00Z', 'POS'),   // 01:30 MEZ (Sonntag)
    zahlung('2026-03-29T01:30:00Z', 'POS'),   // 03:30 MESZ
    zahlung('2026-10-25T00:30:00Z', 'POS'),   // 02:30 MESZ
    zahlung('2026-10-25T01:30:00Z', 'CASH'),  // 02:30 MEZ
  ];
  z = (await lauf(speicher(), sumupAttrappe(B, { ohneZeitfilter: true, seite: 10 }))).zustand;
  ok('Berlin 2026: 31.12.2025 23:59 nicht, 01.01.2026 00:00 ja', z.tage['2025-12-31'] === undefined && JSON.stringify(z.tage['2026-01-01']) === '[1,1]' && z.stunden[0] === 1 && z.wochentage[4] === 1, JSON.stringify(z.tage));
  ok('Berlin 2026: Sommerzeit-Beginn 01:30 und 03:30, Ende zweimal 02:30', JSON.stringify(z.tage['2026-03-29']) === '[2,2]' && z.stunden[1] === 1 && z.stunden[3] === 1 && z.stunden[2] === 2 && JSON.stringify(z.tage['2026-10-25']) === '[2,2]' && z.wochentage[0] === 4, JSON.stringify(z.stunden));
  su = sumupAttrappe(B, { ohneZeitfilter: true, seite: 10 });
  z = (await sj.weiter({ jahr: 2025, store: speicher(), holen: su, merchant: 'MTEST', apiKey: SCHLUESSEL, jetzt: JETZT })).zustand;
  ok('Berlin 2025: nur 31.12.2025 23:59, Mittwoch 23 Uhr; Fenster bis 31.12. 24:00', JSON.stringify(z.tage) === '{"2025-12-31":[1,1]}' && z.stunden[23] === 1 && z.wochentage[3] === 1 && z.fertig === true
    && new URL(su.aufrufe[0]).searchParams.get('oldest_time') === '2024-12-31T23:00:00.000Z' && new URL(su.aufrufe[0]).searchParams.get('newest_time') === '2025-12-31T22:59:59.999Z', su.aufrufe[0]);

  // 2: Am Jahresende aufhören (aufsteigend: erste Zahlung ab 1.1. beendet die Etappe)
  const E = [
    zahlung('2025-12-30T11:00:00Z', 'POS'),
    zahlung('2025-12-31T22:59:59Z', 'POS'),
    zahlung('2026-01-02T11:00:00Z', 'POS'),
    zahlung('2026-01-03T11:00:00Z', 'POS'),
  ];
  su = sumupAttrappe(E, { ohneZeitfilter: true, seite: 1 });
  z = (await sj.weiter({ jahr: 2025, store: speicher(), holen: su, merchant: 'MTEST', apiKey: SCHLUESSEL, jetzt: JETZT })).zustand;
  ok('Jahresende: Seitenwechsel über den 31.12. endet beim ersten Treffer im Folgejahr, fertig', su.aufrufe.filter((u) => u.includes('/history')).length === 3 && z.fertig === true && z.offen === false
    && z.anzahl.POS === 2 && sj.zustandVon(z) === 'fertig', su.aufrufe.length + ' ' + JSON.stringify(z.anzahl));

  // Artikel-Probe: höchstens 20 Einzelabrufe, über das Jahr verteilt, höchstens 15 Namen
  const C = [];
  for (let i = 0; i < 61; i++) C.push(zahlung(new Date(Date.parse('2026-01-03T11:00:00Z') + i * 5.6 * 86400000).toISOString(), i % 3 ? 'POS' : 'CASH'));
  C.push(zahlung('2026-06-01T10:00:00Z', 'ECOM', { text: 'Grilln Chill Bestellung' }));
  su = sumupAttrappe(C, { seite: 25, produkte: (t) => (Number(t.transaction_code.slice(2)) % 4 === 0 ? [] : [{ name: 'Artikel ' + (Number(t.transaction_code.slice(2)) % 23), quantity: 2, price: 9.5, id: 'prod-geheim' }, { name: '  Pommes\u0007 <b>', quantity: 1 }]) });
  st = speicher();
  z = (await lauf(st, su)).zustand;
  const monate = new Set(su.details.map((id) => C.find((t) => t.id === id).timestamp.slice(0, 7)));
  const geprobt = su.details.map((id) => C.find((t) => t.id === id));
  ok('Probe: 20 Einzelabrufe, nur Truck-Zahlungen, über mindestens 10 Monate verteilt', su.details.length === 20 && geprobt.every((t) => t.payment_type !== 'ECOM') && monate.size >= 10, su.details.length + ' ' + [...monate].join());
  ok('Probe: geprüft, mit Produkten, höchstens 15 Namen', z.probe && z.probe.geprueft === 20 && z.probe.mitProdukten === geprobt.filter((t) => Number(t.transaction_code.slice(2)) % 4 !== 0).length
    && Object.keys(z.probe.beispiele).length <= 15 && z.probe.beispiele.Pommes >= 1, JSON.stringify(z.probe));
  ok('Probe: Namen ohne Steuerzeichen und spitze Klammern, ohne Preise und IDs', !/prod-geheim|9\.5|price|<|\u0007/.test(st.roh(KEY)));
  ok('Probe öffentlich: Namen nach Häufigkeit, höchstens 15', (() => { const p = sj.fuerAntwort(z).probe; return p && p.geprueft === 20 && Array.isArray(p.beispiele) && p.beispiele.length <= 15 && p.beispiele[0] === 'Pommes'; })(), JSON.stringify(sj.fuerAntwort(z).probe));
  const nDetails = su.details.length;
  C.push(zahlung('2026-12-07T12:00:00Z', 'POS'));
  await lauf(st, su, { jetzt: JETZT + 60000 });
  ok('Probe nur beim ersten Abgleich des Jahres', su.details.length === nDetails);
  st = speicher();
  su = sumupAttrappe(C.slice(0, 20), { seite: 25, produkte: () => [] });
  z = (await lauf(st, su)).zustand;
  ok('Probe ohne Artikel: mitProdukten 0, öffentlich „nein“ ableitbar', z.probe.geprueft > 0 && z.probe.mitProdukten === 0 && sj.fuerAntwort(z).probe.beispiele.length === 0);

  // Auswertung und Barquote
  const aus = sj.auswertung({ v: 1, fertig: true, anzahl: { POS: 60, CASH: 39, ECOM: 20, sonst: 1 },
    tage: { '2026-08-14': [30, 25], '2026-08-21': [30, 28], '2026-09-04': [10, 0] }, stunden: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 40, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], wochentage: [0, 50, 0, 0, 0, 50, 20] });
  ok('Auswertung: Gesamt, Truck, Tage mit Truck-Zahlung', aus.gesamt === 120 && aus.truck === 100 && aus.online === 20 && aus.cash === 39 && aus.pos === 60 && aus.tageTruck === 2);
  ok('Auswertung: Gleichstand Tag -> früherer, Wochentag -> Montag, Stunde -> frühere', aus.bestertag.datum === '2026-08-14' && aus.bestertag.n === 30 && aus.wochentag.tag === 1 && aus.stunde.stunde === 11 && nah(aus.bar, 0.39));
  ok('Auswertung ohne Zustand: null', sj.auswertung(null) === null);

  /* ---- Folien mit SumUp ---- */
  const suVoll = () => ({ fertig: true, gesamt: 18230, truck: 17540, online: 690, pos: 10300, cash: 7190, sonst: 50, tageTruck: 168,
    bestertag: { datum: '2026-08-14', n: 412 }, wochentag: { tag: 6, n: 4100, anteil: 4100 / 18230 }, stunde: { stunde: 12, n: 3300 }, bar: 7190 / 17540 });
  const mitSu = (fn) => { const d = voll(); d.sumup = suVoll(); if (fn) fn(d); return d; };
  const ALLE19 = 'start,bestellungen,burger,pommes,tage,bestertag,wochentag,stunde,events,km,orte,nummer1,liefern,beilage,doppelt,bar,google,highlight,ende';
  ok('Folien mit SumUp: alle 19 in der Reihenfolge des Auftrags', ids(mitSu()) === ALLE19, ids(mitSu()));
  const fs2 = bw.folien(mitSu());
  ok('Folie bestellungen: 18.230, Satz, aus meiner Kasse', f('bestellungen', fs2).gross === '18.230' && f('bestellungen', fs2).text === 'Bestellungen habe ich 2026 für euch fertig gemacht.' && f('bestellungen', fs2).quelle === 'aus meiner Kasse');
  ok('Folie bestertag: „14. August“, 412 Bestellungen', f('bestertag', fs2).gross === '14. August' && f('bestertag', fs2).text === 'war mein stärkster Tag: 412 Bestellungen.' && f('bestertag', fs2).quelle === 'aus meiner Kasse');
  ok('Folie bestertag: 1. September, 1.234 Bestellungen', (() => { const x = f('bestertag', bw.folien(mitSu((d) => { d.sumup.bestertag = { datum: '2026-09-01', n: 1234 }; }))); return x.gross === '1. September' && x.text === 'war mein stärkster Tag: 1.234 Bestellungen.'; })());
  ok('Folie wochentag: SumUp vor Shop (Samstag), Quelle Kasse', f('wochentag', fs2).gross === 'Samstag' && f('wochentag', fs2).quelle === 'aus meiner Kasse' && f('wochentag', fs2).text === 'war euer Burger-Tag. Da habt ihr am meisten bestellt.');
  ok('Folie stunde: „12 Uhr“, Satz, Kasse', f('stunde', fs2).gross === '12 Uhr' && f('stunde', fs2).text === 'Um diese Zeit war bei mir am meisten los.' && f('stunde', fs2).quelle === 'aus meiner Kasse');
  ok('Folie bar: 41 %, Satz, Kasse', f('bar', fs2).gross === '41 %' && f('bar', fs2).text === 'habt ihr bei mir bar bezahlt. Der Rest lief über Karte und Handy.' && f('bar', fs2).quelle === 'aus meiner Kasse');
  ok('Folie tage: Kubis Eingabe hat Vorrang (142, ohne Quelle)', f('tage', fs2).gross === '142' && !f('tage', fs2).quelle);
  ok('Folie tage: ohne Eingabe aus SumUp (168 Tage mit Truck-Zahlung, Kasse)', (() => { const x = f('tage', bw.folien(mitSu((d) => { d.eingaben.tage = null; }))); return x && x.gross === '168' && x.text === 'Tage stand ich für euch auf der Straße.' && x.quelle === 'aus meiner Kasse'; })());
  ok('Folie tage: Eingabe 0 zählt als leer, SumUp springt ein', f('tage', bw.folien(mitSu((d) => { d.eingaben.tage = 0; }))).gross === '168');
  ok('Folie tage: ohne Eingabe und ohne Truck-Tag keine Folie', !ids(mitSu((d) => { d.eingaben.tage = null; d.sumup.tageTruck = 0; })).split(',').includes('tage'));
  const ohneSu = 'start,burger,pommes,tage,wochentag,events,km,orte,nummer1,liefern,beilage,doppelt,google,highlight,ende';
  ok('SumUp unter 100 Bestellungen: keine SumUp-Folie, Wochentag aus dem Shop', ids(mitSu((d) => { d.sumup.gesamt = 99; })) === ohneSu && f('wochentag', bw.folien(mitSu((d) => { d.sumup.gesamt = 99; }))).quelle === 'aus euren Online-Bestellungen');
  ok('SumUp ab 100 Bestellungen: Folien da', ids(mitSu((d) => { d.sumup.gesamt = 100; })) === ALLE19);
  ok('SumUp nicht fertig: keine SumUp-Folie', ids(mitSu((d) => { d.sumup.fertig = false; })) === ohneSu);
  ok('Folie stunde: Truck 99 nein, 100 ja', !ids(mitSu((d) => { d.sumup.truck = 99; })).split(',').includes('stunde') && ids(mitSu((d) => { d.sumup.truck = 100; })).split(',').includes('stunde'));
  ok('Folie bar: nur mit Bar UND Karte', !ids(mitSu((d) => { d.sumup.cash = 0; d.sumup.bar = 0; })).split(',').includes('bar') && !ids(mitSu((d) => { d.sumup.pos = 0; })).split(',').includes('bar'));
  ok('Folie bar: 0,4 % zeigt 1 %, 99,6 % zeigt 99 %', f('bar', bw.folien(mitSu((d) => { d.sumup.bar = 0.004; }))).gross === '1 %' && f('bar', bw.folien(mitSu((d) => { d.sumup.bar = 0.996; }))).gross === '99 %');
  ok('Folien mit SumUp: kein Gedankenstrich, kein Umsatz', bw.folien(mitSu()).every((x) => ohneStrich(JSON.stringify(x))) && !/Umsatz|€|revenue|amount/.test(JSON.stringify(bw.folien(mitSu()))));

  /* ---- Function: POST { jahr, sumup: 'weiter' } und GET ---- */
  process.env.SUMUP_API_KEY = SCHLUESSEL;
  process.env.SUMUP_MERCHANT_CODE = 'MTEST';
  const D = [];
  for (const d of tw.tageVonBis('2026-09-01', '2026-11-30')) {
    const w = wtag(d);
    if (w === 0) continue;
    const n = w === 5 ? 3 : 1;
    // 10:0x und 10:3x UTC: bis 24.10. 12 Uhr, danach 11 Uhr in Berlin
    for (let i = 0; i < n; i++) D.push(zahlung(d + 'T10:' + (w === 5 ? '0' : '3') + i + ':00Z', i === 1 ? 'CASH' : 'POS'));
    if (w === 3) D.push(zahlung(d + 'T17:30:00Z', 'ECOM', { text: 'Grilln Chill Bestellung' }));
  }
  D.push(zahlung('2026-10-16T10:30:00Z', 'ECOM', { text: 'Grilln Chill Geschenkgutschein 50 EUR - Ayşe Yılmaz' }));
  const erwartetD = D.filter((t) => !/Geschenkgutschein/.test(t.product_summary));
  const truckD = erwartetD.filter((t) => t.payment_type !== 'ECOM');
  const freitage = new Set(erwartetD.filter((t) => wtag(t.timestamp.slice(0, 10)) === 5).map((t) => t.timestamp.slice(0, 10)));
  su = sumupAttrappe(D, { seite: 50 });
  const fetchVorher = global.fetch;
  global.fetch = su;
  daten.delete('cockpit|' + KEY);
  daten.set('cockpit|wrapped:eingaben:2026', JSON.stringify({ burger: 6480 }));

  ip++;
  r = await post(wrapped, { jahr: 2026, sumup: 'weiter' }, null, { 'x-gnc-sitzung': tokenStaff });
  ok('SumUp-Abgleich: Personal -> 403, kein Abruf', r.s === 403 && su.aufrufe.length === 0);
  ip++;
  r = await post(wrapped, { jahr: 2026, sumup: 'weiter' });
  ok('SumUp-Abgleich: ohne Sitzung -> 401, kein Abruf', r.s === 401 && su.aufrufe.length === 0);
  ip++;
  r = await post(wrapped, { jahr: 2026, sumup: 'los' }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('SumUp-Abgleich: unbekannter Wert -> 400', r.s === 400 && r.d.error === 'bad_sumup' && su.aufrufe.length === 0);
  ip++;
  const vorEingaben = daten.get('cockpit|wrapped:eingaben:2026');
  r = await post(wrapped, { jahr: 2026, sumup: 'weiter' }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('SumUp-Abgleich als Admin -> 200, Stand fertig, Kubis Zahlen unberührt', r.s === 200 && r.d.ok === true && r.d.jahr === 2026 && r.d.sumup && r.d.sumup.zustand === 'fertig'
    && r.d.sumup.anzahl === erwartetD.length && daten.get('cockpit|wrapped:eingaben:2026') === vorEingaben, r.roh.slice(0, 300));
  ok('SumUp-Abgleich: Schlüssel nur im Kopf an SumUp, nie in der Antwort', !r.roh.includes(SCHLUESSEL) && !r.roh.includes('MTEST') && su.aufrufe.every((u) => !u.includes(SCHLUESSEL)));
  ok('SumUp-Abgleich: Antwort ohne IDs, Codes, Mails, Beträge', !/tx-id|TC0|@|47\.11|Ayşe|amount|Classic Burger, Pommes/.test(r.roh), r.roh.slice(0, 300));
  ok('SumUp-Abgleich: Zustand nur in cockpit wrapped:sumup:2026', daten.has('cockpit|' + KEY) && !/tx-id|@|47\.11|Ayşe/.test(daten.get('cockpit|' + KEY)));
  const nachPost = su.aufrufe.length;
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  ok('GET: SumUp-Stand dabei, kein Abruf bei SumUp', r.s === 200 && r.d.sumup && r.d.sumup.zustand === 'fertig' && su.aufrufe.length === nachPost, r.roh.slice(0, 200));
  const fl3 = r.d.folien;
  ok('GET: Folien mit SumUp in fester Reihenfolge', fl3.map((x) => x.id).join() === 'start,bestellungen,burger,tage,bestertag,wochentag,stunde,nummer1,liefern,beilage,doppelt,bar,google,ende', fl3.map((x) => x.id).join());
  ok('GET: bestellungen = alle Zahlungen ohne Gutschein', f('bestellungen', fl3).gross === bw.zahl(erwartetD.length));
  ok('GET: tage aus SumUp = Tage mit Truck-Zahlung', f('tage', fl3).gross === String(new Set(truckD.map((t) => t.timestamp.slice(0, 10))).size) && f('tage', fl3).quelle === 'aus meiner Kasse');
  ok('GET: Freitag stärkster Wochentag, 12 Uhr stärkste Stunde, bester Tag ein Freitag', f('wochentag', fl3).gross === 'Freitag' && f('stunde', fl3).gross === '12 Uhr' && freitage.has(fl3.find((x) => x.id === 'bestertag').datum));
  ok('GET: Barquote = CASH durch Truck', f('bar', fl3).gross === bw.prozent(truckD.filter((t) => t.payment_type === 'CASH').length / truckD.length, 1, 99));
  ok('GET: Antwort ohne SumUp-Rohdaten', !/tx-id|TC0|kubi\.kasse|47\.11|amRand|Ayşe|VISA|contactless/.test(r.roh), (r.roh.match(/tx-id|TC0|kubi\.kasse|47\.11|amRand|Ayşe|VISA|contactless/) || [''])[0]);
  daten.set('cockpit|wrapped:eingaben:2026', JSON.stringify({ burger: 6480, tage: 142 }));
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  ok('GET: Kubis tage haben Vorrang vor SumUp', f('tage', r.d.folien).gross === '142' && !f('tage', r.d.folien).quelle);

  // 8: Lesefehler beim GET wird nicht verschluckt
  kaputtKey.add('cockpit|' + KEY);
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  ok('GET: SumUp-Stand nicht lesbar -> sumup.fehler "lesen", Zustand fehler, Rest läuft', r.s === 200 && r.d.sumup && r.d.sumup.fehler === 'lesen' && r.d.sumup.zustand === 'fehler' && r.d.sumup.aktualisiert === null
    && Array.isArray(r.d.folien) && r.d.folien.length > 0, r.roh.slice(0, 200));
  ok('GET: bei Lesefehler keine SumUp-Folien', !r.d.folien.some((x) => ['bestellungen', 'bestertag', 'stunde', 'bar'].includes(x.id)));
  kaputtKey.delete('cockpit|' + KEY);
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  ok('GET: wieder lesbar -> kein Lesefehler', r.d.sumup && r.d.sumup.fehler === null && r.d.sumup.zustand === 'fertig');

  global.fetch = sumupAttrappe(D, { status: 401 });
  daten.delete('cockpit|' + KEY);
  ip++;
  r = await post(wrapped, { jahr: 2026, sumup: 'weiter' }, null, { 'x-gnc-sitzung': tokenAdmin });
  ok('SumUp 401 über die Function: 200 mit zustand fehler und Code', r.s === 200 && r.d.sumup.zustand === 'fehler' && r.d.sumup.fehler === 'nicht_erlaubt');
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  ok('Nach dem Fehler: keine SumUp-Folien, Fehler im Stand', r.d.sumup.fehler === 'nicht_erlaubt' && !r.d.folien.some((x) => ['bestellungen', 'bestertag', 'stunde', 'bar'].includes(x.id)));
  global.fetch = fetchVorher;

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('❌ Abbruch: ' + (e && e.stack)); process.exit(1); });
