#!/usr/bin/env node
/**
 * werkzeug/sicherungstest.js
 * ----------------------------------------------------------------------------
 * Fährt die wöchentliche Datensicherung gegen einen nachgebauten Speicher:
 * sammeln, packen, wieder entpacken und Feld für Feld vergleichen.
 *
 * Geprüft wird, was im Ernstfall zählt:
 *   - Kommt jeder Datensatz unverändert wieder heraus? (auch Umlaute)
 *   - Bleiben aktive Anmeldungen draußen?
 *   - Übersteht die Sicherung einen Speicher, der gerade nicht lesbar ist?
 *   - Werden alte Stände aufgeräumt, aber die jüngsten behalten?
 *   - Werden die Einträge in sanften Wellen gelesen, ohne die Reihenfolge
 *     im Archiv zu ändern?
 *   - Sichert ein zweiter Lauf am selben Tag (Netlifys Wiederholung) nichts
 *     doppelt und meldet nichts?
 *   - Darf nach einem gescheiterten Lauf ein weiterer Lauf noch sichern?
 *   - Zählt die Aufbewahrung nach Tagen (8 Tage, je Tag der neueste Stand)
 *     und räumt doppelte Stände desselben Tages weg?
 *
 *   node werkzeug/sicherungstest.js
 * ----------------------------------------------------------------------------
 */

const path = require('path');
const zlib = require('zlib');
const Module = require('module');
const originalLoad = Module._load;

const SPEICHER = {};
const kaputt = new Set();
const schreibfehler = new Set();      // set() wirft für diese Speicher
let schreibfehlerText = '';   // eigener Fehlertext, leer = Vorgabe
const versionen = {};                 // ETag je Speicher und Schlüssel
let laufend = 0;
let spitze = 0;                       // höchste Zahl gleichzeitiger Lesezugriffe
const etagVon = (name, k) => '"' + ((versionen[name] || {})[k] || 0) + '"';
const schreibe = (name, k, v) => {
  (SPEICHER[name] ||= {})[k] = v;
  const ver = (versionen[name] ||= {});
  ver[k] = (ver[k] || 0) + 1;
  return { modified: true, etag: etagVon(name, k) };
};
const bedingt = (name, k, o) => {
  const da = (SPEICHER[name] || {})[k] !== undefined;
  if (o && o.onlyIfNew && da) return false;
  if (o && o.onlyIfMatch && (!da || etagVon(name, k) !== o.onlyIfMatch)) return false;
  return true;
};
const ablage = (name) => ({
  get: async (k, o) => {
    if (kaputt.has(name)) throw new Error('Speicher "' + name + '" nicht erreichbar');
    laufend++; spitze = Math.max(spitze, laufend);
    await new Promise((r) => setImmediate(r));
    laufend--;
    const v = (SPEICHER[name] || {})[k];
    if (v === undefined) return null;
    if (o && o.type === 'arrayBuffer') return Buffer.isBuffer(v) ? v : Buffer.from(String(v));
    if (o && o.type === 'text') return typeof v === 'string' ? v : JSON.stringify(v);
    return Buffer.isBuffer(v) ? null : JSON.parse(JSON.stringify(v));
  },
  getWithMetadata: async (k) => {
    const v = (SPEICHER[name] || {})[k];
    if (v === undefined) return null;
    return { data: JSON.parse(JSON.stringify(v)), etag: etagVon(name, k), metadata: {} };
  },
  set: async (k, v, o) => {
    if (schreibfehler.has(name)) throw new Error(schreibfehlerText || 'Speicher "' + name + '" nimmt nichts an');
    if (!bedingt(name, k, o)) return { modified: false };
    return schreibe(name, k, v);
  },
  setJSON: async (k, v, o) => {
    if (!bedingt(name, k, o)) return { modified: false };
    return schreibe(name, k, JSON.parse(JSON.stringify(v)));
  },
  delete: async (k) => { delete (SPEICHER[name] || {})[k]; },
  list: async ({ prefix } = {}) => {
    if (kaputt.has(name)) throw new Error('Speicher "' + name + '" nicht erreichbar');
    return { blobs: Object.keys(SPEICHER[name] || {})
      .filter((k) => !prefix || k.startsWith(prefix)).map((key) => ({ key })) };
  },
});
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') {
    return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  }
  return originalLoad.call(this, anfrage, ...rest);
};
// Telegram nur mitschreiben, nie wirklich senden
process.env.TELEGRAM_BOT_TOKEN = 'test-token';
process.env.TELEGRAM_CHAT_ID = '1';
const meldungen = [];
global.fetch = async (url, o) => {
  if (String(url).includes('api.telegram.org')) {
    const b = JSON.parse((o && o.body) || '{}');
    // Wie das echte Telegram: rohes < außerhalb der erlaubten Tags gibt 400, die Nachricht kommt nicht an
    if (b.parse_mode === 'HTML' && /<(?!\/?(b|i|a|u|s|code|pre)\b[^<>]*>)/i.test(b.text || '')) return { ok: false, status: 400, json: async () => ({}) };
    meldungen.push(b.text || '');
  }
  return { ok: true, status: 200, json: async () => ({}) };
};

