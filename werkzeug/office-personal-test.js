#!/usr/bin/env node
/**
 * werkzeug/office-personal-test.js
 * Teil Personal: Liste mit Version (lib/personal-liste.js) und das Office ändert das Personal des Dienstplans
 * (office-personal.js): Signatur mit Präfix office-an-shop:, Prüfvektor, lesen, speichern, entfernen, 409 geaendert,
 * Prüfungen, Bremse. Blob-Speicher im Arbeitsspeicher mit ETag und Metadaten wie @netlify/blobs (onlyIfMatch, onlyIfNew,
 * getWithMetadata). Liste und Version stehen in einem Blob: ein Schreibvorgang je Speichern, Probe verlust.js nachgestellt,
 * bedingtes Schreiben ohne ETag in der Antwort gilt als gescheitert. Fehlt beim Lesen der ETag, steht bei Netlify eine Zeile im Log.
 *   node werkzeug/office-personal-test.js
 */
const Module = require('module');
const path = require('path');
const crypto = require('crypto');
const { isDeepStrictEqual: gleich } = require('util');

const F = path.join(__dirname, '..', 'netlify', 'functions');
const daten = new Map();
const marke = new Map();   // Schlüssel -> ETag
const meta = new Map();    // Schlüssel -> Metadaten ({} ohne, wie @netlify/blobs)
let etagZaehler = 0;
const tick = () => new Promise((r) => setImmediate(r));
// Store dienstplan: jeder Aufruf ins Protokoll; Haken laufen einmal direkt vor bzw. nach dem nächsten Schreiben (anderer Lauf dazwischen)
const protokoll = [];
let vorDemSchreiben = null, nachDemSchreiben = null;
// Wie @netlify/blobs (dist/main.cjs, setJSON): Bedingtes Schreiben meldet jede Antwort außer 412 als geschrieben, ein Serverfehler
// kommt so als { etag: '', modified: true } an. ohneEtag stellt das nach, geschrieben wird dabei nichts.
let ohneEtag = false;
const einmal = async (haken) => { if (haken) await haken(); };
const store = (name) => ({
  async get(k, o) {
    await tick();
    if (name === 'dienstplan') protokoll.push({ m: 'get', k });
    const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v);
  },
  async getWithMetadata(k, o) {
    await tick();
    if (name === 'dienstplan') protokoll.push({ m: 'getWithMetadata', k });
    const v = daten.get(name + '|' + k);
    return v === undefined ? null : { data: o && o.type === 'json' ? JSON.parse(v) : v, etag: marke.get(name + '|' + k), metadata: meta.get(name + '|' + k) || {} };
  },
  async setJSON(k, v, o) {
    const dp = name === 'dienstplan';
    if (dp) { const h = vorDemSchreiben; vorDemSchreiben = null; await einmal(h); }
    await tick();
    if (dp) protokoll.push({ m: 'setJSON', k, o: o === undefined ? o : JSON.parse(JSON.stringify(o)) });
    const key = name + '|' + k;
    if (dp && ohneEtag && o && (o.onlyIfNew || o.onlyIfMatch)) return { etag: '', modified: true };
    if (o && ((o.onlyIfNew && daten.has(key)) || (o.onlyIfMatch && marke.get(key) !== o.onlyIfMatch))) return { modified: false };
    daten.set(key, JSON.stringify(v));
    meta.set(key, (o && o.metadata) || {});
    marke.set(key, '"e' + (++etagZaehler) + '"');
    if (dp) { const h = nachDemSchreiben; nachDemSchreiben = null; await einmal(h); }
    return { modified: true, etag: marke.get(key) };
  },
  async delete(k) { daten.delete(name + '|' + k); marke.delete(name + '|' + k); meta.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
const G = 'office-zeit-testgeheimnis-0123456789-abcdef';
// Nie das echte Office: abgleichSenden geht im Test an office.test, fetch ist dort ersetzt
Object.assign(process.env, { OFFICE_ZEIT_SECRET: G, OFFICE_URL: 'https://office.test' });
delete process.env.NETLIFY_BLOBS_SITE_ID;
console.error = () => {};
console.warn = () => {};

const PL = require(F + '/lib/personal-liste.js');
const OP = require(F + '/office-personal.js');
const { signieren } = require(F + '/lib/office-meldung.js');

let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info))); };
const setze = (s, k, v, m) => { daten.set(s + '|' + k, JSON.stringify(v)); marke.set(s + '|' + k, '"e' + (++etagZaehler) + '"'); meta.set(s + '|' + k, m || {}); };
const lies = (s, k) => { const v = daten.get(s + '|' + k); return v === undefined ? null : JSON.parse(v); };
const metaVon = (s, k) => meta.get(s + '|' + k);
const geschrieben = () => protokoll.filter((x) => x.m === 'setJSON');

