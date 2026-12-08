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
      // Teil E: gleichzeitige Einzelabrufe zählen (die Wellen)
      const einzelAbruf = String(url).includes('/transactions?');
      if (einzelAbruf) { f.laufend++; f.maxParallel = Math.max(f.maxParallel, f.laufend); }
      try {
      if (o.vorher) await o.vorher(String(url), opt);   // synchron aufgerufen: die Frist dieses Abrufs ist der jüngste Zeitgeber
      if (o.wirft) throw new Error('Netz weg');
      if (o.status) return antwortVon(o.status, { message: 'nein' });
      const h = (opt && opt.headers) || {};
      if (h.Authorization !== 'Bearer ' + SCHLUESSEL) return antwortVon(401, {});
      const u = new URL(url);
      if (u.origin !== 'https://api.sumup.com') return antwortVon(404, {});
      if (u.pathname === '/v2.1/merchants/MTEST/transactions/history') {
        if (o.liste) { const r = await o.liste(nr, String(url), opt); if (r) return r; }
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
        // wie im Netz: die Antwort kommt später, gleichzeitige Abrufe überlappen
        await new Promise((r) => setImmediate(r));
        const t = alle.find((x) => x.id === u.searchParams.get('id'));
        if (t && o.einzel) { const r = await o.einzel(t, opt); if (r) return r; }
        if (!t) return antwortVon(404, {});
        return antwortVon(200, Object.assign({}, t, { products: o.produkte ? o.produkte(t) : [] }));
      }
      return antwortVon(404, {});
      } finally { if (einzelAbruf) f.laufend--; }
    };
    f.aufrufe = [];
    f.details = [];
    f.laufend = 0;
    f.maxParallel = 0;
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
  /* Teil E: Ist das Zählen in einer Etappe fertig, liest der Artikel-Durchgang
     die Liste in derselben Etappe noch einmal. Seine erste Seite ist die zweite
     Listenabfrage ohne oldest_ref (ab Index ab). zaehlTeil: nur die Abrufe des
     Zählens samt Probe. */
  const zaehlTeil = (su, ab) => {
    ab = ab || 0;
    const starts = [];
    su.aufrufe.forEach((u, i) => { if (i >= ab && u.includes('/history') && !u.includes('oldest_ref')) starts.push(i); });
    return su.aufrufe.slice(ab, starts.length > 1 ? starts[1] : su.aufrufe.length);
  };
  const listenAbrufe = (urls) => urls.filter((u) => u.includes('/history')).length;
  const einzelIds = (urls) => urls.filter((u) => u.includes('/transactions?')).map((u) => new URL(u).searchParams.get('id'));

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
  ok('SumUp: Seitenwechsel über links (5 Seiten), danach fertig', listenAbrufe(zaehlTeil(su)) === 5 && z.fertig === true && sj.zustandVon(z) === 'fertig', su.aufrufe.length + ' ' + JSON.stringify(z.anzahl));
  const erste = new URL(su.aufrufe[0]);
  ok('SumUp: Abfrage aufsteigend, 100 je Seite, nur erfolgreiche Zahlungen, Jahr in Berlin-Zeit', erste.searchParams.get('order') === 'ascending' && erste.searchParams.get('limit') === '100'
    && erste.searchParams.getAll('statuses[]').join() === 'SUCCESSFUL' && erste.searchParams.getAll('types[]').join() === 'PAYMENT'
    && erste.searchParams.get('oldest_time') === '2025-12-31T23:00:00.000Z' && erste.searchParams.get('newest_time') === '2026-12-07T22:59:59.999Z', su.aufrufe[0]);
  ok('SumUp: Zählung nach Zahlart (Gutschein, Pässe, REFUND, FAILED, REFUNDED nicht)', JSON.stringify(z.anzahl) === '{"POS":4,"CASH":2,"ECOM":1,"sonst":1}', JSON.stringify(z.anzahl));
  ok('SumUp: Tage [gesamt, truck] in Berlin-Zeit', JSON.stringify(z.tage) === '{"2026-08-14":[5,4],"2026-08-15":[2,2],"2026-08-21":[1,1]}', JSON.stringify(z.tage));
  ok('SumUp: Stunden nur Truck (12 Uhr: 5, 13 Uhr: 2, online um 18 Uhr nicht)', z.stunden.length === 24 && z.stunden[12] === 5 && z.stunden[13] === 2 && z.stunden[18] === 0 && z.stunden.reduce((a, b) => a + b, 0) === 7);
  ok('SumUp: Wochentage gesamt (Freitag 6, Samstag 2)', z.wochentage.length === 7 && z.wochentage[5] === 6 && z.wochentage[6] === 2 && z.wochentage.reduce((a, b) => a + b, 0) === 8);
  // Teil E: produkte kommt aus dem Artikel-Durchgang derselben Etappe (Attrappe ohne products)
  ok('SumUp: bis = letzte Zahlung, amRand = ihr Code, produkte aus dem Artikel-Durchgang', z.bis === '2026-08-21T10:10:00.000Z' && z.amRand.join() === 'TC000014'
    && z.produkte && z.produkte.fertig === true && z.produkte.zahlungen === z.anzahl.POS + z.anzahl.CASH + z.anzahl.sonst && z.produkte.mitArtikeln === 0, JSON.stringify(z.produkte));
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
  // grenzeMs 5000: auch die Restzeit des Artikel-Durchgangs (Teil E) ist aufgebraucht
  erg = await lauf(st, su, { start: 0, uhr: () => 5000, budgetMs: 1000, grenzeMs: 5000 });
  ok('Zeitbudget schon verbraucht: kein Abruf, Stand unverändert', su.aufrufe.length === abrufeVorher && zaehlwerte(erg.zustand) === REFERENZ, (su.aufrufe.length - abrufeVorher) + ' Abrufe');

  // Zeitrahmen der ganzen Etappe: Frist je Abruf aus der Restzeit, auch das Lesen des Körpers
  ok('Etappe hat eine feste Obergrenze unter dem Function-Limit', typeof sj.GRENZEN.etappeMs === 'number' && sj.GRENZEN.etappeMs <= 8500 && sj.GRENZEN.etappeMs > sj.GRENZEN.zeitMs, String(sj.GRENZEN.etappeMs));
  st = speicher();
  const langsamerKoerper = async (url, opt) => ({ ok: true, status: 200, json: () => new Promise((fertig, ab) => {
    const t = setTimeout(() => fertig({ items: [], links: [] }), 2500);
    opt.signal.addEventListener('abort', () => { clearTimeout(t); ab(new Error('abgebrochen')); });
  }) });
  const tKoerper = ECHT();
  erg = await lauf(st, langsamerKoerper, { uhr: ECHT, grenzeMs: 1600 });
  const dauerKoerper = ECHT() - tKoerper;
  ok('Zeitrahmen: langsamer Körper wird nach der Restzeit (Grenze 1,6 s minus 0,6 s fürs Speichern = 1 s) abgebrochen, nicht nach 3 s', dauerKoerper < 1500 && erg.zustand.fehler === 'nicht_erreichbar', dauerKoerper + ' ms ' + erg.zustand.fehler);
  su = sumupAttrappe(A);
  erg = await lauf(speicher(), su, { uhr: () => 7200, start: 0, budgetMs: 99999, grenzeMs: 8500 });
  ok('Zeitrahmen: unter 0,8 s Restzeit (bis 7,9 s) keine neue Seite', su.aufrufe.length === 0 && erg.zustand.anzahl.POS === 0, su.aufrufe.length + ' Abrufe');
  su = sumupAttrappe(A);
  erg = await lauf(speicher(), su, { uhr: () => 7100, start: 0, budgetMs: 99999, grenzeMs: 8500 });
  ok('Zeitrahmen: ab 0,8 s Restzeit (bis 7,9 s) wird noch abgerufen', su.aufrufe.length >= 1, su.aufrufe.length + ' Abrufe');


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
  for (const [status, code] of [[401, 'nicht_erlaubt'], [403, 'nicht_erlaubt'], [500, 'nicht_erreichbar']]) {
    st = speicher();
    erg = await lauf(st, sumupAttrappe(A, { status }));
    ok('SumUp ' + status + ' -> fehler ' + code + ', gespeichert, nichts gezählt', erg.zustand.fehler === code && sj.zustandVon(erg.zustand) === 'fehler' && sj.fuerAntwort(erg.zustand).fehler === code
      && JSON.parse(st.roh(KEY)).fehler === code && JSON.stringify(erg.zustand.anzahl) === '{"POS":0,"CASH":0,"ECOM":0,"sonst":0}');
  }
  // Dritte Nachbesserung: 429 beim Zählen ist eine Pause wie im Artikel-Durchgang, kein gespeicherter Fehler
  st = speicher();
  erg = await lauf(st, sumupAttrappe(A, { status: 429 }));
  ok('Zählen: SumUp 429 auf der ersten Seite -> pause, kein gespeicherter Fehler, nichts gezählt', erg.pause === true && erg.zustand.fehler === null
    && (st.roh(KEY) == null || JSON.parse(st.roh(KEY)).fehler === null) && JSON.stringify(erg.zustand.anzahl) === '{"POS":0,"CASH":0,"ECOM":0,"sonst":0}'
    && sj.fuerAntwort(erg.zustand, { pause: true }).pause === true && sj.fuerAntwort(erg.zustand).fehler === null, JSON.stringify([erg.pause, erg.zustand.fehler, st.roh(KEY) && JSON.parse(st.roh(KEY)).fehler]));
  st = speicher();
  erg = await lauf(st, sumupAttrappe(A, { liste: async (nr) => (nr === 2 ? antwortVon(429, {}) : null) }));
  const nach429 = JSON.parse(st.roh(KEY) || 'null');
  ok('Zählen: SumUp 429 auf der zweiten Seite -> pause, Stand nach der ersten Seite gespeichert, pause nicht im Speicher', erg.pause === true && erg.zustand.fehler === null
    && nach429 && nach429.fehler === null && nach429.anzahl.POS + nach429.anzahl.CASH + nach429.anzahl.ECOM > 0 && !/pause/.test(st.roh(KEY)), JSON.stringify([erg.pause, erg.zustand.fehler, nach429 && nach429.anzahl]));
  for (let i = 0; i < 10 && sj.zustandVon((erg = await lauf(st, sumupAttrappe(A))).zustand) === 'laeuft'; i++);
  ok('Zählen: nach der Pause gleiche Zählung wie ohne', zaehlwerte(erg.zustand) === REFERENZ && erg.zustand.fehler === null);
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
  ok('Jahresende: Seitenwechsel über den 31.12. endet beim ersten Treffer im Folgejahr, fertig', listenAbrufe(zaehlTeil(su)) === 3 && z.fertig === true && z.offen === false
    && z.anzahl.POS === 2 && sj.zustandVon(z) === 'fertig', su.aufrufe.length + ' ' + JSON.stringify(z.anzahl));

  // Artikel-Probe: höchstens 20 Einzelabrufe, über das Jahr verteilt, höchstens 15 Namen
  const C = [];
  for (let i = 0; i < 61; i++) C.push(zahlung(new Date(Date.parse('2026-01-03T11:00:00Z') + i * 5.6 * 86400000).toISOString(), i % 3 ? 'POS' : 'CASH'));
  C.push(zahlung('2026-06-01T10:00:00Z', 'ECOM', { text: 'Grilln Chill Bestellung' }));
  su = sumupAttrappe(C, { seite: 25, produkte: (t) => (Number(t.transaction_code.slice(2)) % 4 === 0 ? [] : [{ name: 'Artikel ' + (Number(t.transaction_code.slice(2)) % 23), quantity: 2, price: 9.5, id: 'prod-geheim' }, { name: '  Pommes\u0007 <b>', quantity: 1 }]) });
  st = speicher();
  z = (await lauf(st, su)).zustand;
  // Teil E: danach holt der Artikel-Durchgang alle Truck-Zahlungen einzeln, hier zählt nur die Probe
  const probeIds = einzelIds(zaehlTeil(su));
  const monate = new Set(probeIds.map((id) => C.find((t) => t.id === id).timestamp.slice(0, 7)));
  const geprobt = probeIds.map((id) => C.find((t) => t.id === id));
  ok('Probe: 20 Einzelabrufe, nur Truck-Zahlungen, über mindestens 10 Monate verteilt', probeIds.length === 20 && geprobt.every((t) => t.payment_type !== 'ECOM') && monate.size >= 10, probeIds.length + ' ' + [...monate].join());
  ok('Probe: geprüft, mit Produkten, höchstens 15 Namen', z.probe && z.probe.geprueft === 20 && z.probe.mitProdukten === geprobt.filter((t) => Number(t.transaction_code.slice(2)) % 4 !== 0).length
    && Object.keys(z.probe.beispiele).length <= 15 && z.probe.beispiele.Pommes >= 1, JSON.stringify(z.probe));
  ok('Probe: Namen ohne Steuerzeichen und spitze Klammern, ohne Preise und IDs', !/prod-geheim|9\.5|price|<|\u0007/.test(st.roh(KEY)));
  ok('Probe öffentlich: Namen nach Häufigkeit, höchstens 15', (() => { const p = sj.fuerAntwort(z).probe; return p && p.geprueft === 20 && Array.isArray(p.beispiele) && p.beispiele.length <= 15 && p.beispiele[0] === 'Pommes'; })(), JSON.stringify(sj.fuerAntwort(z).probe));
  const abProbe = su.aufrufe.length;
  C.push(zahlung('2026-12-07T12:00:00Z', 'POS'));
  await lauf(st, su, { jetzt: JETZT + 60000 });
  // Teil E: der Artikel-Durchgang holt nur die neue Zahlung einzeln
  ok('Probe nur beim ersten Abgleich des Jahres', einzelIds(zaehlTeil(su, abProbe)).length === 0
    && einzelIds(su.aufrufe.slice(abProbe)).join() === C[C.length - 1].id, einzelIds(su.aufrufe.slice(abProbe)).length + ' Einzelabrufe');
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

  /* ==== 12. TEIL E: ARTIKEL AUS SUMUP (lib/sumup-artikel.js) ============== */
  let sa = null;
  try { sa = require(F + '/lib/sumup-artikel.js'); } catch (e) { console.log('   lib/sumup-artikel.js fehlt: ' + String(e && e.message).split('\n')[0]); }
  /* Jeder Fall einzeln: eine Ausnahme (fehlende Funktion) zählt als rot, nicht als Abbruch */
  const pruefe = async (name, fn) => {
    let b = false, info;
    try { const r = await fn(); if (Array.isArray(r)) { b = !!r[0]; info = r[1]; } else b = !!r; } catch (e) { info = 'Ausnahme: ' + String(e && e.message).split('\n')[0]; }
    ok(name, b, info);
  };
  const js = (o) => JSON.stringify(o, Object.keys(o || {}).sort());
  /* Gesehene SumUp-Namen; Trenner als Escape (Bindestrich, U+2013, U+2014) */
  const NAME = {
    classic: '01 \u2013 Classic Burger', cheese: '02 \u2013 Cheese Burger', chili: '03 \u2013 Chili Cheese Burger',
    crispy: '06 - Crispy Chicken Burger', kubis: '08 \u2014 Kubis Special', nug6: '09 \u2014 6er Nuggets', nug9: '10 \u2014 9er Nuggets',
    double: '12 \u2014 Double Patty', pommes: '13 \u2014 Pommes', menuP: '15 \u2014 Menü Pommes', menuS: '16 \u2014 Menü Süßkartoffel',
    kola: 'Fritz Kola', betrag: 'Individueller Betrag',
  };
  const FREI = 'Ohne Zwiebeln für Max';

  /* ---- Katalogname und Zuordnung (rein) ---- */
  await pruefe('Katalogname: Nummer, Strich (-, U+2013, U+2014), dann ein Buchstabe oder eine Zahl mit Buchstabe direkt dahinter, oder ein Name, den zuordnen der Speisekarte zuordnet', () => {
    const ja = [NAME.classic, NAME.crispy, NAME.kubis, NAME.pommes, '01\u2014Classic Burger', '205 - Artikel', '12 - Äpfel', NAME.kola, 'Pommes', 'Süßkartoffelpommes', 'Cheeseburger (Veggie/Vegan)',
      NAME.nug6, NAME.nug9, '01. Classic Burger', '1: Pommes', '21 - 4er Wings', '20 \u2014 20er Nuggets'];
    return [ja.every((x) => sa.istKatalogname(x, SK)), ja.filter((x) => !sa.istKatalogname(x, SK)).join(' | ')];
  });
  await pruefe('Katalogname: Punkt und Doppelpunkt sind kein Trenner, nach dem Strich muss ein Buchstabe oder eine Zahl mit Buchstabe folgen (Freitext mit Namen)', () => {
    const nein = ['12:30 Abholung Lisa', '1. Runde Paul', '2: Lisa', '12 - 5 Euro', '12 - 30 Abholung', '3 - (Max)', '12. Classic Burger für Paul'];
    return [nein.every((x) => !sa.istKatalogname(x, SK)), nein.filter((x) => sa.istKatalogname(x, SK)).join(' | ')];
  });
  await pruefe('Katalogname: Individueller Betrag, frei getippter Text, Nummer ohne Trenner, vier Ziffern, Trenner ohne Name nicht', () =>
    [NAME.betrag, FREI, '2 Burger für Max', '1234 - Test', '12 -', '12 - ', 'Tisch 4: Max', ''].every((x) => !sa.istKatalogname(x, SK)));
  await pruefe('Zuordnung: Namen aus dem ersten Live-Lauf (08.12.2026): Veggie Burger zählt als Classic Veggie, Kayseri Burger als Burger ohne Eintrag in der Speisekarte', () => {
    const zu = sa.zuordnen({ '05 \u2013 Veggie Burger': 91, '00 \u2014 Kayseri Burger': 36, [NAME.cheese]: 10 }, SK);
    return [zu.burger['classic-veg'] === 91 && zu.burgerSonder === 36 && zu.burger.cheese === 10 && zu.unbekannt.length === 0, JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: Aktionen aus der Kasse: Ramazan Menü = Burger, Pommes, Getränk; Hicret = Burger und Pommes; nichts davon unbekannt', () => {
    const zu = sa.zuordnen({ '00 \u2014 Ramazan Menü': 43, '0 \u2014 Hicret': 2, '00 \u2014 Kayseri Burger': 36, [NAME.pommes]: 10 }, SK);
    return [zu.burgerSonder === 81 && zu.pommes === 55 && zu.getraenke === 43 && js(zu.burger) === '{}' && zu.unbekannt.length === 0, JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: ohne Sonder-Burger ist burgerSonder 0', () => sa.zuordnen({ [NAME.cheese]: 1 }, SK).burgerSonder === 0);
  await pruefe('Zuordnung: alle gesehenen Namen', () => {
    const zu = sa.zuordnen({ [NAME.classic]: 10, [NAME.cheese]: 8, [NAME.chili]: 6, [NAME.crispy]: 5, [NAME.kubis]: 7, [NAME.nug6]: 3, [NAME.nug9]: 2,
      [NAME.double]: 4, [NAME.pommes]: 9, [NAME.menuP]: 11, [NAME.menuS]: 5, [NAME.kola]: 12 }, SK);
    return [js(zu.burger) === js({ classic: 10, cheese: 8, chilicheese: 6, crispy: 5, kubis: 7 }) && zu.pommes === 20 && zu.spommes === 5 && zu.extraDouble === 4
      && zu.nuggets === 5 && zu.getraenke === 12 && js(zu.dips) === '{}' && zu.unbekannt.length === 0, JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: gleicher Name mit allen Trennern (-, U+2013, U+2014, Punkt, Doppelpunkt) und ohne Nummer', () => {
    const zu = sa.zuordnen({ '01 - Classic Burger': 1, '01 \u2013 Classic Burger': 1, '01 \u2014 Classic Burger': 1, '01\u2014Classic Burger': 1, '01. Classic Burger': 1, '01: Classic Burger': 1, 'Classic Burger': 1 }, SK);
    return [zu.burger.classic === 7 && zu.unbekannt.length === 0, JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: Alias-Tabelle (Süßkartoffel, 20er Nuggets, Cheese Burger ohne Nummer)', () => {
    const zu = sa.zuordnen({ '14 \u2013 Süßkartoffel': 2, '11 \u2013 20er Nuggets': 1, 'Cheese Burger': 3, 'chili cheese burger': 1, 'MENÜ SÜSSKARTOFFEL': 1 }, SK);
    return [zu.spommes === 3 && zu.nuggets === 1 && zu.burger.cheese === 3 && zu.burger.chilicheese === 1 && zu.unbekannt.length === 0, JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: Veggie und Vegan gehen auf die -veg-Variante, falls es sie gibt', () => {
    const zu = sa.zuordnen({ '04 \u2013 Classic Burger Veggie': 2, '05 \u2013 Cheese Burger vegan': 1, 'Chili-Cheese-Burger (Veggie/Vegan)': 1, '07 \u2013 Crispy Chicken Burger Veggie': 4 }, SK);
    return [zu.burger['classic-veg'] === 2 && zu.burger['cheese-veg'] === 1 && zu.burger['chilicheese-veg'] === 1 && !zu.burger.classic && !zu.burger.crispy
      && zu.unbekannt.join() === 'Crispy Chicken Burger Veggie', JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: Dips aus der Speisekarte, Unbekanntes nach Stück sortiert', () => {
    const zu = sa.zuordnen({ '20 \u2013 Dip Mango Curry': 5, 'Dip: Mayo': 2, '17 \u2013 Trüffel Burger': 3, '18 \u2013 Halloumi': 9 }, SK);
    return [zu.dips['dip-mango'] === 5 && zu.dips['dip-mayo'] === 2 && zu.unbekannt.join('|') === 'Halloumi|Trüffel Burger', JSON.stringify(zu)];
  });
  await pruefe('Zuordnung: Getränke zählen auf keiner Folie (nur getraenke)', () => {
    const zu = sa.zuordnen({ [NAME.kola]: 4, 'Fritz Orange': 1 }, SK);
    return zu.getraenke === 5 && js(zu.burger) === '{}' && zu.pommes === 0;
  });
  await pruefe('Zuordnung: Nicht Zugeordnetes ohne Nummer und Trenner, gleiche Namen zusammen, kein Gedankenstrich', () => {
    const zu = sa.zuordnen({ '18 \u2013 Halloumi': 2, '18 - Halloumi': 3, '31. Halloumi': 1, 'Trüffel Burger': 4, '22 \u2014 Burger \u2013 scharf': 1, '12 \u2013': 1 }, SK);
    return [zu.unbekannt.join('|') === 'Halloumi|Trüffel Burger|12 -|Burger - scharf' && !/[\u2013\u2014]/.test(zu.unbekannt.join()), JSON.stringify(zu.unbekannt)];
  });

  /* ---- Anzeigeregel für Namen: eine Hilfe für unbekannt und probe.beispiele (zweite Nachbesserung) ---- */
  await pruefe('anzeigeName: Nummer und Trenner vorn weg, Bindestrich statt Gedankenstrich, sonst der ganze Name', () => {
    const f = sa && sa.anzeigeName;
    const paare = [[NAME.classic, 'Classic Burger'], [NAME.pommes, 'Pommes'], ['06 - Crispy Chicken Burger', 'Crispy Chicken Burger'], ['22 \u2014 Burger \u2013 scharf', 'Burger - scharf'],
      ['12 \u2013', '12 -'], ['Fritz-Kola Zuckerfrei', 'Fritz-Kola Zuckerfrei'], ['  13 \u2014 Pommes\u0007 <b>', 'Pommes'], ['', '']];
    return [typeof f === 'function' && paare.every(([roh, soll]) => f(roh) === soll), typeof f === 'function' ? JSON.stringify(paare.map(([roh]) => f(roh))) : 'fehlt'];
  });
  await pruefe('Probe öffentlich: Namen nach derselben Anzeigeregel, gleiche Namen zusammen, kein Gedankenstrich', () => {
    const p = sj.fuerAntwort({ v: 1, jahr: 2026, probe: { geprueft: 20, mitProdukten: 17, faecher: new Array(20).fill(1), ende: 1,
      beispiele: { [NAME.classic]: 40, [NAME.pommes]: 30, 'Pommes': 5, 'Cola': 20, [NAME.kubis]: 10, '22 \u2014 Burger \u2013 scharf': 1 } } }).probe;
    return [p && p.beispiele.join('|') === 'Classic Burger|Pommes|Cola|Kubis Special|Burger - scharf' && !/[\u2013\u2014]/.test(p.beispiele.join()), JSON.stringify(p)];
  });

  /* ---- artikelName an der 40-Zeichen-Grenze (Nachbesserung) ---- */
  const LANG = '17 - ' + 'Halloumi'.padEnd(34, 'x') + ' mit Extras';   // Zeichen 40 ist ein Leerzeichen
  await pruefe('artikelName: stabil an der 40-Zeichen-Grenze auf einem Leerzeichen (zweiter Aufruf gleich, kein Leerzeichen am Ende)', () => {
    const a = sj.artikelName(LANG);
    return [LANG.charAt(39) === ' ' && a === sj.artikelName(a) && !/\s$/.test(a) && a.length === 39, JSON.stringify(a)];
  });

  /* ---- Durchgang: Datensatz R ---- */
  const PR = new Map();
  const R = [];
  const KOERBE = [
    [[NAME.classic, 1], [NAME.pommes, 1]],
    [[NAME.cheese, 2], [NAME.menuP, 2], [NAME.kola, 1]],
    [[NAME.chili, 1], [NAME.menuS, 1]],
    [[NAME.kubis, 1], [NAME.double, 1], [NAME.betrag, 1]],
    [[NAME.crispy, 1], [NAME.nug6, 1]],
    [[NAME.nug9, 3]],
    [],
    [[NAME.classic, 1], [NAME.double, 1], [FREI, 1]],
  ];
  let kNr = 0;
  const truckZahlung = (iso, art) => {
    const t = zahlung(iso, art);
    PR.set(t.id, KOERBE[kNr++ % KOERBE.length].map(([name, quantity]) => ({ name, quantity, price: 9.5, id: 'prod-geheim', description: 'Rezept geheim' })));
    R.push(t);
  };
  for (const tag of ['2026-10-09', '2026-10-10', '2026-10-16']) {
    for (let i = 0; i < 10; i++) truckZahlung(tag + 'T10:' + String(10 + i * 3).padStart(2, '0') + ':00Z', i % 3 === 0 ? 'CASH' : 'POS');
    for (let i = 0; i < 3; i++) truckZahlung(tag + 'T12:00:00Z', 'POS');   // drei in derselben Sekunde
    R.push(zahlung(tag + 'T12:30:00Z', 'ECOM', { text: 'Grilln Chill Bestellung' }));
    R.push(zahlung(tag + 'T12:31:00Z', 'ECOM', { text: 'Grilln Chill Geschenkgutschein 50 EUR - Ayşe Yılmaz' }));
    R.push(zahlung(tag + 'T12:32:00Z', 'ECOM', { text: 'Grilln Chill Burger-Pass 4 Menues - Max Muster' }));
    R.push(zahlung(tag + 'T12:33:00Z', 'ECOM', { text: 'Grilln Chill Catering-Anzahlung 2026-0042' }));
    R.push(zahlung(tag + 'T12:34:00Z', 'POS', { type: 'REFUND' }));
    R.push(zahlung(tag + 'T12:35:00Z', 'POS', { status: 'FAILED' }));
  }
  const prR = (t) => PR.get(t.id) || [];
  const truckIds = R.filter((t) => t.status === 'SUCCESSFUL' && t.type === 'PAYMENT' && t.payment_type !== 'ECOM').map((t) => t.id);
  const ohneEinzel = R.filter((t) => !truckIds.includes(t.id)).map((t) => t.id);
  const nichtKatalog = new Set([NAME.betrag, FREI]);
  const erwN = {};
  let erwAndere = 0, erwMit = 0, erwBurger = 0, erwPommes = 0;
  for (const id of truckIds) {
    const p = PR.get(id);
    if (p.length) erwMit++;
    for (const a of p) {
      if (nichtKatalog.has(a.name)) erwAndere += a.quantity; else erwN[a.name] = (erwN[a.name] || 0) + a.quantity;
      if ([NAME.classic, NAME.cheese, NAME.chili, NAME.kubis, NAME.crispy].includes(a.name)) erwBurger += a.quantity;
      if ([NAME.pommes, NAME.menuP, NAME.menuS].includes(a.name)) erwPommes += a.quantity;
    }
  }
  /* Probe schon erledigt (alle Fächer voll): Einzelabrufe kommen dann nur aus dem Artikel-Durchgang */
  const ohneProbe = async (st) => { await st.setJSON(KEY, { v: 1, jahr: 2026, probe: { geprueft: 20, mitProdukten: 20, beispiele: {}, faecher: new Array(20).fill(1), ende: 1 } }); return st; };
  const attR = (o) => sumupAttrappe(R, Object.assign({ seite: 10, produkte: prR }, o || {}));
  const artZustand = (z) => (sa && sa.zustandVon ? sa.zustandVon(z) : 'unbekannt');
  const bisArtikel = async (st, holen, extra, max) => {
    let r = null, n = 0;
    for (; n < (max || 60); n++) { r = await lauf(st, holen, extra); if (sj.zustandVon(r.zustand) !== 'laeuft' && artZustand(r.zustand) !== 'laeuft') break; }
    return { r, etappen: n + 1 };
  };

  // Referenz: eine Etappe ohne Zeitgrenze
  const stRef = await ohneProbe(speicher());
  const suRef = attR();
  const ergRef = await lauf(stRef, suRef);
  const REF = ergRef.zustand.produkte || {};
  await pruefe('Artikel: ein Lauf prüft jede Truck-Zahlung genau einmal (zahlungen = Truck-Zahlungen), fertig', () =>
    [REF.zahlungen === truckIds.length && REF.fertig === true && REF.offen === false && suRef.details.length === truckIds.length && new Set(suRef.details).size === truckIds.length,
      JSON.stringify(REF).slice(0, 300) + ' details ' + suRef.details.length]);
  await pruefe('Artikel: Katalognamen mit Stück, Individueller Betrag und freier Text nur unter andere', () =>
    [js(REF.namen) === js(erwN) && REF.andere === erwAndere && !(NAME.betrag in REF.namen) && !(FREI in REF.namen), JSON.stringify(REF.namen) + ' andere ' + REF.andere]);
  await pruefe('Freitext wie „12:30 Abholung Lisa“ und „1. Runde Paul“ zählt nur unter andere, kein Name im Speicher', async () => {
    const t = zahlung('2026-03-03T10:00:00Z', 'POS');
    const stK = await ohneProbe(speicher());
    const eK = await lauf(stK, sumupAttrappe([t], { produkte: () => [{ name: '12:30 Abholung Lisa', quantity: 1 }, { name: '1. Runde Paul', quantity: 2 }, { name: NAME.classic, quantity: 1 }] }));
    const pK = eK.zustand.produkte || {};
    return [js(pK.namen) === js({ [NAME.classic]: 1 }) && pK.andere === 3 && !/Lisa|Paul/.test(stK.roh(KEY)), JSON.stringify(pK.namen) + ' andere ' + pK.andere];
  });
  await pruefe('Zahl nach dem Strich: „21 - 4er Wings“ zählt und steht unter unbekannt, „20 \u2014 20er Nuggets“ zählt bei den Nuggets (ALIAS), „12 - 30 Abholung“ nur unter andere', async () => {
    const t = zahlung('2026-03-04T10:00:00Z', 'POS');
    const stZ = await ohneProbe(speicher());
    const eZ = await lauf(stZ, sumupAttrappe([t], { produkte: () => [{ name: '21 - 4er Wings', quantity: 2 }, { name: '20 \u2014 20er Nuggets', quantity: 1 }, { name: '12 - 30 Abholung', quantity: 1 }] }));
    const pZ = eZ.zustand.produkte || {};
    const a = sj.fuerAntwort(eZ.zustand, { sk: SK }).artikel || {};
    const zu = sa.zuordnen(pZ.namen || {}, SK);
    return [js(pZ.namen) === js({ '21 - 4er Wings': 2, '20 \u2014 20er Nuggets': 1 }) && pZ.andere === 1 && (a.unbekannt || []).join() === '4er Wings' && zu.nuggets === 1,
      JSON.stringify([pZ.namen, pZ.andere, a.unbekannt, zu.nuggets])];
  });
  await pruefe('Artikel: mitArtikeln, ohneArtikel, fehlend', () => REF.mitArtikeln === erwMit && REF.ohneArtikel === truckIds.length - erwMit && REF.fehlend === 0 && REF.haengt === null);
  await pruefe('Artikel: ECOM, Gutschein, Pass, Catering, REFUND und FAILED ohne Einzelabruf', () => !suRef.details.some((id) => ohneEinzel.includes(id)));
  await pruefe('Artikel: liest dieselbe Liste wie das Zählen (aufsteigend, gleiches Ende, ab Jahresanfang)', () => {
    const hist = suRef.aufrufe.filter((u) => u.includes('/history') && !u.includes('oldest_ref')).map((u) => new URL(u).searchParams);
    return [hist.length === 2 && hist.every((q) => q.get('order') === 'ascending' && q.get('newest_time') === '2026-12-07T22:59:59.999Z' && q.get('oldest_time') === '2025-12-31T23:00:00.000Z'),
      hist.map((q) => q.toString()).join(' | ')];
  });
  await pruefe('Artikel: Wellen mit höchstens 6 Einzelabrufen gleichzeitig (Vorgabe GRENZEN.artikelParallel)', () => [sj.GRENZEN.artikelParallel === 6 && suRef.maxParallel === 6, String(suRef.maxParallel)]);
  await pruefe('Artikel: Wellengröße über Optionen klein stellbar (2)', async () => {
    const s2 = attR();
    const e2 = await lauf(await ohneProbe(speicher()), s2, { grenzen: { artikelParallel: 2 } });
    return [s2.maxParallel === 2 && js(e2.zustand.produkte.namen) === js(REF.namen), String(s2.maxParallel)];
  });
  await pruefe('Artikel: Stand bleibt v 1, Zählwerte wie ohne Artikel-Durchgang', () => ergRef.zustand.v === 1 && ergRef.zustand.anzahl.POS + ergRef.zustand.anzahl.CASH === truckIds.length && ergRef.zustand.fertig === true);
  await pruefe('Artikel: produkte ohne IDs, Beträge, Beschreibungen, freie Texte; Codes nur in amRand', () => {
    const p = JSON.parse(stRef.roh(KEY)).produkte;
    const s = JSON.stringify(Object.assign({}, p, { amRand: [] }));
    return [!/tx-id|prod-geheim|geheim|9\.5|47\.11|price|amount|Rezept|description|kubi\.kasse|Zwiebeln|Individueller|TC\d/.test(s) && p.amRand.length > 0 && p.amRand.every((c) => /^TC\d+$/.test(c)), s.slice(0, 300)];
  });
  await pruefe('Artikel: Antwort mit Zustand, Ziel, Burger, Pommes; ohne Codes und IDs', () => {
    const a = sj.fuerAntwort(ergRef.zustand, { sk: SK }).artikel;
    const s = JSON.stringify(sj.fuerAntwort(ergRef.zustand, { sk: SK }));
    return [a && a.zustand === 'fertig' && a.fertig === true && a.zahlungen === truckIds.length && a.truck === truckIds.length && a.burger === erwBurger && a.pommes === erwPommes
      && Array.isArray(a.unbekannt) && a.unbekannt.length === 0 && !/TC\d|tx-id|amRand|haengt|namen/.test(s) && !('pause' in sj.fuerAntwort(ergRef.zustand, { sk: SK })), JSON.stringify(a)];
  });
  await pruefe('Artikel: Antwort ohne Stand „nie“', () => { const a = sj.fuerAntwort(null).artikel; return a && a.zustand === 'nie' && a.zahlungen === 0 && a.burger === 0 && a.unbekannt.length === 0; });

  // Startet erst nach fertigem Zählen; danach Fortsetzen ohne Doppelzählung am Rand
  let uhrE = 0;
  const tick = (ms) => async () => { await null; uhrE += ms; };   // nach dem Start der ganzen Welle
  let stE = await ohneProbe(speicher());
  let suE = attR({ vorher: tick(1000) });
  const uhrOpt = (extra) => Object.assign({ uhr: () => uhrE, start: uhrE, grenzeMs: 4500 }, extra || {});
  let ergE = await lauf(stE, suE, uhrOpt());
  await pruefe('Reihenfolge der Durchgänge: Zählen noch offen -> kein Einzelabruf, produkte null, Artikel „nie“', () =>
    [sj.zustandVon(ergE.zustand) === 'laeuft' && suE.details.length === 0 && ergE.zustand.produkte === null && sj.fuerAntwort(ergE.zustand).artikel.zustand === 'nie',
      sj.zustandVon(ergE.zustand) + ' ' + suE.details.length + ' ' + JSON.stringify(ergE.zustand.produkte)]);
  ergE = await lauf(stE, suE, uhrOpt());
  await pruefe('Reihenfolge der Durchgänge: in der Etappe, in der das Zählen fertig wird, beginnt der Artikel-Durchgang', () =>
    [sj.zustandVon(ergE.zustand) === 'fertig' && ergE.zustand.produkte && suE.details.length > 0 && artZustand(ergE.zustand) === 'laeuft' && sj.fuerAntwort(ergE.zustand).artikel.zustand === 'laeuft',
      sj.zustandVon(ergE.zustand) + ' details ' + suE.details.length + ' ' + artZustand(ergE.zustand)]);
  const zwischen = [];
  for (let i = 0; i < 80 && (sj.zustandVon(ergE.zustand) === 'laeuft' || artZustand(ergE.zustand) === 'laeuft'); i++) {
    ergE = await lauf(stE, suE, uhrOpt({ grenzen: { artikelParallel: 2 } }));
    zwischen.push(JSON.parse(JSON.stringify(ergE.zustand.produkte)));
  }
  const PE = ergE.zustand.produkte || {};
  await pruefe('Fortsetzen: nach ' + (zwischen.length + 2) + ' Etappen gleiche Zählung wie in einem Lauf', () =>
    [zwischen.length > 5 && js(PE.namen) === js(REF.namen) && PE.andere === REF.andere && PE.zahlungen === REF.zahlungen && PE.mitArtikeln === REF.mitArtikeln && PE.fertig === true,
      zwischen.length + ' ' + JSON.stringify(PE).slice(0, 300)]);
  await pruefe('Fortsetzen: keine Zahlung doppelt abgerufen (Zeiger nur über Erfolgreiches)', () => [new Set(suE.details).size === suE.details.length && suE.details.length === truckIds.length, suE.details.length + ' Abrufe']);
  await pruefe('Fortsetzen: eine Etappe endete mitten in drei Zahlungen derselben Sekunde (Rand über amRand)', () =>
    zwischen.some((p) => /T12:00:00/.test(p.bis || '') && p.amRand.length > 0 && p.amRand.length < 3));
  await pruefe('Fortsetzen: zwischendurch „laeuft“ mit offen, am Ende „fertig“', () => zwischen.slice(0, -1).every((p) => p.offen === true || p.fertig === false) && artZustand(ergE.zustand) === 'fertig');

  // 404 -> fehlend, geht weiter
  let P = null;
  suE = attR({ einzel: async (t) => (t.id === truckIds[4] ? antwortVon(404, {}) : null) });
  ergE = await lauf(await ohneProbe(speicher()), suE);
  P = ergE.zustand.produkte || {};
  await pruefe('404 beim Einzelabruf: zählt als fehlend, der Rest läuft weiter', () => [P.fehlend === 1 && P.zahlungen === truckIds.length && P.fertig === true && P.mitArtikeln + P.ohneArtikel === truckIds.length - 1 && ergE.zustand.fehler === null, JSON.stringify(P).slice(0, 200)]);

  // 5xx oder Netz einmal -> sofort einmal wiederholt, die Etappe läuft weiter (dritte Nachbesserung)
  await pruefe('GRENZEN.nochmalMinMs: wiederholt wird nur mit mindestens 1 s Frist', () => sj.GRENZEN.nochmalMinMs === 1000);
  for (const [name, einmalFehler] of [['5xx', () => antwortVon(503, {})], ['Netzfehler', () => { throw new Error('Netz weg'); }]]) {
    let einmal = true;
    stE = await ohneProbe(speicher());
    suE = attR({ einzel: async (t) => { if (t.id === truckIds[9] && einmal) { einmal = false; return einmalFehler(); } return null; } });
    ergE = await lauf(stE, suE);
    P = ergE.zustand.produkte || {};
    await pruefe(name + ' einmal beim Einzelabruf: zweiter Versuch klappt, Etappe läuft weiter bis fertig, gleiche Zählung, nichts fehlend', () =>
      [ergE.zustand.fehler === null && js(P.namen) === js(REF.namen) && P.zahlungen === REF.zahlungen && P.fehlend === 0 && P.haengt === null && P.fertig === true
        && suE.details.filter((id) => id === truckIds[9]).length === 2 && suE.details.length === truckIds.length + 1, JSON.stringify(P).slice(0, 250) + ' details ' + suE.details.length]);
  }
  // Scheitert auch der zweite Versuch, endet die Etappe wie bisher davor (9 geprüft, haengt n 1)
  stE = await ohneProbe(speicher());
  suE = attR({ einzel: async (t) => (t.id === truckIds[9] ? antwortVon(503, {}) : null) });
  ergE = await lauf(stE, suE);
  P = ergE.zustand.produkte || {};
  await pruefe('5xx zweimal: Etappe endet davor (9 geprüft), kein gespeicherter Fehler, läuft, zwei Versuche', () =>
    [ergE.zustand.fehler === null && JSON.parse(stE.roh(KEY)).fehler === null && P.zahlungen === 9 && P.offen === true && P.fertig === false && P.haengt && P.haengt.n === 1 && artZustand(ergE.zustand) === 'laeuft'
      && suE.details.filter((id) => id === truckIds[9]).length === 2, JSON.stringify(P).slice(0, 250)]);

  /* Uhr-Attrappe samt Zeitgebern: ersetzt setTimeout und clearTimeout, solange
     ein Lauf dauert (die Frist je Abruf in mitFrist ist ein Zeitgeber). Kein
     echtes Warten: ausloesen() stellt die Uhr auf den Zeitgeber und löst ihn aus. */
  const falscheUhr = () => {
    const echt = { st: global.setTimeout, ct: global.clearTimeout };
    const Z = { jetzt: 0, timer: [] };
    Z.uhr = () => Z.jetzt;
    Z.letzter = () => Z.timer[Z.timer.length - 1] || null;
    Z.ausloesen = (t) => {
      const i = Z.timer.indexOf(t);
      if (i === -1) return false;
      Z.timer.splice(i, 1);
      Z.jetzt = Math.max(Z.jetzt, t.bei);
      t.cb();
      return true;
    };
    // Abruf, der erst mit seiner Frist endet: sind die anderen Abrufe der Welle erledigt, läuft die Frist ab
    Z.haengt = (opt) => {
      const t = Z.letzter();   // synchron beim Aufruf: die Frist dieses Abrufs
      return new Promise((_, ab) => {
        if (!t || !opt || !opt.signal) { ab(new Error('keine Frist')); return; }
        opt.signal.addEventListener('abort', () => ab(new Error('abgebrochen')));
        const spaeter = (n) => setImmediate(() => (n ? spaeter(n - 1) : (Z.ausloesen(t) || ab(new Error('Frist schon weg')))));
        spaeter(5);
      });
    };
    Z.mit = async (fn) => {
      global.setTimeout = (cb, ms) => { const t = { bei: Z.jetzt + (Number(ms) || 0), cb, unref() { return t; }, ref() { return t; } }; Z.timer.push(t); return t; };
      global.clearTimeout = (t) => { const i = Z.timer.indexOf(t); if (i !== -1) Z.timer.splice(i, 1); else if (t && t.bei === undefined) echt.ct(t); };
      try { return await fn(); } finally { global.setTimeout = echt.st; global.clearTimeout = echt.ct; }
    };
    return Z;
  };

  // Zeitablauf beim Einzelabruf (Uhr-Attrappe, kein echtes Warten): Abbruch an der Frist
  stE = await ohneProbe(speicher());
  let Zt = falscheUhr();
  suE = attR({ vorher: (url, opt) => (new URL(url).searchParams.get('id') === truckIds[2] ? Zt.haengt(opt) : null) });
  const tZ = ECHT();
  ergE = await Zt.mit(() => lauf(stE, suE, { uhr: Zt.uhr, start: 0, grenzeMs: 2000 }));
  const dZ = ECHT() - tZ;
  P = ergE.zustand.produkte || {};
  await pruefe('Zeitablauf beim Einzelabruf (Uhr-Attrappe): Abbruch bei 1,4 s (Grenze 2 s minus 0,6 s fürs Speichern), Etappe endet davor, kein Fehler, kein echtes Warten', () =>
    [Zt.jetzt === 1400 && dZ < 500 && ergE.zustand.fehler === null && P.zahlungen === 2 && P.haengt && P.haengt.n === 1, Zt.jetzt + ' ms Uhr, ' + dZ + ' ms echt ' + JSON.stringify(P).slice(0, 200)]);

  // 429 -> pause
  stE = await ohneProbe(speicher());
  suE = attR({ einzel: async (t) => (t.id === truckIds[7] ? antwortVon(429, {}) : null) });
  ergE = await lauf(stE, suE);
  await pruefe('429 beim Einzelabruf: pause, Stand davor gespeichert (7 geprüft), pause nicht gespeichert', () =>
    [ergE.pause === true && ergE.zustand.produkte.zahlungen === 7 && JSON.parse(stE.roh(KEY)).produkte.zahlungen === 7 && !/pause/.test(stE.roh(KEY)) && ergE.zustand.fehler === null,
      JSON.stringify({ pause: ergE.pause, z: ergE.zustand.produkte && ergE.zustand.produkte.zahlungen })]);
  await pruefe('429: Antwort trägt pause: true, sonst kein pause', () => sj.fuerAntwort(ergE.zustand, { pause: true }).pause === true && !('pause' in sj.fuerAntwort(ergE.zustand)));
  suE = attR({ liste: async (nr) => (nr === 2 ? antwortVon(429, {}) : null) });
  ergE = await lauf(stE, suE);
  await pruefe('429 bei der Artikel-Liste: pause, Stand unverändert', () => ergE.pause === true && ergE.zustand.produkte.zahlungen === 7 && suE.details.length === 0 && ergE.zustand.fehler === null);

  // haengt: dieselbe Zahlung scheitert drei Etappen hintereinander
  stE = await ohneProbe(speicher());
  suE = attR({ einzel: async (t) => (t.id === truckIds[3] ? antwortVon(500, {}) : null) });
  const hs = [];
  for (let i = 0; i < 3; i++) { ergE = await lauf(stE, suE); hs.push(JSON.parse(JSON.stringify(ergE.zustand.produkte || {}))); }
  await pruefe('haengt: zwei Etappen bleibt der Zeiger vor derselben Zahlung (n 1, dann 2)', () =>
    [hs[0].zahlungen === 3 && hs[1].zahlungen === 3 && hs[0].haengt && hs[0].haengt.n === 1 && hs[1].haengt.n === 2 && hs[0].haengt.code === hs[1].haengt.code, JSON.stringify(hs.map((h) => [h.zahlungen, h.haengt]))]);
  await pruefe('haengt: in der dritten Etappe als fehlend übersprungen', () => [hs[2].fehlend === 1 && hs[2].zahlungen > 3 && hs[2].haengt === null, JSON.stringify([hs[2].zahlungen, hs[2].fehlend, hs[2].haengt])]);
  ergE = (await bisArtikel(stE, suE)).r;
  P = ergE.zustand.produkte || {};
  await pruefe('haengt: danach alle übrigen geprüft, nur diese eine fehlt, kein Fehler', () => P.zahlungen === truckIds.length && P.fehlend === 1 && P.fertig === true && ergE.zustand.fehler === null);
  await pruefe('haengt: Antwort ohne den Code der hängenden Zahlung', () => !/TC\d/.test(JSON.stringify(sj.fuerAntwort(hs[1], { sk: SK }))) && !/TC\d/.test(JSON.stringify(sj.fuerAntwort({ v: 1, jahr: 2026, produkte: hs[1] }, { sk: SK }))));

  // 401/403 beim Einzelabruf -> Fehler nicht_erlaubt, Stand davor
  stE = await ohneProbe(speicher());
  suE = attR({ einzel: async (t) => (t.id === truckIds[5] ? antwortVon(403, {}) : null) });
  ergE = await lauf(stE, suE);
  await pruefe('403 beim Einzelabruf: Fehler nicht_erlaubt gespeichert, Stand davor (5 geprüft)', () =>
    [ergE.zustand.fehler === 'nicht_erlaubt' && JSON.parse(stE.roh(KEY)).fehler === 'nicht_erlaubt' && ergE.zustand.produkte.zahlungen === 5 && artZustand(ergE.zustand) === 'fehler', JSON.stringify([ergE.zustand.fehler, ergE.zustand.produkte])]);

  // Neu anfangen nur mit den Artikeln: produkte auf null; Reihenfolge; etag
  const refRoh = JSON.parse(stRef.roh(KEY));
  const nurArtikelNeu = async () => { const st = speicher(); await st.setJSON(KEY, Object.assign({}, refRoh, { produkte: null })); return st; };
  let stN = await nurArtikelNeu();
  suE = attR({ absteigendAb: 3 });
  ergE = await lauf(stN, suE);
  await pruefe('Reihenfolge: zweite Artikel-Seite absteigend -> Fehler reihenfolge, Stand nach der ersten Seite (10)', () =>
    [ergE.zustand.fehler === 'reihenfolge' && JSON.parse(stN.roh(KEY)).fehler === 'reihenfolge' && ergE.zustand.produkte && ergE.zustand.produkte.zahlungen === 10 && artZustand(ergE.zustand) === 'fehler',
      JSON.stringify([ergE.zustand.fehler, ergE.zustand.produkte && ergE.zustand.produkte.zahlungen])]);
  ergE = (await bisArtikel(stN, attR())).r;
  await pruefe('Neu anfangen: produkte null, Zählwerte bleiben, Artikel von vorn gleich, Fehler weg', () =>
    zaehlwerte(ergE.zustand) === zaehlwerte(refRoh) && js(ergE.zustand.produkte.namen) === js(REF.namen) && ergE.zustand.produkte.zahlungen === REF.zahlungen && ergE.zustand.fehler === null);
  stN = await nurArtikelNeu();
  let andereE = null;
  const suA = attR();
  const suB = attR({ einzel: async () => { if (!andereE) { andereE = lauf(stN, suA); await andereE; } return null; } });
  const verlE = await lauf(stN, suB);
  await pruefe('etag: Artikel-Durchgang gleichzeitig, Verlierer bekommt den gespeicherten Stand', async () => verlE.konflikt === true && (await andereE).konflikt !== true && JSON.stringify(verlE.zustand) === JSON.stringify(sj.normal(JSON.parse(stN.roh(KEY)), 2026)));
  await pruefe('etag: gleichzeitig trotzdem einfach gezählt', () => { const p = JSON.parse(stN.roh(KEY)).produkte; return js(p.namen) === js(REF.namen) && p.zahlungen === REF.zahlungen; });

  // Artikel-Liste scheitert (Auftrag des Koordinators): Etappe endet, Stand bleibt, kein gespeicherter Fehler
  for (const [name, liste] of [
    ['503', async (nr) => (nr === 2 ? antwortVon(503, {}) : null)],
    ['Netzfehler', async (nr) => { if (nr === 2) throw new Error('Netz weg'); return null; }],
    ['Antwort ohne JSON', async (nr) => (nr === 2 ? { ok: true, status: 200, json: async () => { throw new Error('kein JSON'); } } : null)],
  ]) {
    stN = await nurArtikelNeu();
    suE = attR({ liste });
    ergE = await lauf(stN, suE);
    await pruefe('Artikel-Liste ' + name + ': Etappe endet, kein gespeicherter Fehler, Durchgang läuft weiter', () =>
      [ergE.zustand.fehler === null && JSON.parse(stN.roh(KEY)).fehler === null && suE.details.length === 0 && artZustand(ergE.zustand) === 'laeuft' && sj.fuerAntwort(ergE.zustand).zustand === 'fertig',
        JSON.stringify([ergE.zustand.fehler, artZustand(ergE.zustand)])]);
  }
  stN = await nurArtikelNeu();
  Zt = falscheUhr();
  suE = attR({ liste: (nr, url, opt) => (nr === 2 ? Zt.haengt(opt) : null) });
  const tL = ECHT();
  ergE = await Zt.mit(() => lauf(stN, suE, { uhr: Zt.uhr, start: 0, grenzeMs: 2000 }));
  const dL = ECHT() - tL;
  await pruefe('Artikel-Liste Zeitablauf (Uhr-Attrappe): Abbruch bei 1,4 s (2 s minus 0,6 s), kein gespeicherter Fehler, kein echtes Warten', () =>
    [Zt.jetzt === 1400 && dL < 500 && ergE.zustand.fehler === null && JSON.parse(stN.roh(KEY)).fehler === null && artZustand(ergE.zustand) === 'laeuft', Zt.jetzt + ' ms Uhr, ' + dL + ' ms echt']);
  ergE = (await bisArtikel(stN, attR())).r;
  await pruefe('Artikel-Liste: nach dem Aussetzer macht die nächste Etappe weiter', () => js(ergE.zustand.produkte.namen) === js(REF.namen) && ergE.zustand.produkte.fertig === true);

  /* Dritte Nachbesserung: scheitert jeder Einzelabruf (Störung bei SumUp), wird nichts
     übersprungen. Ablauf wie die Browser-Schleife in admin-wrapped.js (markeVon, Halt
     nach drei Schritten ohne Fortschritt), Start mit fertigem Zählen. */
  const markeWie = (su) => su.anzahl + '|' + su.bis + '|' + (su.artikel ? su.artikel.zahlungen : '');
  const wieBrowser = async (st, holen, max, extra) => {
    let letzt = markeWie(sj.fuerAntwort(JSON.parse(st.roh(KEY)), { sk: SK })), gleich = 0, schritte = 0, halt = false, e = null;
    const hs = [];
    while (schritte < (max || 30)) {
      schritte++;
      e = await lauf(st, holen, extra);
      hs.push(e.zustand.produkte && e.zustand.produkte.haengt ? e.zustand.produkte.haengt.n : null);
      const su = sj.fuerAntwort(e.zustand, { sk: SK, pause: e.pause === true });
      const nochOffen = su.zustand === 'laeuft' || (su.zustand === 'fertig' && su.artikel.zustand === 'laeuft');
      if (!nochOffen) break;
      const m = markeWie(su);
      gleich = m === letzt ? gleich + 1 : 0;
      letzt = m;
      if (gleich >= 3) { halt = true; break; }
    }
    return { e, schritte, halt, hs };
  };
  {
    const stS = await nurArtikelNeu();
    const suS = attR({ einzel: async () => antwortVon(500, {}) });
    const w = await wieBrowser(stS, suS);
    const pS = w.e.zustand.produkte || {};
    await pruefe('Alle Einzelabrufe 500: wie die Browser-Schleife Halt nach drei Schritten ohne Fortschritt, nichts übersprungen, fehlend 0', () =>
      [w.halt && w.schritte === 3 && pS.fehlend === 0 && pS.zahlungen === 0 && w.e.zustand.fehler === null, JSON.stringify({ halt: w.halt, schritte: w.schritte, zahlungen: pS.zahlungen, fehlend: pS.fehlend })]);
    await pruefe('Alle Einzelabrufe 500: haengt bleibt leer, solange nichts antwortet (auch in der vierten Etappe)', async () => {
      const e4 = await lauf(stS, suS);
      const h4 = e4.zustand.produkte.haengt;
      return [w.hs.length === 3 && w.hs.every((n) => n === null) && h4 === null && e4.zustand.produkte.fehlend === 0, JSON.stringify(w.hs) + ' dann ' + JSON.stringify(h4)];
    });
    const eS = (await bisArtikel(stS, attR())).r;
    await pruefe('Alle Einzelabrufe 500: antwortet SumUp wieder, laufen die Artikel normal zu Ende (gleiche Zählung, fehlend 0)', () =>
      [artZustand(eS.zustand) === 'fertig' && js(eS.zustand.produkte.namen) === js(REF.namen) && eS.zustand.produkte.fehlend === 0 && eS.zustand.produkte.zahlungen === REF.zahlungen,
        JSON.stringify(eS.zustand.produkte).slice(0, 200)]);
  }

  /* Fünfte Nachbesserung: Etappen, in denen sonst nichts antwortet (Störung), zählen nicht für
     haengt. Nach drei gestörten Etappen scheitert die erste Zahlung einmal, der Rest antwortet:
     Sie gilt noch nicht als fehlend, erst nach drei Etappen mit Antworten. */
  {
    const stH = await nurArtikelNeu();
    const gestoert = attR({ einzel: async () => antwortVon(500, {}) });
    for (let k = 0; k < 3; k++) await lauf(stH, gestoert);
    const suH = attR({ einzel: async (t) => (t.id === truckIds[0] ? antwortVon(500, {}) : null) });
    const eH = await lauf(stH, suH);
    const pH = eH.zustand.produkte || {};
    await pruefe('Nach drei gestörten Etappen scheitert die erste Zahlung einmal (Rest antwortet): noch nicht fehlend, haengt n 1', () =>
      [pH.fehlend === 0 && pH.zahlungen === 0 && (pH.haengt || {}).n === 1 && eH.zustand.fehler === null, JSON.stringify([pH.zahlungen, pH.fehlend, pH.haengt && pH.haengt.n])]);
    const hH = [];
    for (let k = 0; k < 2; k++) hH.push((await lauf(stH, suH)).zustand.produkte || {});
    await pruefe('Danach zählt sie erst in der dritten Etappe mit Antworten als fehlend (n 2, dann übersprungen)', () =>
      [(hH[0].haengt || {}).n === 2 && hH[0].fehlend === 0 && hH[1].fehlend === 1 && hH[1].haengt === null, JSON.stringify(hH.map((h) => [h.zahlungen, h.fehlend, h.haengt && h.haengt.n]))]);
  }

  // Unerwartete 4xx (Schnittstelle geändert): harter Fehler abgelehnt, kein Aussetzer
  for (const status of [400, 405, 410, 422]) {
    const stU = await nurArtikelNeu();
    const w = await wieBrowser(stU, attR({ einzel: async () => antwortVon(status, {}) }));
    const pU = w.e.zustand.produkte || {};
    const su = sj.fuerAntwort(w.e.zustand, { sk: SK });
    await pruefe('Alle Einzelabrufe ' + status + ': Fehler abgelehnt gespeichert, Schleife hält nach dem ersten Schritt, nichts fehlend', () =>
      [w.schritte === 1 && !w.halt && w.e.zustand.fehler === 'abgelehnt' && JSON.parse(stU.roh(KEY)).fehler === 'abgelehnt' && su.zustand === 'fehler' && su.fehler === 'abgelehnt'
        && artZustand(w.e.zustand) === 'fehler' && pU.fehlend === 0 && pU.zahlungen === 0 && pU.haengt === null, JSON.stringify({ s: w.schritte, f: w.e.zustand.fehler, z: su.zustand, p: [pU.zahlungen, pU.fehlend, pU.haengt] })]);
  }
  {
    // Fünfte Nachbesserung: Eine einzelne Zahlung mit unerwarteter 4xx sperrt den Durchgang nicht,
    // wenn SumUp in der Etappe sonst antwortet; sie zählt wie 404 als fehlend
    for (const [status, nr] of [[400, 5], [422, 0]]) {
      const stU = await nurArtikelNeu();
      const suU = attR({ einzel: async (t) => (t.id === truckIds[nr] ? antwortVon(status, {}) : null) });
      const eU = (await bisArtikel(stU, suU)).r;
      const pU = eU.zustand.produkte || {};
      await pruefe('Eine Zahlung ' + status + ' (' + (nr ? 'mitten in der Welle' : 'erste der Welle') + '), Rest ok: kein Fehler, fertig, fehlend 1, nicht wiederholt', () =>
        [eU.zustand.fehler === null && artZustand(eU.zustand) === 'fertig' && pU.fehlend === 1 && pU.zahlungen === truckIds.length && pU.haengt === null
          && suU.details.filter((id) => id === truckIds[nr]).length === 1, JSON.stringify([eU.zustand.fehler, artZustand(eU.zustand), pU.zahlungen, pU.fehlend])]);
    }
    const stL = await nurArtikelNeu();
    const suL = attR({ liste: async (nr) => (nr === 2 ? antwortVon(410, {}) : null) });
    const eL = await lauf(stL, suL);
    await pruefe('410 bei der Artikel-Liste: Fehler abgelehnt gespeichert, kein Einzelabruf', () =>
      [eL.zustand.fehler === 'abgelehnt' && JSON.parse(stL.roh(KEY)).fehler === 'abgelehnt' && suL.details.length === 0 && artZustand(eL.zustand) === 'fehler', JSON.stringify([eL.zustand.fehler, suL.details.length])]);
    const eW = (await bisArtikel(stL, attR())).r;
    await pruefe('abgelehnt: der nächste Abgleich versucht es neu, Fehler weg, Artikel fertig', () =>
      [eW.zustand.fehler === null && artZustand(eW.zustand) === 'fertig' && js(eW.zustand.produkte.namen) === js(REF.namen), JSON.stringify([eW.zustand.fehler, artZustand(eW.zustand)])]);
  }

  // 408 (Request Timeout) ist ein Aussetzer wie 5xx oder ein Zeitablauf, kein harter Fehler (vierte Nachbesserung)
  {
    let einmal = true;
    stE = await ohneProbe(speicher());
    suE = attR({ einzel: async (t) => { if (t.id === truckIds[9] && einmal) { einmal = false; return antwortVon(408, {}); } return null; } });
    ergE = await lauf(stE, suE);
    P = ergE.zustand.produkte || {};
    await pruefe('408 einmal beim Einzelabruf: Aussetzer, zweiter Versuch klappt, Etappe läuft weiter bis fertig, nichts fehlend', () =>
      [ergE.zustand.fehler === null && js(P.namen) === js(REF.namen) && P.fehlend === 0 && P.fertig === true && suE.details.filter((id) => id === truckIds[9]).length === 2,
        JSON.stringify([ergE.zustand.fehler, P.zahlungen, P.fehlend, P.fertig])]);
    stE = await ohneProbe(speicher());
    suE = attR({ einzel: async (t) => (t.id === truckIds[9] ? antwortVon(408, {}) : null) });
    const h8 = [];
    for (let k = 0; k < 3; k++) { ergE = await lauf(stE, suE); h8.push(JSON.parse(JSON.stringify(ergE.zustand.produkte || {}))); }
    await pruefe('408 immer bei einer Zahlung: kein gespeicherter Fehler, haengt n 1 und 2, in der dritten Etappe als fehlend übersprungen', () =>
      [ergE.zustand.fehler === null && h8[0].zahlungen === 9 && (h8[0].haengt || {}).n === 1 && (h8[1].haengt || {}).n === 2 && h8[2].fehlend === 1 && h8[2].haengt === null,
        JSON.stringify([ergE.zustand.fehler, h8.map((h) => [h.zahlungen, h.fehlend, h.haengt])])]);
    const stL8 = await nurArtikelNeu();
    const suL8 = attR({ liste: async (nr) => (nr === 2 ? antwortVon(408, {}) : null) });
    const eL8 = await lauf(stL8, suL8);
    const okL8 = eL8.zustand.fehler === null && JSON.parse(stL8.roh(KEY)).fehler === null && suL8.details.length === 0 && artZustand(eL8.zustand) === 'laeuft';
    const eW8 = (await bisArtikel(stL8, attR())).r;
    await pruefe('408 bei der Artikel-Liste: Aussetzer, kein gespeicherter Fehler, die nächste Etappe macht weiter bis fertig', () =>
      [okL8 && artZustand(eW8.zustand) === 'fertig' && js(eW8.zustand.produkte.namen) === js(REF.namen), JSON.stringify([eL8.zustand.fehler, artZustand(eL8.zustand), suL8.details.length, artZustand(eW8.zustand)])]);
  }

  // Nichts Neues: kein zweiter Listenabruf, wenn die Artikel das Zählen eingeholt haben
  suE = attR();
  await lauf(stRef, suE);
  await pruefe('Eingeholt: nächste Etappe ohne Listenabruf und Einzelabruf für Artikel', () => [suE.aufrufe.filter((u) => u.includes('/history')).length === 1 && suE.details.length === 0, suE.aufrufe.length + ' Abrufe']);

  /* Vierte Nachbesserung: Die letzte offene Zahlung bis zum Zähl-Zeiger darf nach haengtMax
     Etappen übersprungen werden, auch wenn kein anderer Einzelabruf antwortet (die Liste hat
     geantwortet). Scheitern zwei offene Zahlungen, bleibt es beim Halt der Schleife.
     Auf Kopien des Referenzstands, am nächsten Tag kommen neue Zahlungen dazu. */
  {
    const kopie = async () => { const st = speicher(); await st.setJSON(KEY, JSON.parse(stRef.roh(KEY))); return st; };
    const morgen = { jetzt: JETZT + 86400000 };
    const weg = (...ts) => { for (const t of ts) R.splice(R.indexOf(t), 1); };
    const neu1 = zahlung('2026-12-08T09:00:00Z', 'POS');
    const neuE = zahlung('2026-12-08T09:05:00Z', 'ECOM', { text: 'Grilln Chill Bestellung' });
    R.push(neu1, neuE);
    const w1 = await wieBrowser(await kopie(), attR({ einzel: async (t) => (t.id === neu1.id ? antwortVon(500, {}) : null) }), 10, morgen);
    const p1 = w1.e.zustand.produkte || {};
    await pruefe('Letzte offene Zahlung scheitert immer (nur ECOM dahinter): nach drei Etappen fehlend 1, fertig, die Schleife endet ohne Halt', () =>
      [!w1.halt && w1.schritte === 3 && w1.hs.join() === '1,2,' && p1.fehlend === 1 && p1.zahlungen === REF.zahlungen + 1 && p1.fertig === true && p1.offen === false && p1.haengt === null
        && artZustand(w1.e.zustand) === 'fertig' && w1.e.zustand.fehler === null && js(p1.namen) === js(REF.namen),
        JSON.stringify({ halt: w1.halt, schritte: w1.schritte, hs: w1.hs, zahlungen: p1.zahlungen - REF.zahlungen, fehlend: p1.fehlend, fertig: p1.fertig, fehler: w1.e.zustand.fehler })]);
    weg(neuE);
    const neu2 = zahlung('2026-12-08T09:30:00Z', 'POS');
    R.push(neu2);
    const w2 = await wieBrowser(await kopie(), attR({ einzel: async (t) => ([neu1.id, neu2.id].includes(t.id) ? antwortVon(500, {}) : null) }), 10, morgen);
    const p2 = w2.e.zustand.produkte || {};
    await pruefe('Zwei offene Zahlungen scheitern beide: kein Überspringen, fehlend 0, die Schleife hält an', () =>
      [w2.halt && w2.schritte === 4 && w2.hs.every((n) => n === null) && p2.fehlend === 0 && p2.zahlungen === REF.zahlungen && p2.offen === true && artZustand(w2.e.zustand) === 'laeuft' && w2.e.zustand.fehler === null,
        JSON.stringify({ halt: w2.halt, schritte: w2.schritte, hs: w2.hs, zahlungen: p2.zahlungen - REF.zahlungen, fehlend: p2.fehlend, offen: p2.offen, art: artZustand(w2.e.zustand) })]);
    weg(neu1, neu2);
  }

  // Neue Zahlungen am nächsten Tag: Artikel holen nur das Neue
  const neuT = zahlung('2026-12-08T10:00:00Z', 'POS');
  PR.set(neuT.id, [{ name: NAME.kubis, quantity: 2 }]);
  R.push(neuT);
  suE = attR();
  ergE = await lauf(stRef, suE, { jetzt: JETZT + 86400000 });
  await pruefe('Neuer Tag: nur die neue Zahlung einzeln abgerufen, Kubis Special + 2', () =>
    [suE.details.join() === neuT.id && ergE.zustand.produkte.namen[NAME.kubis] === REF.namen[NAME.kubis] + 2 && ergE.zustand.produkte.zahlungen === REF.zahlungen + 1, suE.details.join()]);
  R.pop();

  // 200-Namen-Grenze
  const viele = [];
  for (let i = 1; i <= 205; i++) viele.push({ name: i + ' - Artikel ' + String(i).padStart(3, '0'), quantity: 1 });
  ergE = await lauf(await ohneProbe(speicher()), sumupAttrappe([zahlung('2026-10-20T10:00:00Z', 'POS')], { produkte: () => viele }));
  await pruefe('200-Namen-Grenze: 200 Namen, der Rest unter andere', () => [ergE.zustand.produkte && Object.keys(ergE.zustand.produkte.namen).length === 200 && ergE.zustand.produkte.andere === 5, ergE.zustand.produkte && Object.keys(ergE.zustand.produkte.namen).length]);

  // Zeitbudget mit Uhr-Attrappe: kein Abruf beginnt nach 7,1 s (Restzeit unter 0,8 s bis 7,9 s,
  // also 0,6 s vor der Grenze von 8,5 s)
  uhrE = 0;
  // Zeitablauf einmal (Uhr-Attrappe): mit genug Restzeit sofort wiederholt, sonst nicht
  for (const [grenzeMs, nochmal] of [[4800, true], [4500, false]]) {
    const Zn = falscheUhr();
    let versuche = 0;
    const suN = attR({ vorher: (url, opt) => { if (new URL(url).searchParams.get('id') === truckIds[2] && ++versuche === 1) return Zn.haengt(opt); return null; } });
    const stN0 = await ohneProbe(speicher());
    const eN = await Zn.mit(() => lauf(stN0, suN, { uhr: Zn.uhr, start: 0, grenzeMs }));
    const pN = eN.zustand.produkte || {};
    await pruefe('Zeitablauf einmal, Grenze ' + grenzeMs + ' ms (Rest nach 3 s Frist ' + (grenzeMs - 600 - 3000) + ' ms): ' + (nochmal ? 'zweiter Versuch, Etappe läuft weiter' : 'kein zweiter Versuch unter 1 s, Etappe endet davor'), () =>
      [Zn.jetzt === 3000 && (nochmal ? versuche === 2 && pN.zahlungen > 2 && pN.haengt === null : versuche === 1 && pN.zahlungen === 2 && pN.haengt && pN.haengt.n === 1) && eN.zustand.fehler === null,
        Zn.jetzt + ' ms, Versuche ' + versuche + ', ' + JSON.stringify([pN.zahlungen, pN.haengt])]);
  }

  const starts = [];
  suE = attR({ vorher: async () => { starts.push(uhrE); await null; uhrE += 300; } });
  ergE = await lauf(await ohneProbe(speicher()), suE, { uhr: () => uhrE, start: 0 });
  await pruefe('Zeitbudget: kein Abruf beginnt mit weniger als 0,8 s Restzeit bis 7,9 s ab Handlerstart (8,5 s minus 0,6 s)', () =>
    [starts.length > 8 && starts.every((s) => s <= sj.GRENZEN.etappeMs - sj.GRENZEN.speichernMs - sj.GRENZEN.abrufMinMs) && sj.GRENZEN.etappeMs === 8500 && artZustand(ergE.zustand) === 'laeuft' && suE.details.length > 6, starts.join()]);

  // 8,5 s inklusive Speichern (Nachbesserung): Liste 0,1 s, Einzelabrufe antworten knapp vor ihrer
  // Frist, jeder Zugriff auf den Speicher dauert 0,25 s. Mit Konflikt: ein anderer Abgleich
  // speichert ab 7 s dazwischen, dann folgt auf das gescheiterte setJSON noch ein Lesen.
  const zeitSpeicher = (Z, innen, stoerAb) => {
    const ops = [];
    let gestoert = false;
    const dauert = async (art, fn) => { const r = await fn(); await null; Z.jetzt += 250; ops.push([art, Z.jetzt]); return r; };
    return {
      m: innen.m, roh: innen.roh, ops,
      get: (k, o) => dauert('get', () => innen.get(k, o)),
      getWithMetadata: (k, o) => dauert('lesen', () => innen.getWithMetadata(k, o)),
      setJSON: (k, w, o) => {
        if (stoerAb != null && !gestoert && Z.jetzt >= stoerAb && innen.m.has(k)) {
          gestoert = true;
          innen.m.set(k, { w: innen.m.get(k).w, etag: '"fremd"' });
        }
        return dauert('setJSON', () => innen.setJSON(k, w, o));
      },
    };
  };
  const langsam = (Z) => async (url) => {
    const t = Z.letzter();   // Frist dieses Abrufs
    await null;
    if (url.includes('/history')) Z.jetzt += 100;
    else Z.jetzt = Math.max(Z.jetzt, t.bei - 10);   // Antwort knapp vor der Frist
  };
  for (const [name, stoerAb] of [['ohne Konflikt', null], ['mit Konflikt und Lesen', 7000]]) {
    const Zs = falscheUhr();
    const stS = zeitSpeicher(Zs, await nurArtikelNeu(), stoerAb);
    const suS = attR({ vorher: langsam(Zs) });
    const eS = await Zs.mit(() => lauf(stS, suS, { uhr: Zs.uhr, start: 0 }));
    const sets = stS.ops.filter((x) => x[0] === 'setJSON');
    const letzt = Math.max(...stS.ops.map((x) => x[1]));
    await pruefe('8,5 s inklusive Speichern (' + name + '): langsame Einzelabrufe über mehrere Wellen, letzter Speicherzugriff spätestens bei 8.500 ms', () =>
      [suS.details.length > 12 && sets.length >= 3 && letzt <= 8500 && (stoerAb == null ? eS.konflikt !== true : eS.konflikt === true && stS.ops[stS.ops.length - 1][0] === 'lesen'),
        'Einzelabrufe ' + suS.details.length + ', Zugriffe ' + stS.ops.map((x) => x[0] + '@' + x[1]).join(' ')]);
  }
  await pruefe('GRENZEN.speichernMs: 600 ms vor der Grenze bleiben fürs Speichern', () => sj.GRENZEN.speichernMs === 600);

  // Kopplung haengtMax <-> Browser-Schleife (zweite Nachbesserung): Die Schleife in admin-wrapped.js
  // hält nach höchstens drei Schritten ohne Fortschritt an; eine Zahlung, die immer scheitert, muss
  // vorher als fehlend zählen (höchstens haengtMax - 1 Schritte ohne Fortschritt)
  await pruefe('GRENZEN.haengtMax höchstens 3', () => [sj.GRENZEN.haengtMax <= 3, String(sj.GRENZEN.haengtMax)]);
  await pruefe('Admin-Skript hält nach höchstens drei Schritten ohne Fortschritt an, nicht vor haengtMax', () => {
    const quelle = require('fs').readFileSync(path.join(W, 'admin-wrapped.js'), 'utf8');
    const halt = quelle.match(/if \(SU\.gleich >= (\d+)\) \{ ende\(/g) || [];
    const n = halt.length === 1 ? Number(halt[0].match(/\d+/)[0]) : NaN;
    const zaehlt = /SU\.gleich = still \? SU\.gleich \+ 1 : 0;/.test(quelle);
    return [n <= 3 && sj.GRENZEN.haengtMax <= n && zaehlt, 'Halt bei ' + n + ', haengtMax ' + sj.GRENZEN.haengtMax + ', Zähler ' + zaehlt];
  });

  // Zweite Nachbesserung: auch das Zählen hält 8,5 s samt Speichern ein, und ohne Restzeit
  // beginnt der Artikel-Durchgang nicht (er speichert dann nichts zusätzlich). Zählseiten
  // dauern 0,73 s, die sechste und letzte beginnt bei 5,15 s und antwortet knapp vor ihrer Frist.
  const zaehlLangsam = (Z, letzte) => {
    let n = 0;
    return async (url) => {
      const t = Z.letzter();   // Frist dieses Abrufs
      await null;
      if (!url.includes('/history')) { Z.jetzt = Math.max(Z.jetzt, t.bei - 10); return; }
      n++;
      if (n === letzte) Z.jetzt = Math.max(Z.jetzt, t.bei - 10); else Z.jetzt += 730;
    };
  };
  for (const [name, stoerAb] of [['ohne Konflikt', null], ['mit Konflikt und Lesen', 7000]]) {
    const Zz = falscheUhr();
    const stZ = zeitSpeicher(Zz, await ohneProbe(speicher()), stoerAb);
    const suZ = attR({ vorher: zaehlLangsam(Zz, 6) });
    const eZ = await Zz.mit(() => lauf(stZ, suZ, { uhr: Zz.uhr, start: 0 }));
    const sets = stZ.ops.filter((x) => x[0] === 'setJSON').length;
    const letzt = Math.max(...stZ.ops.map((x) => x[1]));
    const info = 'Listenabrufe ' + listenAbrufe(suZ.aufrufe) + ', Zugriffe ' + stZ.ops.map((x) => x[0] + '@' + x[1]).join(' ');
    if (stoerAb == null) {
      await pruefe('Zählen: letzte Zählseite langsam, letzter Speicherzugriff spätestens bei 8.500 ms, danach kein Artikel-Durchgang und kein zusätzliches Speichern', () =>
        [letzt <= 8500 && listenAbrufe(suZ.aufrufe) === 6 && suZ.details.length === 0 && sets === 6 && eZ.zustand.fertig === true && eZ.zustand.produkte === null, info]);
      await pruefe('Zählen fertig, Artikel noch nicht begonnen: Artikel „laeuft“ (abgeleitet, nichts gespeichert), damit der Browser weiterfragt', () =>
        [sa.zustandVon(eZ.zustand) === 'laeuft' && sj.fuerAntwort(eZ.zustand, { sk: SK }).artikel.zustand === 'laeuft' && JSON.parse(stZ.roh(KEY)).produkte == null,
          sa.zustandVon(eZ.zustand) + ' ' + JSON.stringify(JSON.parse(stZ.roh(KEY)).produkte)]);
      const eW = (await bisArtikel(stZ, attR())).r;
      await pruefe('Zählen fertig ohne Restzeit: die nächste Etappe holt die Artikel, gleiche Zählung', () =>
        [artZustand(eW.zustand) === 'fertig' && js(eW.zustand.produkte.namen) === js(REF.namen) && eW.zustand.produkte.zahlungen === REF.zahlungen, artZustand(eW.zustand)]);
    } else {
      await pruefe('Zählen: letzte Zählseite langsam, mit Konflikt und Lesen, letzter Speicherzugriff spätestens bei 8.500 ms', () =>
        [letzt <= 8500 && eZ.konflikt === true && stZ.ops[stZ.ops.length - 1][0] === 'lesen', info]);
    }
  }
  await pruefe('Zählen ohne Rest: kein Zählabruf endet später als 0,6 s vor der Grenze (Uhr-Attrappe, Grenze 3 s)', async () => {
    const Zg = falscheUhr();
    const suG = attR({ vorher: zaehlLangsam(Zg, 1) });
    const stG = await ohneProbe(speicher());
    await Zg.mit(() => lauf(stG, suG, { uhr: Zg.uhr, start: 0, grenzeMs: 3000 }));
    return [Zg.jetzt === 2390 && listenAbrufe(suG.aufrufe) === 1, Zg.jetzt + ' ms'];
  });

  // Neue Zahlungen beim Zählen, aber keine Zeit mehr für die Artikel: Das Zählen setzt
  // produkte.offen in seinem eigenen Speichern, kein zweites Speichern
  {
    const neuO = zahlung('2026-12-08T10:00:00Z', 'POS');
    PR.set(neuO.id, [{ name: NAME.kubis, quantity: 2 }]);
    R.push(neuO);
    const Zo = falscheUhr();
    const innen = speicher();
    await innen.setJSON(KEY, refRoh);
    const stO = zeitSpeicher(Zo, innen, null);
    const suO = attR({ vorher: zaehlLangsam(Zo, 1) });
    const eO = await Zo.mit(() => lauf(stO, suO, { uhr: Zo.uhr, start: 0, grenzeMs: 3000, jetzt: JETZT + 86400000 }));
    const pO = eO.zustand.produkte || {};
    const sets = stO.ops.filter((x) => x[0] === 'setJSON').length;
    const letzt = Math.max(...stO.ops.map((x) => x[1]));
    await pruefe('Neue Zahlung, keine Zeit für Artikel: ein Speichern, produkte.offen gesetzt, Artikel „laeuft“, Grenze gehalten', () =>
      [sets === 1 && letzt <= 3000 && pO.offen === true && pO.zahlungen === REF.zahlungen && suO.details.length === 0 && sa.zustandVon(eO.zustand) === 'laeuft'
        && eO.zustand.anzahl.POS === refRoh.anzahl.POS + 1 && JSON.parse(innen.roh(KEY)).produkte.offen === true,
        'Zugriffe ' + stO.ops.map((x) => x[0] + '@' + x[1]).join(' ') + ' ' + JSON.stringify({ offen: pO.offen, z: sa.zustandVon(eO.zustand) })]);
    const eN = (await bisArtikel(stO, attR(), { jetzt: JETZT + 86400000 })).r;
    await pruefe('Neue Zahlung: die nächste Etappe holt sie nach, Artikel wieder „fertig“', () =>
      [artZustand(eN.zustand) === 'fertig' && eN.zustand.produkte.namen[NAME.kubis] === REF.namen[NAME.kubis] + 2 && eN.zustand.produkte.zahlungen === REF.zahlungen + 1,
        artZustand(eN.zustand) + ' ' + JSON.stringify(eN.zustand.produkte && eN.zustand.produkte.namen[NAME.kubis])]);
    R.pop();
  }

  // artikelName stabil: ein langer Name übersteht Speichern und Lesen
  await pruefe('artikelName: Name mit Leerzeichen an der 40-Zeichen-Grenze übersteht Speichern und Lesen (normalProdukte verwirft ihn nicht)', async () => {
    const st = await ohneProbe(speicher());
    await lauf(st, sumupAttrappe([zahlung('2026-10-20T10:00:00Z', 'POS')], { produkte: () => [{ name: LANG, quantity: 2 }] }));
    const namen = sj.normal(JSON.parse(st.roh(KEY)), 2026).produkte.namen;
    return [namen[sj.artikelName(LANG)] === 2 && Object.keys(namen).length === 1, JSON.stringify(namen)];
  });

  // normalProdukte: Speisekarte und Grenzen aus den Argumenten bzw. Optionen
  const KARTE_H = { MENU: [{ id: 'hs', name: 'Halloumi Spezial', cat: 'burger' }] };
  await pruefe('normalProdukte: Speisekarte und Grenzen aus den Argumenten, sonst Vorgabe', () => {
    const roh = { namen: { 'Halloumi Spezial': 2, '01 - Classic Burger': 1, '02 - Cheese Burger': 1 }, amRand: ['TC1', 'TC2', 'TC3'] };
    const eigen = sa.normalProdukte(roh, KARTE_H, { artikelNamenMax: 2, amRandMax: 2 });
    const vorgabe = sa.normalProdukte(roh);
    return [js(eigen.namen) === js({ 'Halloumi Spezial': 2, '01 - Classic Burger': 1 }) && eigen.amRand.length === 2
      && js(vorgabe.namen) === js({ '01 - Classic Burger': 1, '02 - Cheese Burger': 1 }) && vorgabe.amRand.length === 3, JSON.stringify([eigen.namen, eigen.amRand, vorgabe.namen])];
  });
  await pruefe('Eigene Speisekarte (o.sk): Namen ohne Nummer überstehen das Fortsetzen über zwei Etappen', async () => {
    const st = await ohneProbe(speicher());
    // zweimal 503 (auch die sofortige Wiederholung scheitert), damit die erste Etappe dort endet
    let mal = 0;
    const su = attR({ produkte: () => [{ name: 'Halloumi Spezial', quantity: 1 }],
      einzel: async (t) => { if (t.id === truckIds[9] && mal < 2) { mal++; return antwortVon(503, {}); } return null; } });
    const e1 = await lauf(st, su, { sk: KARTE_H });
    const e2 = await lauf(st, su, { sk: KARTE_H });
    const p = e2.zustand.produkte;
    return [e1.zustand.produkte.zahlungen === 9 && p.namen['Halloumi Spezial'] === truckIds.length && p.fertig === true, JSON.stringify([e1.zustand.produkte.namen, p.namen])];
  });

  // normal(): produkte bleibt erhalten und wird geprüft
  await pruefe('normal: produkte bleibt erhalten (Version 1)', () => { const n1 = sj.normal(refRoh, 2026); return n1.v === 1 && n1.produkte && js(n1.produkte.namen) === js(REF.namen) && n1.produkte.zahlungen === REF.zahlungen && n1.produkte.fertig === true; });
  await pruefe('normal: Unbrauchbares in produkte wird bereinigt', () => {
    const n2 = sj.normal({ v: 1, jahr: 2026, produkte: { bis: 'quatsch', amRand: [1, 'TC1'], zahlungen: -3, mitArtikeln: 1.5, ohneArtikel: 2, fehlend: '4',
      namen: { '<b>x</b>': 2, '01 - Pommes': 'viele', '01 - Classic Burger': 4 }, andere: 2, haengt: { code: 5, n: 'x' }, fertig: 'ja', offen: true } }, 2026).produkte;
    return [n2 && n2.bis === null && n2.amRand.join() === 'TC1' && n2.zahlungen === 0 && n2.mitArtikeln === 0 && n2.ohneArtikel === 2 && n2.fehlend === 0
      && js(n2.namen) === js({ '01 - Classic Burger': 4 }) && n2.andere === 2 && n2.haengt === null && n2.fertig === false && n2.offen === true, JSON.stringify(n2)];
  });
  await pruefe('normal: produkte null bleibt null (Artikel neu anfangen)', () => sj.normal({ v: 1, jahr: 2026, produkte: null }, 2026).produkte === null && sj.normal({ v: 1, jahr: 2026 }, 2026).produkte === null);

  // Antwort: höchstens 10 unbekannte Namen, nach Stück
  await pruefe('Antwort: höchstens 10 nicht zugeordnete Namen, häufigste zuerst', () => {
    const namen = { [NAME.classic]: 150 };
    for (let i = 0; i < 12; i++) namen[(30 + i) + ' \u2013 Neu ' + i] = i + 1;
    const a = sj.fuerAntwort({ v: 1, jahr: 2026, anzahl: { POS: 50, CASH: 30, ECOM: 5, sonst: 0 }, fertig: true, aktualisiert: '2026-12-08T11:00:00.000Z',
      produkte: Object.assign(sa.leerProdukte(), { fertig: true, zahlungen: 80, namen }) }, { sk: SK }).artikel;
    return [a.zustand === 'fertig' && a.truck === 80 && a.burger === 150 && a.unbekannt.length === 10 && a.unbekannt[0] === 'Neu 11', JSON.stringify(a)];
  });

  /* ---- Folien mit SumUp-Artikeln ---- */
  const JAHRESNAMEN = { [NAME.classic]: 1800, [NAME.cheese]: 1500, [NAME.chili]: 900, [NAME.crispy]: 700, [NAME.kubis]: 1200, [NAME.double]: 600,
    [NAME.pommes]: 2000, [NAME.menuP]: 900, [NAME.menuS]: 400, '20 \u2013 Dip Mango Curry': 300, '21 \u2013 Dip Mayo': 120, [NAME.kola]: 800 };
  const kasse = (namen, fertig) => bw.kassenArtikel(sa.auswertung({ v: 1, jahr: 2026, produkte: Object.assign(sa.leerProdukte(), { fertig: fertig !== false, namen }) }, SK), SK);
  const mitKasse = (fn, namen, fertig) => { const d = mitSu(); d.artikel = kasse(namen || JAHRESNAMEN, fertig); if (fn) fn(d); return d; };
  await pruefe('Kasse: Burger gesamt, Top 3, Beilagen, Dip, doppelt aus den Artikeln', () => {
    const k = kasse(JAHRESNAMEN);
    return [k.fertig === true && k.burger === 6100 && k.burgerTop.map((b) => b.id).join() === 'classic,cheese,kubis' && k.beilagen.pommes === 2900 && k.beilagen.spommes === 400
      && k.dipTop.id === 'dip-mango' && nah(k.doppelt.anteil, 1800 / 6100), JSON.stringify(k)];
  });
  await pruefe('Kasse: Burger ohne Eintrag in der Speisekarte zählen in Summe, Anteilen und doppelt mit', () => {
    const k = kasse({ [NAME.cheese]: 60, [NAME.kubis]: 20, '00 \u2014 Kayseri Burger': 20, [NAME.double]: 10 });
    return [k.burger === 100 && k.burgerTop[0].id === 'cheese' && nah(k.burgerTop[0].anteil, 0.6) && k.doppelt.stueck === 30 && nah(k.doppelt.anteil, 0.3), JSON.stringify(k)];
  });
  await pruefe('Folien mit SumUp-Artikeln: Reihenfolge unverändert (19)', () => [ids(mitKasse()) === ALLE19, ids(mitKasse())]);
  await pruefe('Folie burger: Kubis Eingabe hat Vorrang (6.480, ohne Quelle)', () => { const x = f('burger', bw.folien(mitKasse())); return x.gross === '6.480' && !x.quelle; });
  await pruefe('Folie burger: ohne Eingabe aus SumUp (6.100, aus meiner Kasse)', () => { const x = f('burger', bw.folien(mitKasse((d) => { d.eingaben.burger = null; }))); return [x && x.gross === '6.100' && x.text === 'Burger habe ich für euch gegrillt.' && x.quelle === 'aus meiner Kasse', JSON.stringify(x)]; });
  await pruefe('Folie burger: Eingabe 0 zählt als leer, SumUp springt ein', () => f('burger', bw.folien(mitKasse((d) => { d.eingaben.burger = 0; }))).gross === '6.100');
  await pruefe('Folie pommes: Kubis Eingabe hat Vorrang, sonst Pommes plus Süßkartoffel aus SumUp (3.300)', () => {
    const a = f('pommes', bw.folien(mitKasse()));
    const b = f('pommes', bw.folien(mitKasse((d) => { d.eingaben.pommes = null; })));
    return [a.gross === '4.120' && !a.quelle && b && b.gross === '3.300' && b.quelle === 'aus meiner Kasse' && b.text === 'Portionen Pommes gingen über meinen Tresen.', JSON.stringify([a, b])];
  });
  await pruefe('Folie nummer1: Top 3 aus SumUp mit Bild aus der Speisekarte, Quelle Kasse', () => {
    const x = f('nummer1', bw.folien(mitKasse()));
    return [x.gross === 'Classic Burger' && x.text === 'Platz 2: Cheeseburger · Platz 3: Kubis Special' && x.top[0].bild === '/produktbilder/classic.webp' && x.quelle === 'aus meiner Kasse' && !('stueck' in x.top[0]), JSON.stringify(x)];
  });
  await pruefe('Folie nummer1: Gleichstand nach Reihenfolge der Speisekarte', () => {
    const x = f('nummer1', bw.folien(mitKasse(null, { [NAME.kubis]: 60, [NAME.crispy]: 60, [NAME.classic]: 60 })));
    return [x.top.map((b) => b.id).join() === 'classic,crispy,kubis', JSON.stringify(x.top)];
  });
  await pruefe('Folie beilage: Anteil aus SumUp (klassisch 88 %), Lieblingsdip aus SumUp, Quelle Kasse', () => {
    const x = f('beilage', bw.folien(mitKasse()));
    return [x.art === 'klassisch' && x.gross === '88 %' && x.extra === 'Lieblingsdip: Mango-Curry' && x.quelle === 'aus meiner Kasse', JSON.stringify(x)];
  });
  await pruefe('Folie beilage: ohne Dips in SumUp kommt der Lieblingsdip wie bisher aus dem Shop', () => {
    const n = Object.assign({}, JAHRESNAMEN); delete n['20 \u2013 Dip Mango Curry']; delete n['21 \u2013 Dip Mayo'];
    const d = mitKasse(null, n); d.shop.dipTop = { id: 'dip-sweetsour', name: 'Süß-Sauer' };
    return f('beilage', bw.folien(d)).extra === 'Lieblingsdip: Süß-Sauer';
  });
  await pruefe('Folie doppelt: (Double Patty + Kubis Special) durch Burger aus SumUp: jeder 3., Quelle Kasse', () => {
    const x = f('doppelt', bw.folien(mitKasse()));
    return [x.n === 3 && x.gross === 'Jeder 3.' && x.quelle === 'aus meiner Kasse' && nah(x.anteil, 1800 / 6100), JSON.stringify(x)];
  });
  await pruefe('Folie doppelt: SumUp unter 10 % -> keine Folie (gleiche Schwelle)', () => !ids(mitKasse(null, Object.assign({}, JAHRESNAMEN, { [NAME.double]: 0, [NAME.kubis]: 10 }))).split(',').includes('doppelt'));
  await pruefe('Schwelle MIN_SUMUP: 99 Burger aus SumUp -> alles wie bisher, 100 -> SumUp', () => {
    const d99 = mitKasse((d) => { d.eingaben.burger = null; d.eingaben.pommes = null; }, { [NAME.classic]: 99, [NAME.pommes]: 50 });
    const d100 = mitKasse((d) => { d.eingaben.burger = null; d.eingaben.pommes = null; }, { [NAME.classic]: 100, [NAME.pommes]: 50 });
    const n99 = f('nummer1', bw.folien(d99));
    return [!ids(d99).split(',').includes('burger') && !ids(d99).split(',').includes('pommes') && n99.quelle === 'aus euren Online-Bestellungen' && f('beilage', bw.folien(d99)).quelle === 'aus euren Online-Bestellungen'
      && f('burger', bw.folien(d100)).gross === '100' && f('nummer1', bw.folien(d100)).quelle === 'aus meiner Kasse', ids(d99) + ' / ' + ids(d100)];
  });
  await pruefe('Antwort: artikel.gilt genau dann, wenn die Folien die SumUp-Zahlen nehmen (fertig, ab 100 Burgern)', () => {
    const mit = (namen, fertig) => sj.fuerAntwort({ v: 1, jahr: 2026, anzahl: { POS: 150, CASH: 0, ECOM: 0, sonst: 0 }, fertig: true,
      produkte: Object.assign(sa.leerProdukte(), { fertig, zahlungen: 150, namen }) }, { sk: SK }).artikel;
    const folieKasse = (namen, fertig) => f('burger', bw.folien(mitKasse((d) => { d.eingaben.burger = null; }, namen, fertig)));
    const faelle = [[{ [NAME.classic]: 100 }, true], [{ [NAME.classic]: 99 }, true], [{ [NAME.classic]: 150 }, false]];
    const g = faelle.map(([n, fe]) => mit(n, fe).gilt);
    const fo = faelle.map(([n, fe]) => !!folieKasse(n, fe));
    return [g.join() === 'true,false,false' && fo.join() === g.join() && sj.fuerAntwort(null).artikel.gilt === false
      && typeof bw.kasseGilt === 'function' && bw.kasseGilt({ fertig: true, burger: 100 }) === true && bw.kasseGilt({ fertig: true, burger: 99 }) === false && bw.kasseGilt(null) === false,
      JSON.stringify([g, fo])];
  });
  // Dritte Nachbesserung: zu viele fehlende Zahlungen (Störung, viele 404) -> SumUp-Zahlen gelten nicht
  await pruefe('GRENZEN.fehlendMaxAnteil: 2 %', () => [sj.GRENZEN.fehlendMaxAnteil === 0.02, String(sj.GRENZEN.fehlendMaxAnteil)]);
  await pruefe('kasseGilt: fehlend höchstens 2 % der geprüften Zahlungen (20 von 1.000 ja, 21 nein, ohne Angabe ja)', () =>
    [bw.kasseGilt({ fertig: true, burger: 500, zahlungen: 1000, fehlend: 20 }) === true && bw.kasseGilt({ fertig: true, burger: 500, zahlungen: 1000, fehlend: 21 }) === false
      && bw.kasseGilt({ fertig: true, burger: 500 }) === true, '']);
  {
    const mitFehlend = (fehlend) => {
      const roh = { v: 1, jahr: 2026, anzahl: { POS: 1000, CASH: 0, ECOM: 0, sonst: 0 }, fertig: true,
        produkte: Object.assign(sa.leerProdukte(), { fertig: true, zahlungen: 1000, fehlend, namen: JAHRESNAMEN }) };
      const d = mitSu();
      d.eingaben.burger = null;
      d.eingaben.pommes = null;
      d.artikel = bw.kassenArtikel(sa.auswertung(roh, SK), SK);
      return { a: sj.fuerAntwort(roh, { sk: SK }).artikel, fo: bw.folien(d) };
    };
    const ok20 = mitFehlend(20), viel = mitFehlend(21);
    await pruefe('fehlend über 2 %: Antwort gilt false und trägt fehlend, die Folien nehmen die SumUp-Zahlen nicht', () =>
      [ok20.a.gilt === true && ok20.a.fehlend === 20 && f('burger', ok20.fo) && f('burger', ok20.fo).quelle === 'aus meiner Kasse'
        && viel.a.gilt === false && viel.a.fehlend === 21 && !f('burger', viel.fo) && !f('pommes', viel.fo) && f('nummer1', viel.fo).quelle === 'aus euren Online-Bestellungen',
        JSON.stringify([ok20.a.gilt, ok20.a.fehlend, viel.a.gilt, viel.a.fehlend, viel.fo.map((x) => x.id).join()])]);
    await pruefe('Antwort ohne Artikel: fehlend 0', () => sj.fuerAntwort(null).artikel.fehlend === 0);
  }
  await pruefe('SumUp-Artikel nicht fertig: alles wie bisher', () => {
    const a = bw.folien(mitKasse(null, JAHRESNAMEN, false));
    const b = bw.folien(mitSu());
    return JSON.stringify(a) === JSON.stringify(b);
  });
  await pruefe('Ohne SumUp-Artikel: Folien genau wie bisher', () => JSON.stringify(bw.folien(Object.assign(mitSu(), { artikel: null }))) === JSON.stringify(bw.folien(mitSu())));
  await pruefe('Folien mit SumUp-Artikeln: kein Gedankenstrich, keine Nummern-Präfixe', () => bw.folien(mitKasse((d) => { d.eingaben.burger = null; })).every((x) => ohneStrich(JSON.stringify(x)) && !/\b\d{2} [-\u2013\u2014]/.test(JSON.stringify(x))));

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

  /* ---- Teil E über die Function ---- */
  const korbD = () => [{ name: NAME.classic, quantity: 1 }, { name: NAME.pommes, quantity: 1 }, { name: '19 \u2013 Neuer Burger', quantity: 1 }];
  global.fetch = sumupAttrappe(D, { seite: 50, produkte: korbD });
  daten.delete('cockpit|' + KEY);
  daten.set('cockpit|wrapped:eingaben:2026', JSON.stringify({ tage: 142 }));
  ip++;
  r = await post(wrapped, { jahr: 2026, sumup: 'weiter' }, null, { 'x-gnc-sitzung': tokenAdmin });
  await pruefe('Function: Etappe mit Artikeln -> artikel fertig, Burger, Pommes, nicht Zugeordnetes, ohne Codes', () => {
    const a = r.d.sumup && r.d.sumup.artikel;
    return [r.s === 200 && a && a.zustand === 'fertig' && a.zahlungen === truckD.length && a.truck === truckD.length && a.burger === truckD.length && a.pommes === truckD.length
      && a.unbekannt.join() === 'Neuer Burger' && a.gilt === true && a.fehlend === 0 && !/TC\d|tx-id|amRand|namen|haengt/.test(r.roh) && !('pause' in r.d.sumup), r.roh.slice(0, 400)];
  });
  await pruefe('Function: Probe-Namen ohne Nummer und ohne Gedankenstrich (wie nicht Zugeordnetes), nirgends ein Gedankenstrich im SumUp-Teil', () => {
    const p = r.d.sumup && r.d.sumup.probe;
    return [p && p.geprueft > 0 && p.beispiele.slice().sort().join('|') === 'Classic Burger|Neuer Burger|Pommes' && !/[\u2013\u2014]/.test(JSON.stringify(r.d.sumup)), JSON.stringify(p)];
  });
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  await pruefe('Function GET: Burger und Pommes aus SumUp (Kasse), Nummer 1 aus SumUp', () => {
    const fb = f('burger', r.d.folien), fp = f('pommes', r.d.folien), n1 = f('nummer1', r.d.folien);
    return [truckD.length >= 100 && fb && fb.gross === bw.zahl(truckD.length) && fb.quelle === 'aus meiner Kasse' && fp && fp.gross === bw.zahl(truckD.length) && n1.gross === 'Classic Burger'
      && n1.quelle === 'aus meiner Kasse' && r.d.sumup.artikel.zustand === 'fertig' && !/TC\d|tx-id/.test(r.roh), JSON.stringify(r.d.folien.map((x) => x.id + ':' + x.gross))];
  });
  daten.set('cockpit|wrapped:eingaben:2026', JSON.stringify({ burger: 6480, tage: 142 }));
  ip++;
  r = await get(tokenAdmin, { jahr: '2026' });
  await pruefe('Function GET: Kubis Burger-Zahl hat Vorrang vor SumUp', () => f('burger', r.d.folien).gross === '6.480' && !f('burger', r.d.folien).quelle && f('pommes', r.d.folien).quelle === 'aus meiner Kasse');
  global.fetch = sumupAttrappe(D, { seite: 50, produkte: korbD, einzel: async () => antwortVon(429, {}) });
  const rohP = JSON.parse(daten.get('cockpit|' + KEY));
  rohP.produkte = null;
  daten.set('cockpit|' + KEY, JSON.stringify(rohP));
  ip++;
  r = await post(wrapped, { jahr: 2026, sumup: 'weiter' }, null, { 'x-gnc-sitzung': tokenAdmin });
  await pruefe('Function: 429 von SumUp -> pause: true in der Antwort, nicht gespeichert', () =>
    [r.s === 200 && r.d.sumup.pause === true && r.d.sumup.artikel.zustand === 'laeuft' && !/pause/.test(daten.get('cockpit|' + KEY)), r.roh.slice(0, 300)]);
  await pruefe('Bremse: 120 Anfragen je 10 Minuten, die 121. bekommt 429', async () => {
    let erste = 0;
    for (let i = 1; i <= 121; i++) { const x = await get(tokenStaff, {}, '10.77.0.1'); if (x.s === 429 && !erste) erste = i; }
    return [erste === 121, 'erste 429 bei Anfrage ' + erste];
  });
  global.fetch = fetchVorher;

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('❌ Abbruch: ' + (e && e.stack)); process.exit(1); });