const basis = path.join(__dirname, '..', 'netlify', 'functions');
const { sammle, baueArchiv } = require(path.join(basis, 'lib', 'sicherung.js'));
const wochenlauf = require(path.join(basis, 'backup-weekly.js')).handler;
const { AUFBEWAHREN, UEBERNAHME_MS } = require(path.join(basis, 'backup-weekly.js'))._intern;

const gruen = (t) => '\x1b[32m' + t + '\x1b[0m';
const rot = (t) => '\x1b[31m' + t + '\x1b[0m';
let fehler = 0;
let anzahlPruefungen = 0;
const pruefe = (name, ok, detail) => {
  anzahlPruefungen++;
  if (!ok) fehler++;
  console.log('  ' + (ok ? gruen('✅') : rot('❌')) + ' ' + name.padEnd(50) + (detail || ''));
};

/* Minimaler ZIP-Leser: nur so viel, wie der Test braucht. */
function lies(zip) {
  const raus = {};
  let i = 0;
  while (i < zip.length - 4 && zip.readUInt32LE(i) === 0x04034b50) {
    const methode = zip.readUInt16LE(i + 8);
    const komp = zip.readUInt32LE(i + 18);
    const roh = zip.readUInt32LE(i + 22);
    const nLen = zip.readUInt16LE(i + 26);
    const eLen = zip.readUInt16LE(i + 28);
    const name = zip.slice(i + 30, i + 30 + nLen).toString('utf8');
    const start = i + 30 + nLen + eLen;
    const daten = zip.slice(start, start + komp);
    raus[name] = methode === 8 ? zlib.inflateRawSync(daten) : daten;
    if (raus[name].length !== roh) throw new Error('Größe stimmt nicht: ' + name);
    i = start + komp;
  }
  return raus;
}

function befuelle() {
  for (const k of Object.keys(SPEICHER)) delete SPEICHER[k];
  for (const k of Object.keys(versionen)) delete versionen[k];
  SPEICHER['invoices'] = { 'inv:GNC-2026-0001': { invoiceNo: 'GNC-2026-0001', company: 'Müller & Söhne GmbH', total: 42.8 } };
  SPEICHER['customers'] = { 'c:abc': { email: 'jörg@example.org', name: 'Jörg Öztaş', spent: 120.5, addresses: [{ street: 'Detmolder Str. 1' }] } };
  SPEICHER['vouchers'] = { 'c:GRÜN10': { code: 'GRÜN10', value: 10, uses: 3 }, 'c:GNCK7M2PQR': { code: 'GNCK7M2PQR', value: 20, uses: 0 } };
  SPEICHER['team'] = { 'u:kubi': { name: 'Kubi', role: 'admin', pwHash: 'abc123' } };
  SPEICHER['orders'] = {};
  for (let i = 0; i < 300; i++) SPEICHER['orders']['o:GNC-' + i] = { status: 'completed', order: { name: 'Kunde ' + i, total: 12.9 } };
  // Diese beiden dürfen NICHT im Archiv landen
  SPEICHER['sitzungen'] = { 'tok:geheim123': { wer: 'Kubi', exp: 1 } };
  SPEICHER['authguard'] = { 'ip:abc': { fehl: 3 } };
}

