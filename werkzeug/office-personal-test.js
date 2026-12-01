#!/usr/bin/env node
/**
 * werkzeug/office-personal-test.js
 * Teil Personal: Liste mit Version (lib/personal-liste.js) und das Office ändert das Personal des Dienstplans
 * (office-personal.js): Signatur mit Präfix office-an-shop:, Prüfvektor, lesen, speichern, entfernen, 409 geaendert,
 * Prüfungen, Bremse. Blob-Speicher im Arbeitsspeicher mit ETag wie @netlify/blobs (onlyIfMatch, onlyIfNew).
 *   node werkzeug/office-personal-test.js
 */
const Module = require('module');
const path = require('path');
const crypto = require('crypto');

const F = path.join(__dirname, '..', 'netlify', 'functions');
const daten = new Map();
const marke = new Map();   // Schlüssel -> ETag
let etagZaehler = 0;
const tick = () => new Promise((r) => setImmediate(r));
const store = (name) => ({
  async get(k, o) { await tick(); const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async getWithMetadata(k, o) {
    await tick();
    const v = daten.get(name + '|' + k);
    return v === undefined ? null : { data: o && o.type === 'json' ? JSON.parse(v) : v, etag: marke.get(name + '|' + k), metadata: {} };
  },
  async setJSON(k, v, o) {
    await tick();
    const key = name + '|' + k;
    if (o && ((o.onlyIfNew && daten.has(key)) || (o.onlyIfMatch && marke.get(key) !== o.onlyIfMatch))) return { modified: false };
    daten.set(key, JSON.stringify(v));
    marke.set(key, '"e' + (++etagZaehler) + '"');
    return { modified: true, etag: marke.get(key) };
  },
  async delete(k) { daten.delete(name + '|' + k); marke.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
const G = 'office-zeit-testgeheimnis-0123456789-abcdef';
Object.assign(process.env, { OFFICE_ZEIT_SECRET: G });
delete process.env.NETLIFY_BLOBS_SITE_ID;
console.error = () => {};
console.warn = () => {};

const PL = require(F + '/lib/personal-liste.js');
const OP = require(F + '/office-personal.js');
const { signieren } = require(F + '/lib/office-meldung.js');

let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info))); };
const setze = (s, k, v) => { daten.set(s + '|' + k, JSON.stringify(v)); marke.set(s + '|' + k, '"e' + (++etagZaehler) + '"'); };
const lies = (s, k) => { const v = daten.get(s + '|' + k); return v === undefined ? null : JSON.parse(v); };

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

  /* ---- Liste mit Version (lib/personal-liste.js) ---- */
  const s = store('dienstplan');
  let l = await PL.listeLesen(s);
  ok('Leerer Speicher: Liste leer, Version 0', JSON.stringify(l) === '{"personal":[],"version":0}', l);
  let w = await PL.listeSchreiben(s, [{ id: 'p-ali', name: 'Ali', farbe: '#E85A24' }], 0);
  ok('Erstes Speichern legt die Version an (1)', w.ok && w.version === 1 && lies('dienstplan', 'personal-version') === 1 && lies('dienstplan', 'personal')[0].id === 'p-ali', w);
  w = await PL.listeSchreiben(s, [], 0);
  ok('Veraltete Version: geaendert mit aktueller Liste und Version, nichts geschrieben',
    !w.ok && w.fehler === 'geaendert' && w.version === 1 && w.personal.length === 1 && lies('dienstplan', 'personal').length === 1, w);
  const [a, b] = await Promise.all([PL.listeSchreiben(s, [{ id: 'p-a', name: 'A', farbe: '#000000' }], 1), PL.listeSchreiben(s, [{ id: 'p-b', name: 'B', farbe: '#000000' }], 1)]);
  ok('Zwei gleichzeitig mit derselben Version: genau einer kommt durch, der andere bekommt dessen Liste',
    [a, b].filter((x) => x.ok).length === 1 && [a, b].find((x) => !x.ok).fehler === 'geaendert' && lies('dienstplan', 'personal-version') === 2
    && [a, b].find((x) => !x.ok).personal[0].id === lies('dienstplan', 'personal')[0].id, { a, b });
  // Ein anderer Lauf schreibt die Liste genau zwischen Version und Liste: die Liste wird nicht überschrieben
  const fremd = [{ id: 'p-x', name: 'Fremd', farbe: '#111111' }];
  const dazwischen = { ...s, async setJSON(k, v, o) { const r = await s.setJSON(k, v, o); if (k === PL.VERSION_KEY) setze('dienstplan', 'personal', fremd); return r; } };
  w = await PL.listeSchreiben(dazwischen, [{ id: 'p-y', name: 'Meins', farbe: '#222222' }], 2);
  ok('Liste zwischendurch geändert: geaendert, die andere Liste bleibt', !w.ok && w.fehler === 'geaendert' && w.personal[0].id === 'p-x' && lies('dienstplan', 'personal')[0].id === 'p-x' && w.version === 3, w);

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
  setze('team', 'u:ali-test', { name: 'Ali Test', role: 'staff', pwHash: 'x' });
  setze('team', 'u:bea-test', { name: 'Bea Test', role: 'admin', pwHash: 'x' });
  setze('team', 'u:cem-test', { name: 'Cem Test', pwHash: 'x' });
  setze('dienstplan', 'personal', [{ id: 'p-ali', name: 'Ali', farbe: '#E85A24', login: 'ali-test' }, { id: 'p-bea', name: 'Bea', farbe: '#6DBE45' }, { id: 'p-alt', name: 'Alt', farbe: '#4FA3D1', login: 'geloescht' }]);
  setze('dienstplan', 'personal-version', 5);
  const vorher = () => daten.get('dienstplan|personal') + '|' + daten.get('dienstplan|personal-version');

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
    && lies('dienstplan', 'personal-version') === 6 && lies('dienstplan', 'personal')[3].login === 'cem-test' && Array.isArray(r.d.logins) && r.d.logins.length === 3, r.d);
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
  setze('dienstplan', 'personal', Array.from({ length: 30 }, (_, i) => ({ id: 'v' + i, name: 'P' + i, farbe: '#000000' })));
  r = await call({ v: 1, aktion: 'speichern', version: 10, person: { name: 'Nummer 31', farbe: '#000000' } });
  ok('Liste voll (30 Personen): neue Person 400 personal, Änderung einer vorhandenen geht', r.s === 400 && r.d.fehler === 'personal'
    && (await call({ v: 1, aktion: 'speichern', version: 10, person: { id: 'v0', name: 'Neu', farbe: '#000000' } })).d.version === 11);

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