// Signatur Office → Shop nach der Regel aus den Schnittstellen, unabhängig vom Shop-Code berechnet
const jetztSek = () => Math.floor(Date.now() / 1000);
const anShop = (koerper, { zeit = jetztSek(), g = G, praefix = 'office-an-shop:' } = {}) => ({
  'x-gnc-zeit': String(zeit), 'x-gnc-signatur': crypto.createHmac('sha256', g).update(praefix + zeit + '.' + koerper).digest('base64url'),
});
let ip = 1;
async function roh(koerper, kopf, o = {}) {
  const r = await OP.handler({ httpMethod: o.methode || 'POST', headers: { 'x-nf-client-connection-ip': o.ip || '10.7.0.' + (ip++ % 250), ...kopf }, body: koerper, isBase64Encoded: !!o.base64 });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d };
}
const call = (daten, o = {}) => { const k = JSON.stringify(daten); return roh(k, anShop(k, o), o); };

(async () => {
  /* ---- Prüfvektor (für den Abgleich mit dem Office-Teil) ---- */
  const V = {
    geheimnis: 'gnc-pruefvektor-office-an-shop-0123456789abcdef',
    zeit: '1799053200',   // 2027-01-04T09:00:00Z
    koerper: '{"v":1,"aktion":"speichern","version":3,"person":{"name":"Anna","farbe":"#4FA3D1","login":null}}',
    signatur: '1HDv_mvMMNeQ2WIittzBRJ2cSzFUeeDPP-0_lqvkyxc',
  };
  ok('Prüfvektor: HMAC-SHA256 über office-an-shop:<zeit>.<körper>, base64url, 43 Zeichen',
    crypto.createHmac('sha256', V.geheimnis).update('office-an-shop:' + V.zeit + '.' + V.koerper).digest('base64url') === V.signatur && V.signatur.length === 43);
  ok('Prüfvektor: der Shop nimmt ihn an', OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper, V.signatur, 1799053200) === 'ok');
  ok('Prüfvektor: dieselbe Zeichenkette ohne Präfix (Richtung Shop → Office) gilt nicht',
    OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper, signieren(V.koerper, V.geheimnis, 1799053200).signatur, 1799053200) === 'signatur');
  ok('Zeitfenster: genau 300 Sekunden davor und danach gelten, 301 nicht',
    OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper, V.signatur, 1799053500) === 'ok' && OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper, V.signatur, 1799052900) === 'ok'
    && OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper, V.signatur, 1799053501) === 'zeit' && OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper, V.signatur, 1799052899) === 'zeit');
  ok('Prüfvektor: ein Zeichen im Körper anders, schon falsch', OP.signaturPruefen(V.geheimnis, V.zeit, V.koerper.replace('Anna', 'Anne'), V.signatur, 1799053200) === 'signatur');

  /* ---- Liste mit Version (lib/personal-liste.js): Liste und Version in einem Blob ---- */
  const s = store('dienstplan');
  let l = await PL.listeLesen(s);
  ok('Leerer Speicher: Liste leer, Version 0', JSON.stringify(l) === '{"personal":[],"version":0}', l);
  protokoll.length = 0;
  let w = await PL.listeSchreiben(s, [{ id: 'p-ali', name: 'Ali', farbe: '#E85A24' }], 0);
  ok('Erstes Speichern: ein Schreibvorgang (onlyIfNew), Version 1 in den Metadaten der Liste, kein Blob personal-version',
    w.ok && w.version === 1 && gleich(geschrieben(), [{ m: 'setJSON', k: 'personal', o: { metadata: { version: 1 }, onlyIfNew: true } }])
    && lies('dienstplan', 'personal')[0].id === 'p-ali' && gleich(metaVon('dienstplan', 'personal'), { version: 1 }) && !daten.has('dienstplan|personal-version'), { w, protokoll });
  protokoll.length = 0;
  w = await PL.listeSchreiben(s, [], 0);
  ok('Veraltete Version: geaendert mit aktueller Liste und Version, nichts geschrieben',
    !w.ok && w.fehler === 'geaendert' && w.version === 1 && w.personal.length === 1 && lies('dienstplan', 'personal').length === 1 && !geschrieben().length, w);
  const e1 = marke.get('dienstplan|personal');
  protokoll.length = 0;
  const [a, b] = await Promise.all([PL.listeSchreiben(s, [{ id: 'p-a', name: 'A', farbe: '#000000' }], 1), PL.listeSchreiben(s, [{ id: 'p-b', name: 'B', farbe: '#000000' }], 1)]);
  const sieger = [a, b].find((x) => x.ok) || {}, verlierer = [a, b].find((x) => !x.ok) || {};
  ok('Zwei Speichervorgänge auf demselben Stand: genau einer kommt durch, der andere bekommt geaendert mit Liste und Version des ersten',
    [a, b].filter((x) => x.ok).length === 1 && sieger.version === 2 && verlierer.fehler === 'geaendert' && verlierer.version === 2
    && gleich(verlierer.personal, lies('dienstplan', 'personal')) && gleich(metaVon('dienstplan', 'personal'), { version: 2 }), { a, b });
  ok('… jeder mit genau einem Schreibvorgang, bedingt auf den ETag seiner Lesung', gleich(geschrieben().map((x) => x.o),
    [{ metadata: { version: 2 }, onlyIfMatch: e1 }, { metadata: { version: 2 }, onlyIfMatch: e1 }]), protokoll);
  protokoll.length = 0;
  l = await PL.listeLesen(s);
  ok('listeLesen: Liste und Version aus einem einzigen Lesevorgang des Blobs personal', gleich(l, { personal: lies('dienstplan', 'personal'), version: 2 })
    && gleich(protokoll, [{ m: 'getWithMetadata', k: 'personal' }]), { l, protokoll });

  // Probe verlust.js nachgestellt: Lauf A liest, während Lauf B speichert (früher zwischen Version und Liste von B)
  const basis = lies('dienstplan', 'personal');
  const vonB = [...basis, { id: 'p-b2', name: 'Bea (von B)', farbe: '#111111' }];
  let aVorher = null, aNachher = null;
  vorDemSchreiben = async () => { aVorher = await PL.listeLesen(s); };
  nachDemSchreiben = async () => { aNachher = await PL.listeLesen(s); };
  w = await PL.listeSchreiben(s, vonB, 2);
  vorDemSchreiben = nachDemSchreiben = null;
  ok('Probe verlust.js: wer während eines Speicherns liest, bekommt ein zusammengehöriges Paar (davor alt, danach neu)', w.ok && w.version === 3
    && gleich(aVorher, { personal: basis, version: 2 }) && gleich(aNachher, { personal: vonB, version: 3 }), { w, aVorher, aNachher });
  w = await PL.listeSchreiben(s, [...((aNachher && aNachher.personal) || []), { id: 'p-c', name: 'Can (von A)', farbe: '#222222' }], aNachher && aNachher.version);
  ok('… A speichert auf dem Stand danach: die Änderung von B bleibt erhalten', w.ok && w.version === 4
    && gleich(lies('dienstplan', 'personal').map((x) => x.id), [...vonB.map((x) => x.id), 'p-c']), { w, liste: lies('dienstplan', 'personal') });
  w = await PL.listeSchreiben(s, [...((aVorher && aVorher.personal) || []), { id: 'p-d', name: 'Dan (von A)', farbe: '#333333' }], aVorher && aVorher.version);
  ok('… A speichert auf dem Stand davor: geaendert mit dem aktuellen Stand, nichts überschrieben', !w.ok && w.fehler === 'geaendert' && w.version === 4
    && gleich(w.personal, lies('dienstplan', 'personal')) && gleich(lies('dienstplan', 'personal').map((x) => x.id), [...vonB.map((x) => x.id), 'p-c']), w);

  // Lokaler Speicher (netlify dev) liefert beim Lesen keinen ETag
  const lokal = { ...s, async getWithMetadata(k, o) { const x = await s.getWithMetadata(k, o); return x && { data: x.data, metadata: x.metadata }; } };
  protokoll.length = 0;
  w = await PL.listeSchreiben(lokal, lies('dienstplan', 'personal'), 4);
  ok('Ohne ETag (lokaler Speicher): ein Schreibvorgang ohne Bedingung, Version 5 in den Metadaten', w.ok && w.version === 5
    && gleich(geschrieben().map((x) => x.o), [{ metadata: { version: 5 } }]) && gleich(metaVon('dienstplan', 'personal'), { version: 5 }), { w, protokoll });

  // Befund I-1: Gibt es den Blob, aber beim Lesen keinen ETag, schreibt listeSchreiben ohne Bedingung. Läuft die Function bei Netlify
  // (Merkmal LAMBDA_TASK_ROOT der Lambda-Laufzeit, aber nicht unter netlify dev mit NETLIFY_DEV), steht das als eine Zeile im Log;
  // lokal, in den Tests und im E2E nicht.
  const errVorher = console.error, lambdaVorher = process.env.LAMBDA_TASK_ROOT, devVorher = process.env.NETLIFY_DEV;
  const logZeilen = [];
  console.error = (...a) => logZeilen.push(a.join(' '));
  let i1 = {};
  try {
    delete process.env.LAMBDA_TASK_ROOT;
    delete process.env.NETLIFY_DEV;
    i1.ohne = await PL.listeSchreiben(lokal, lies('dienstplan', 'personal'), 5);
    i1.logOhne = logZeilen.splice(0);
    process.env.LAMBDA_TASK_ROOT = '/var/task';
    i1.mit = await PL.listeSchreiben(lokal, lies('dienstplan', 'personal'), 6);
    i1.logMit = logZeilen.splice(0);
    // Blob gibt es noch nicht: onlyIfNew braucht keinen ETag, auch bei Netlify keine Zeile
    i1.neu = await PL.listeSchreiben(store('dienstplan-leer'), [], 0);
    i1.logNeu = logZeilen.splice(0);
    // Mit ETag (wie live erwartet): keine Zeile
    i1.etag = await PL.listeSchreiben(s, lies('dienstplan', 'personal'), 7);
    i1.logEtag = logZeilen.splice(0);
    // netlify dev: lambda-local setzt LAMBDA_TASK_ROOT, der lokale Blob-Server liefert beim Lesen keinen ETag, NETLIFY_DEV ist gesetzt
    process.env.NETLIFY_DEV = 'true';
    i1.dev = await PL.listeSchreiben(lokal, lies('dienstplan', 'personal'), 8);
    i1.logDev = logZeilen.splice(0);
  } finally {
    console.error = errVorher;
    if (lambdaVorher === undefined) delete process.env.LAMBDA_TASK_ROOT; else process.env.LAMBDA_TASK_ROOT = lambdaVorher;
    if (devVorher === undefined) delete process.env.NETLIFY_DEV; else process.env.NETLIFY_DEV = devVorher;
  }
  ok('Ohne ETag beim Lesen: Merkmal nicht gesetzt, keine Zeile im Log; geschrieben wie bisher', i1.ohne.ok && i1.ohne.version === 6 && gleich(i1.logOhne, []), i1);
  ok('… Merkmal gesetzt (bei Netlify): genau die Zeile „personal-liste: kein ETag, schreibe ohne Bedingung“, geschrieben wird trotzdem',
    i1.mit.ok && i1.mit.version === 7 && gleich(i1.logMit, ['personal-liste: kein ETag, schreibe ohne Bedingung']), i1);
  ok('… Merkmal gesetzt, aber erster Blob (onlyIfNew) oder ETag vorhanden: keine Zeile', i1.neu.ok && i1.neu.version === 1 && gleich(i1.logNeu, [])
    && i1.etag.ok && i1.etag.version === 8 && gleich(i1.logEtag, []), i1);
  ok('… unter netlify dev (NETLIFY_DEV gesetzt, LAMBDA_TASK_ROOT auch, kein ETag): keine Zeile, geschrieben wie bisher', i1.dev.ok && i1.dev.version === 9
    && gleich(i1.logDev, []) && gleich(metaVon('dienstplan', 'personal'), { version: 9 }), i1);

  // Altbestand: Live steht die Liste ohne Metadaten im Store (Task 6 war nie live)
  setze('dienstplan', 'personal', [{ id: 'p-alt', name: 'Alt', farbe: '#4FA3D1' }]);
  setze('dienstplan', 'personal-version', 7);
  l = await PL.listeLesen(s);
  const alt = [{ id: 'p-alt', name: 'Alt', farbe: '#4FA3D1' }];
  ok('Altbestand ohne Metadaten: Version 0, ein übrig gebliebener Blob personal-version zählt nicht', gleich(l, { personal: alt, version: 0 }), l);
  const eAlt = marke.get('dienstplan|personal');
  protokoll.length = 0;
  w = await PL.listeSchreiben(s, [...alt, { id: 'p-neu', name: 'Neu', farbe: '#000000' }], 0);
  ok('… erstes Speichern darauf: bedingt auf den ETag, Version 1 in den Metadaten', w.ok && w.version === 1
    && gleich(geschrieben().map((x) => x.o), [{ metadata: { version: 1 }, onlyIfMatch: eAlt }]) && gleich(metaVon('dienstplan', 'personal'), { version: 1 }), { w, protokoll });
  ok('Metadaten ohne gültige Version (Text, negativ, Bruch) zählen wie Altbestand: Version 0', await (async () => {
    const v = [];
    for (const version of ['3', -1, 1.5]) { setze('dienstplan', 'personal', alt, { version }); v.push((await PL.listeLesen(s)).version); }
    return gleich(v, [0, 0, 0]);
  })());
  setze('dienstplan', 'personal', [null, { id: 'p-a', name: 'A', farbe: '#000000' }, 'Text', 7, ['p-x'], { id: 'p-b', name: 'B', farbe: '#000000' }], { version: 3 });
  l = await PL.listeLesen(s);
  ok('listeLesen: Einträge, die keine Objekte sind, fallen weg', gleich(l, { personal: [{ id: 'p-a', name: 'A', farbe: '#000000' }, { id: 'p-b', name: 'B', farbe: '#000000' }], version: 3 }), l);

  // Befund M1: Ein Serverfehler beim bedingten Schreiben kommt als { etag: '', modified: true } an und darf nicht als gespeichert gelten
  const vorM1 = daten.get('dienstplan|personal');
  let wurf = null;
  ohneEtag = true;
  try { w = await PL.listeSchreiben(s, [], 3); } catch (e) { wurf = e; }
  ohneEtag = false;
  ok('Bedingter Schreibvorgang ohne etag im Ergebnis: Ausnahme statt ok, nichts geändert', wurf instanceof Error && daten.get('dienstplan|personal') === vorM1
    && gleich(metaVon('dienstplan', 'personal'), { version: 3 }), wurf ? wurf.message : w);

  // Befund M2: abgleichSenden ohne drittes Argument (Zeitlimit wie anOffice)
  const fetchVorher = global.fetch;
  const anOffice = [];
  global.fetch = async (url, o) => { anOffice.push({ url, d: JSON.parse(o.body), signal: !!o.signal }); return { ok: true, status: 200, json: async () => ({ ok: true, version: 3 }) }; };
  let st = null;
  wurf = null;
  try { st = await PL.abgleichSenden(s, store('team')); } catch (e) { wurf = e; }
  global.fetch = fetchVorher;
  ok('abgleichSenden ohne drittes Argument wirft nicht und schickt die Liste mit Zeitlimit', wurf === null && st === 200 && anOffice.length === 1
    && anOffice[0].url === 'https://office.test/api/zeit' && anOffice[0].d.aktion === 'personal' && anOffice[0].d.version === 3 && anOffice[0].signal, { st, wurf: wurf && wurf.message, anOffice });

  const ber = PL.bereinigen([{ id: 'p-ali', name: '  Ali <b>  ', farbe: '#E85A24', login: ' ali-test ' }, { name: 'Neu', farbe: '#6dbe45' }, { id: 'p-ali', name: 'Doppelt', farbe: '#000000' },
    null, { id: 'x'.repeat(13), name: 'Lang', farbe: '#000000' }, { id: 'a\u0007b', name: 'Steuer\u0007zeichen', farbe: '#000000' }]);
  ok('bereinigen: Text sauber, gültige ids bleiben, fehlende, doppelte und ungültige bekommen eine neue',
    ber.length === 5 && ber[0].id === 'p-ali' && ber[0].name === 'Ali b' && ber[0].login === 'ali-test' && new Set(ber.map((x) => x.id)).size === 5
    && ber.slice(1).every((x) => x.id !== 'p-ali' && /^[a-z0-9]{1,6}$/.test(x.id)) && ber[4].name === 'Steuer zeichen' && !('login' in ber[1]), ber);
  ok('bereinigen: höchstens 30 Personen', PL.bereinigen(Array.from({ length: 35 }, (_, i) => ({ name: 'P' + i, farbe: '#000000' }))).length === 30);
  const P = (x) => ({ id: 'p', name: 'Ali', farbe: '#E85A24', ...x });
  ok('pruefen: Name leer oder über 40 Zeichen, Farbe nicht #RRGGBB',
    PL.pruefen([P({ name: '' })], []) === 'name' && PL.pruefen([P({ name: 'x'.repeat(41) })], []) === 'name' && PL.pruefen([P({ name: 'x'.repeat(40) })], []) === null
    && PL.pruefen([P({ farbe: 'rot' })], []) === 'farbe' && PL.pruefen([P({ farbe: '#e85a2' })], []) === 'farbe' && PL.pruefen([P({ farbe: '#e85a24' })], []) === null);
  ok('pruefen: Login höchstens einmal (vor unbekannt), nur vorhandene Zugänge',
    PL.pruefen([P({ login: 'weg' }), P({ id: 'q', login: 'weg' })], []) === 'login_doppelt' && PL.pruefen([P({ login: 'weg' })], [{ login: 'ali-test' }]) === 'login_unbekannt'
    && PL.pruefen([P({ login: 'ali-test' })], [{ login: 'ali-test', name: 'Ali Test' }]) === null && PL.pruefen([P({ login: 'ali-test' })], ['ali-test']) === null);

  /* ---- Office → Shop (office-personal.js) ---- */
  daten.clear();
  meta.clear();
  setze('team', 'u:ali-test', { name: 'Ali Test', role: 'staff', pwHash: 'x' });
  setze('team', 'u:bea-test', { name: 'Bea Test', role: 'admin', pwHash: 'x' });
  setze('team', 'u:cem-test', { name: 'Cem Test', pwHash: 'x' });
  setze('dienstplan', 'personal', [{ id: 'p-ali', name: 'Ali', farbe: '#E85A24', login: 'ali-test' }, { id: 'p-bea', name: 'Bea', farbe: '#6DBE45' }, { id: 'p-alt', name: 'Alt', farbe: '#4FA3D1', login: 'geloescht' }], { version: 5 });
  const vorher = () => daten.get('dienstplan|personal') + '|' + JSON.stringify(metaVon('dienstplan', 'personal'));

  let r = await call({ v: 1, aktion: 'lesen' });
  ok('lesen: Version, Liste mit Login und Rolle (null ohne Zugang), Zugänge mit Rolle nach Namen',
    r.s === 200 && r.d.ok && r.d.version === 5 && JSON.stringify(r.d.personal) === JSON.stringify([{ id: 'p-ali', name: 'Ali', farbe: '#E85A24', login: 'ali-test', rolle: 'staff' },
      { id: 'p-bea', name: 'Bea', farbe: '#6DBE45', login: null, rolle: null }, { id: 'p-alt', name: 'Alt', farbe: '#4FA3D1', login: 'geloescht', rolle: null }])
    && JSON.stringify(r.d.logins) === JSON.stringify([{ login: 'ali-test', name: 'Ali Test', rolle: 'staff' }, { login: 'bea-test', name: 'Bea Test', rolle: 'admin' }, { login: 'cem-test', name: 'Cem Test', rolle: 'staff' }]), r.d);
  ok('fuerOffice: dieselbe Liste und Version wie lesen', JSON.stringify(await PL.fuerOffice(store('dienstplan'), store('team'))) === JSON.stringify({ version: 5, personen: r.d.personal }));

  // Signatur
  let stand = vorher();
  const k = JSON.stringify({ v: 1, aktion: 'entfernen', version: 5, id: 'p-bea' });
  r = await roh(k, { 'x-gnc-zeit': String(jetztSek()), 'x-gnc-signatur': signieren(k, G).signatur });
  ok('Signatur ohne Präfix (Richtung Shop → Office): 401 signatur, nichts geändert', r.s === 401 && r.d.fehler === 'signatur' && vorher() === stand, r);
  r = await roh(k, anShop(k, { g: 'ein-anderes-geheimnis-0123456789-abcdef' }));
  ok('Falsches Geheimnis: 401 signatur, nichts geändert', r.s === 401 && r.d.fehler === 'signatur' && vorher() === stand);
  r = await roh(k, anShop(k, { zeit: jetztSek() - 301 }));
  ok('Zeit 301 Sekunden alt: 401 signatur', r.s === 401 && r.d.fehler === 'signatur' && vorher() === stand);
  r = await roh(k, anShop(k, { zeit: jetztSek() + 301 }));
  ok('Zeit 301 Sekunden voraus: 401 signatur', r.s === 401 && r.d.fehler === 'signatur' && vorher() === stand);
  r = await roh(k, {});
  ok('Ohne Header: 401 signatur', r.s === 401 && r.d.fehler === 'signatur');
  r = await roh(k.replace('p-bea', 'p-ali'), anShop(k));
  ok('Körper nach dem Signieren geändert: 401 signatur, nichts geändert', r.s === 401 && vorher() === stand);
  const kl = JSON.stringify({ v: 1, aktion: 'lesen' });
  r = await roh(kl, { 'X-Gnc-Zeit': anShop(kl)['x-gnc-zeit'], 'X-GNC-Signatur': anShop(kl)['x-gnc-signatur'] });
  ok('Header in anderer Schreibweise werden gefunden', r.s === 200 && r.d.version === 5, r);
  r = await roh(Buffer.from(kl).toString('base64'), anShop(kl), { base64: true });
  ok('Körper base64-kodiert: die Signatur gilt für den entpackten Text', r.s === 200 && r.d.version === 5);

  // Format, Aktion, Version
  ok('Kein JSON (richtig signiert): 400 format', (await roh('kein json', anShop('kein json'))).d.fehler === 'format');
  ok('Ohne v: 1: 400 format', (await call({ aktion: 'lesen' })).d.fehler === 'format' && (await call({ v: 2, aktion: 'lesen' })).d.fehler === 'format');
  ok('Unbekannte Aktion: 400 aktion', (await call({ v: 1, aktion: 'loeschen' })).d.fehler === 'aktion');
  ok('speichern und entfernen ohne gültige Version: 400 version, nichts geändert', (await call({ v: 1, aktion: 'speichern', person: { name: 'X', farbe: '#000000' } })).d.fehler === 'version'
    && (await call({ v: 1, aktion: 'entfernen', version: '5', id: 'p-ali' })).d.fehler === 'version' && (await call({ v: 1, aktion: 'entfernen', version: -1, id: 'p-ali' })).s === 400 && vorher() === stand);
  ok('GET: 405', (await roh('', {}, { methode: 'GET' })).s === 405);

  // speichern
  r = await call({ v: 1, aktion: 'speichern', version: 5, person: { name: 'Anna', farbe: '#4FA3D1', login: 'cem-test' } });
  const anna = r.d.person_id;
  ok('speichern ohne id: neue Person am Ende, neue id, Version 6, Antwort mit Liste und Zugängen',
    r.s === 200 && r.d.ok && r.d.version === 6 && /^[a-z0-9]{1,6}$/.test(anna) && r.d.personal.length === 4 && r.d.personal[3].id === anna && r.d.personal[3].rolle === 'staff'
    && gleich(metaVon('dienstplan', 'personal'), { version: 6 }) && lies('dienstplan', 'personal')[3].login === 'cem-test' && Array.isArray(r.d.logins) && r.d.logins.length === 3, r.d);
  r = await call({ v: 1, aktion: 'speichern', version: 6, person: { id: 'p-ali', name: 'Ali Kaya', farbe: '#FFB020', login: null } });
  ok('speichern mit id: Name, Farbe und Login an derselben Stelle geändert, Login weg', r.s === 200 && r.d.version === 7 && r.d.person_id === 'p-ali'
    && JSON.stringify(lies('dienstplan', 'personal')[0]) === '{"id":"p-ali","name":"Ali Kaya","farbe":"#FFB020"}' && r.d.personal[0].login === null, r.d);
  stand = vorher();
  r = await call({ v: 1, aktion: 'speichern', version: 6, person: { id: 'p-ali', name: 'Ali', farbe: '#E85A24' } });
  ok('speichern mit veralteter Version: 409 geaendert mit Liste, Zugängen und Version, nichts geändert',
    r.s === 409 && r.d.fehler === 'geaendert' && r.d.version === 7 && r.d.personal[0].name === 'Ali Kaya' && r.d.logins.length === 3 && vorher() === stand, r.d);
  const sp = (person) => call({ v: 1, aktion: 'speichern', version: 7, person });
  ok('speichern: Name leer oder über 40 Zeichen 400 name', (await sp({ id: 'p-ali', name: '  ', farbe: '#E85A24' })).d.fehler === 'name' && (await sp({ name: 'x'.repeat(41), farbe: '#E85A24' })).d.fehler === 'name' && vorher() === stand);
  ok('speichern: Farbe nicht #RRGGBB 400 farbe', (await sp({ name: 'Ali', farbe: 'orange' })).d.fehler === 'farbe' && (await sp({ name: 'Ali' })).d.fehler === 'farbe' && vorher() === stand);
  ok('speichern: unbekannter Login 400 login_unbekannt', (await sp({ id: 'p-ali', name: 'Ali', farbe: '#E85A24', login: 'gibt-es-nicht' })).d.fehler === 'login_unbekannt' && vorher() === stand);
  ok('speichern: Login einer anderen Person 400 login_doppelt', (await sp({ id: 'p-ali', name: 'Ali', farbe: '#E85A24', login: 'cem-test' })).d.fehler === 'login_doppelt' && vorher() === stand);
  ok('speichern: kaputte id oder Person 400 format', (await sp({ id: 'x'.repeat(13), name: 'Ali', farbe: '#E85A24' })).d.fehler === 'format'
    && (await sp({ id: 'a<b', name: 'Ali', farbe: '#E85A24' })).d.fehler === 'format' && (await call({ v: 1, aktion: 'speichern', version: 7, person: 'Ali' })).d.fehler === 'format' && vorher() === stand);
  r = await sp({ id: 'p-bea', name: 'Bea', farbe: '#6DBE45', login: 'bea-test' });
  ok('Veralteter Login bei einer anderen Person (Zugang gelöscht) blockiert die Änderung nicht', r.s === 200 && r.d.version === 8 && r.d.personal[1].rolle === 'admin'
    && lies('dienstplan', 'personal')[2].login === 'geloescht', r.d);

  // entfernen
  r = await call({ v: 1, aktion: 'entfernen', version: 8, id: 'p-alt' });
  ok('entfernen: Person weg, Version 9', r.s === 200 && r.d.version === 9 && !lies('dienstplan', 'personal').some((x) => x.id === 'p-alt') && r.d.personal.length === 3 && !('person_id' in r.d), r.d);
  stand = vorher();
  r = await call({ v: 1, aktion: 'entfernen', version: 9, id: 'p-alt' });
  ok('entfernen einer Person, die nicht (mehr) in der Liste steht: 200, Liste und Version unverändert', r.s === 200 && r.d.version === 9 && vorher() === stand, r.d);
  r = await call({ v: 1, aktion: 'entfernen', version: 8, id: 'p-ali' });
  ok('entfernen mit veralteter Version: 409 geaendert, nichts geändert', r.s === 409 && r.d.fehler === 'geaendert' && r.d.version === 9 && vorher() === stand);
  r = await call({ v: 1, aktion: 'speichern', version: 9, person: { id: 'p-alt', name: 'Alt', farbe: '#4FA3D1', login: null } });
  ok('speichern mit id, die nicht in der Liste steht: die Person kommt mit derselben id zurück', r.s === 200 && r.d.version === 10 && r.d.person_id === 'p-alt'
    && lies('dienstplan', 'personal').map((x) => x.id).join() === ['p-ali', 'p-bea', anna, 'p-alt'].join(), lies('dienstplan', 'personal'));
  setze('dienstplan', 'personal', Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, name: 'P' + i, farbe: '#000000' })), { version: 10 });
  r = await call({ v: 1, aktion: 'speichern', version: 10, person: { name: 'Nummer 31', farbe: '#000000' } });
  ok('Liste voll (30 Personen): neue Person 400 personal, Änderung einer vorhandenen geht', r.s === 400 && r.d.fehler === 'personal'
    && (await call({ v: 1, aktion: 'speichern', version: 10, person: { id: 'v0', name: 'Neu', farbe: '#000000' } })).d.version === 11);

  // Probe verlust.js mit der Function: Das Office hat Version 11 gelesen, der Dienstplan speichert direkt vor dem Schreiben des Office
  vorDemSchreiben = async () => {
    const x = await PL.listeLesen(store('dienstplan'));
    await PL.listeSchreiben(store('dienstplan'), x.personal.map((p) => (p.id === 'v1' ? { ...p, name: 'Vom Dienstplan' } : p)), x.version);
  };
  r = await call({ v: 1, aktion: 'speichern', version: 11, person: { id: 'v2', name: 'Vom Office', farbe: '#000000' } });
  vorDemSchreiben = null;
  ok('Dienstplan speichert, während das Office speichert: 409 geaendert mit der Liste des Dienstplans, seine Änderung bleibt', r.s === 409 && r.d.fehler === 'geaendert'
    && r.d.version === 12 && r.d.personal[1].name === 'Vom Dienstplan' && r.d.personal[2].name === 'P2' && lies('dienstplan', 'personal')[1].name === 'Vom Dienstplan'
    && lies('dienstplan', 'personal')[2].name === 'P2' && gleich(metaVon('dienstplan', 'personal'), { version: 12 }), r.d);
  r = await call({ v: 1, aktion: 'speichern', version: 12, person: { id: 'v2', name: 'Vom Office', farbe: '#000000' } });
  ok('… das Office noch einmal mit Version 12: beide Änderungen stehen in der Liste', r.s === 200 && r.d.version === 13
    && lies('dienstplan', 'personal')[1].name === 'Vom Dienstplan' && lies('dienstplan', 'personal')[2].name === 'Vom Office', r.d);
  stand = vorher();
  ohneEtag = true;
  r = await call({ v: 1, aktion: 'speichern', version: 13, person: { id: 'v3', name: 'Ohne Bestätigung', farbe: '#000000' } });
  ohneEtag = false;
  ok('Schreiben ohne etag in der Antwort (Serverfehler, den @netlify/blobs als geschrieben meldet): 503 speicher_gestoert, nichts geändert',
    r.s === 503 && r.d.fehler === 'speicher_gestoert' && vorher() === stand, r);
  setze('dienstplan', 'personal', [null, { id: 'p-ok', name: 'Ok', farbe: '#000000' }, 'Text', 7, ['p-x']], { version: 20 });
  r = await call({ v: 1, aktion: 'lesen' });
  ok('Einträge, die keine Objekte sind, fallen beim Lesen weg: lesen 200 mit dem Rest', r.s === 200 && r.d.version === 20
    && gleich(r.d.personal, [{ id: 'p-ok', name: 'Ok', farbe: '#000000', login: null, rolle: null }]), r.d);

  // Einrichtung, Speicher, Bremse
  delete process.env.OFFICE_ZEIT_SECRET;
  r = await call({ v: 1, aktion: 'lesen' });
  ok('Geheimnis fehlt: 503 nicht_eingerichtet (das Office meldet shop_weg)', r.s === 503 && r.d.fehler === 'nicht_eingerichtet');
  process.env.OFFICE_ZEIT_SECRET = G;
  const dl = daten.get('dienstplan|personal');
  daten.set('dienstplan|personal', '{kaputt');
  r = await call({ v: 1, aktion: 'lesen' });
  daten.set('dienstplan|personal', dl);
  ok('Speicher nicht lesbar: 503 speicher_gestoert', r.s === 503 && r.d.fehler === 'speicher_gestoert');
  const antworten = [];
  for (let i = 0; i < 61; i++) antworten.push((await call({ v: 1, aktion: 'lesen' }, { ip: '10.7.9.9' })).s);
  ok('Bremse: 60 Anfragen je Absender in 10 Minuten, die 61. bekommt 429', antworten.slice(0, 60).every((x) => x === 200) && antworten[60] === 429, antworten.slice(58));
  ok('Bremse vor der Signatur: auch eine unsignierte Anfrage bekommt 429', (await roh('{}', {}, { ip: '10.7.9.9' })).s === 429);

  console.log('\n' + (fehler ? '❌ ' + fehler + ' von ' + n + ' Prüfungen fehlgeschlagen' : '✅ Alle ' + n + ' Prüfungen grün'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Absturz:', e && e.stack); process.exit(1); });