(async () => {
  console.log('\nDatensicherung\n' + '─'.repeat(74) + '\n');

  console.log('1) Sammeln und Packen');
  befuelle();
  spitze = 0;
  const daten = await sammle();
  const zip = baueArchiv(daten);
  const dateien = lies(zip);
  pruefe('Archiv lässt sich wieder lesen', Object.keys(dateien).length > 0,
    Object.keys(dateien).length + ' Dateien, ' + zip.length.toLocaleString('de-DE') + ' Bytes');
  pruefe('LIESMICH und Bericht liegen bei',
    !!dateien['LIESMICH.txt'] && !!dateien['bericht.json']);

  console.log('\n2) Inhalte kommen unverändert wieder heraus');
  const rechnungen = JSON.parse(dateien['daten/invoices.json']);
  pruefe('Rechnung samt Umlaut', rechnungen['inv:GNC-2026-0001'].company === 'Müller & Söhne GmbH',
    rechnungen['inv:GNC-2026-0001'].company);
  const kunden = JSON.parse(dateien['daten/customers.json']);
  pruefe('Kundenname mit Umlaut und ş', kunden['c:abc'].name === 'Jörg Öztaş', kunden['c:abc'].name);
  const gutscheine = JSON.parse(dateien['daten/vouchers.json']);
  pruefe('Gutschein-Schlüssel mit Umlaut', !!gutscheine['c:GRÜN10'], 'uses=' + (gutscheine['c:GRÜN10'] || {}).uses);
  const bestellungen = JSON.parse(dateien['daten/orders.json']);
  pruefe('alle 300 Bestellungen enthalten', Object.keys(bestellungen).length === 300,
    Object.keys(bestellungen).length + ' Stück');
  pruefe('Schlüssel in derselben Reihenfolge wie im Speicher',
    JSON.stringify(Object.keys(bestellungen)) === JSON.stringify(Object.keys(SPEICHER['orders'])));
  pruefe('gelesen in sanften Wellen (2 bis 8 gleichzeitig)', spitze > 1 && spitze <= 8,
    'höchstens ' + spitze + ' gleichzeitig');

  console.log('\n3) Was draußen bleiben muss');
  pruefe('aktive Anmeldungen NICHT im Archiv', !dateien['daten/sitzungen.json']);
  pruefe('Sperrzähler NICHT im Archiv', !dateien['daten/authguard.json']);
  pruefe('kein Sitzungs-Token irgendwo im ZIP', !zip.toString('latin1').includes('geheim123'));

  console.log('\n4) Kompression');
  const rohSumme = Object.values(dateien).reduce((n, b) => n + b.length, 0);
  pruefe('Archiv kleiner als der Rohbestand', zip.length < rohSumme,
    (rohSumme / 1024).toFixed(0) + ' KB → ' + (zip.length / 1024).toFixed(0) + ' KB'
    + ' (Faktor ' + (rohSumme / zip.length).toFixed(1) + ')');

  console.log('\n5) Ein Speicher fällt aus');
  befuelle();
  kaputt.add('customers');
  const teil = await sammle();
  const teilZip = baueArchiv(teil);
  const teilDateien = lies(teilZip);
  kaputt.clear();
  pruefe('Sicherung läuft trotzdem durch', !!teilDateien['daten/invoices.json']);
  const bericht = JSON.parse(teilDateien['bericht.json']).bericht;
  const kaputtEintrag = bericht.find((b) => b.speicher === 'customers');
  pruefe('Ausfall steht im Bericht', kaputtEintrag && kaputtEintrag.ok === false,
    kaputtEintrag ? String(kaputtEintrag.fehler).slice(0, 40) : '—');

  console.log('\n6) Wöchentlicher Lauf und Aufräumen');
  befuelle();
  // Zehn alte Stände vorlegen; behalten werden sollen die 8 jüngsten + der neue
  SPEICHER['backups'] = {};
  for (let i = 1; i <= 10; i++) {
    const t = '2026-0' + (i < 10 ? '1' : '2') + '-' + String(i).padStart(2, '0') + 'T03:15:00.000Z';
    SPEICHER['backups']['kopf:' + t] = { stand: t, bytes: 10 };
    SPEICHER['backups']['bak:' + t] = Buffer.from('alt');
  }
  const antwort = await wochenlauf();
  const ergebnis = JSON.parse(antwort.body);
  pruefe('Lauf meldet Erfolg', ergebnis.ok === true, ergebnis.eintraege + ' Einträge');
  const koepfe = Object.keys(SPEICHER['backups']).filter((k) => k.startsWith('kopf:'));
  pruefe('nur die letzten 8 Stände bleiben', koepfe.length === 8, koepfe.length + ' Stände');
  const archive = Object.keys(SPEICHER['backups']).filter((k) => k.startsWith('bak:'));
  pruefe('zu jedem Stand gibt es ein Archiv', archive.length === koepfe.length,
    archive.length + ' Archive / ' + koepfe.length + ' Köpfe');
  pruefe('der neue Stand ist dabei', koepfe.some((k) => k.slice(5) === ergebnis.stand));

  const backups = () => SPEICHER['backups'] || {};
  const schluessel = (praefix) => Object.keys(backups()).filter((k) => k.startsWith(praefix)).sort();
  const heute = new Date().toISOString().slice(0, 10);
  const tagVor = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

  console.log('\n7) Zweiter Lauf am selben Tag (Netlifys Wiederholung)');
  const vorher = schluessel('bak:').length;
  meldungen.length = 0;
  const zweiter = await wochenlauf();
  const zweitesErgebnis = JSON.parse(zweiter.body);
  pruefe('endet mit Erfolg', zweiter.statusCode === 200 && zweitesErgebnis.ok === true,
    'Status ' + zweiter.statusCode + ', ' + (zweitesErgebnis.grund || '—'));
  pruefe('meldet „übersprungen“', zweitesErgebnis.uebersprungen === true);
  pruefe('legt kein weiteres Archiv an', schluessel('bak:').length === vorher,
    schluessel('bak:').length + ' Archive (vorher ' + vorher + ')');
  pruefe('schickt keine Telegram-Meldung', meldungen.length === 0, meldungen.length + ' Meldungen');
  pruefe('Marke des Tages steht auf „fertig“', (backups()['lauf:' + heute] || {}).status === 'fertig');

  console.log('\n8) Erster Lauf scheitert, ein weiterer darf sichern');
  befuelle();
  SPEICHER['backups'] = {};
  meldungen.length = 0;
  schreibfehler.add('backups');
  const kaputterLauf = await wochenlauf();
  schreibfehler.clear();
  const kaputtErgebnis = JSON.parse(kaputterLauf.body);
  pruefe('gescheiterter Lauf antwortet mit 500', kaputterLauf.statusCode === 500 && kaputtErgebnis.ok === false,
    String(kaputtErgebnis.error).slice(0, 40));
  pruefe('Fehler wird per Telegram gemeldet', meldungen.some((m) => m.includes('FEHLGESCHLAGEN')));
  pruefe('Marke des Tages ist wieder frei', !backups()['lauf:' + heute]);
  pruefe('kein halbes Archiv liegt herum', schluessel('bak:').length === 0 && schluessel('kopf:').length === 0);
  meldungen.length = 0;
  const neuerLauf = await wochenlauf();
  const neuErgebnis = JSON.parse(neuerLauf.body);
  pruefe('nächster Lauf am selben Tag sichert', neuerLauf.statusCode === 200 && neuErgebnis.ok === true
    && !neuErgebnis.uebersprungen && !!backups()['bak:' + neuErgebnis.stand], String(neuErgebnis.stand));
  pruefe('und meldet die Sicherung', meldungen.length === 1 && meldungen[0].includes('Datensicherung erstellt'));

  console.log('\n9) Marke eines abgebrochenen Laufs');
  SPEICHER['backups'] = { ['lauf:' + heute]: { status: 'laeuft', seit: new Date(Date.now() - 60000).toISOString() } };
  const frisch = JSON.parse((await wochenlauf()).body);
  pruefe('läuft ein anderer Lauf noch, wird gewartet', frisch.uebersprungen === true && frisch.grund === 'laeuft'
    && schluessel('bak:').length === 0, frisch.grund);
  SPEICHER['backups']['lauf:' + heute].seit = new Date(Date.now() - UEBERNAHME_MS - 60000).toISOString();
  const uebernahme = JSON.parse((await wochenlauf()).body);
  pruefe('nach ' + (UEBERNAHME_MS / 60000) + ' Minuten wird die Marke übernommen',
    uebernahme.ok === true && !uebernahme.uebersprungen && schluessel('bak:').length === 1);
  pruefe('danach steht sie auf „fertig“', (backups()['lauf:' + heute] || {}).status === 'fertig');

  console.log('\n10) Aufräumen nach Tagen');
  befuelle();
  SPEICHER['backups'] = {};
  meldungen.length = 0;
  // Wie im Live-Speicher: an den letzten Montagen zwei bis drei Stände im
  // Abstand von 15 Sekunden, davor je einer. Zehn Wochen, dazu kommt heute.
  const zeiten = { 1: ['03:15:33.502', '03:15:49.192', '03:16:05.276'],
    2: ['03:15:30.719', '03:15:46.062', '03:16:01.982'], 3: ['03:15:43.111', '03:15:58.796'] };
  const vorgelegt = [];
  for (let w = 1; w <= 10; w++) {
    for (const z of zeiten[w] || ['03:15:40.000']) {
      const st = tagVor(7 * w) + 'T' + z + 'Z';
      vorgelegt.push(st);
      SPEICHER['backups']['kopf:' + st] = { stand: st, bytes: 10 };
      SPEICHER['backups']['bak:' + st] = Buffer.from('alt');
    }
  }
  const waise = tagVor(100) + 'T03:15:00.000Z';
  SPEICHER['backups']['bak:' + waise] = Buffer.from('ohne Kopf');
  SPEICHER['backups']['lauf:' + tagVor(7)] = { status: 'fertig' };
  SPEICHER['backups']['lauf:' + tagVor(14)] = { status: 'laeuft', seit: tagVor(14) + 'T03:15:30.719Z' };
  SPEICHER['backups']['lauf:' + tagVor(3)] = { status: 'laeuft', seit: tagVor(3) + 'T03:15:00.000Z' };
  const aufraeumLauf = JSON.parse((await wochenlauf()).body);
  const staende = schluessel('kopf:').map((k) => k.slice(5));
  const tage = new Set(staende.map((st) => st.slice(0, 10)));
  pruefe('Lauf meldet Erfolg', aufraeumLauf.ok === true && !aufraeumLauf.uebersprungen,
    aufraeumLauf.entfernt + ' entfernt');
  pruefe(AUFBEWAHREN + ' verschiedene Tage bleiben, je einer', staende.length === AUFBEWAHREN && tage.size === AUFBEWAHREN,
    staende.length + ' Stände an ' + tage.size + ' Tagen');
  pruefe('heute und die 7 jüngsten Wochen sind dabei',
    tage.has(heute) && [1, 2, 3, 4, 5, 6, 7].every((w) => tage.has(tagVor(7 * w))));
  const neuesteJeTag = (tag) => vorgelegt.filter((st) => st.startsWith(tag)).sort().pop();
  pruefe('je Tag bleibt der neueste Stand', [1, 2, 3].every((w) => staende.includes(neuesteJeTag(tagVor(7 * w)))),
    neuesteJeTag(tagVor(7)).slice(11));
  pruefe('doppelte Stände desselben Tages sind weg',
    vorgelegt.filter((st) => !staende.includes(st) && st.slice(0, 10) >= tagVor(49)).length === 5);
  pruefe('Wochen 8 bis 10 sind weg', ![8, 9, 10].some((w) => tage.has(tagVor(7 * w))));
  pruefe('zu jedem Kopf ein Archiv, keine Waisen', JSON.stringify(schluessel('bak:').map((k) => k.slice(4)))
    === JSON.stringify(staende), schluessel('bak:').length + ' Archive');
  pruefe('Zählung stimmt (8 Stände + 1 Waise)', aufraeumLauf.entfernt === 9, String(aufraeumLauf.entfernt));
  pruefe('alte Marken weg, nur die von heute bleibt',
    JSON.stringify(schluessel('lauf:')) === JSON.stringify(['lauf:' + heute]));
  pruefe('abgebrochener Lauf ohne Stand wird gemeldet', meldungen.length === 1
    && meldungen[0].includes('nicht beendet') && meldungen[0].includes(tagVor(3))
    && !meldungen[0].includes(tagVor(14)), (meldungen[0] || '').split('\n').pop());
  const nochmal = JSON.parse((await wochenlauf()).body);
  pruefe('ein weiterer Lauf ändert nichts mehr', nochmal.uebersprungen === true
    && schluessel('kopf:').length === AUFBEWAHREN);

  console.log('\nAlarm bei Fehlertext mit spitzen Klammern');
  // Etwa wenn der Speicher eine HTML-Fehlerseite statt JSON liefert
  befuelle();
  meldungen.length = 0;
  schreibfehlerText = 'Unexpected token \'<\', "<!DOCTYPE html> & mehr" is not valid JSON';
  schreibfehler.add('backups');
  const klammerLauf = await wochenlauf();
  schreibfehler.delete('backups'); schreibfehlerText = '';
  pruefe('Alarm kommt trotzdem an', klammerLauf.statusCode === 500 && meldungen.length === 1
    && meldungen[0].includes('FEHLGESCHLAGEN') && meldungen[0].includes('DOCTYPE html'), JSON.stringify(meldungen));

  console.log('\n' + '─'.repeat(74));
  console.log((anzahlPruefungen - fehler) + ' von ' + anzahlPruefungen + ' grün');
  console.log(fehler === 0
    ? gruen('ERGEBNIS: ✅ Sicherung vollständig, wiederherstellbar, ohne Zugangsmittel.')
    : rot('ERGEBNIS: ❌ ' + fehler + ' Prüfung(en) fehlgeschlagen.'));
  process.exit(fehler === 0 ? 0 : 1);
})().catch((e) => { console.error(rot('Abbruch: ' + e.stack)); process.exit(1); });
