#!/usr/bin/env node
/**
 * werkzeug/zeit-e2e.js
 * Ende-zu-Ende gegen ein lokales GNC Office: koppeln, stempeln, Pause, Ende mit Gutschrift, Rückgängig, gleicher
 * Schlüssel, Konflikt aus der Warteschlange, Woche am Handy, fremde Person, entkoppeltes iPad, Signatur, Office weg.
 * Teil 4b-1: Dienstplan speichern schickt das Soll, Woche mit Soll und Monat am Handy, Korrekturantrag (Bestätigen im Office
 * prüfen die Office-Tests und die Sichtprüfung).
 * Teil 4b-2: Kubi schließt im Office einen vergangenen Monat ab (Sitzung über office-ticket.js), Stundenzettel am Handy,
 * „Stimmt so“ und „Stimmt nicht“, Sperre im abgeschlossenen Monat, Antrag nach dem Abschluss, Wiederöffnen, zweiter Abschluss.
 * Teil Personal: Name im Dienstplan ändern erscheint im Office, Farbe im Office ändern erscheint im Dienstplan, 409 geaendert in
 * beide Richtungen, Stundenlohn im Office ergibt die Kosten der Woche im Dienstplan (nur für Admins, deren Login der Inhaber im
 * Office freigibt, vorher gesperrt ohne Löhne; gerechnet mit dienstplan-kosten.js), Team ohne Kosten, Office ohne Shop 502
 * shop_weg, Dienstplan ohne Office ohne Kosten.
 * Die Functions laufen hier im Prozess (Blob-Speicher im Arbeitsspeicher), zeit.js schickt echte, signierte
 * Anfragen an das Office. Für Office → Shop startet der Test einen kleinen Server auf SHOP_URL (Vorgabe
 * http://127.0.0.1:8792), der an office-personal.js weiterreicht. Das Office muss dieselbe Adresse als SHOP_URL kennen. Der
 * Server hört nur auf 127.0.0.1 (localhost kann auf ::1 zeigen). SHOP_URL kommt als Binding beim Start, nicht in die .dev.vars:
 * Dort fände tools/pruefen.mjs den Wert im Plantext und meldete einen FEHLER.
 *
 *   Office (Worktree): rm -rf .wrangler-state && npm run db:lokal && npm run dev -- --binding SHOP_URL=http://127.0.0.1:8792   (Port 8791)
 *   V="<Office-Worktree>/.dev.vars"
 *   OFFICE_ZEIT_SECRET="$(sed -n 's/^OFFICE_ZEIT_SECRET=//p' "$V")" OFFICE_TICKET_SECRET="$(sed -n 's/^OFFICE_TICKET_SECRET=//p' "$V")" node werkzeug/zeit-e2e.js
 * Andere Ports: OFFICE_URL=http://localhost:<port> und SHOP_URL=http://127.0.0.1:<port> davorsetzen (SHOP_URL wie beim --binding).
 * Legt je Lauf neue Personen an (e2e-<Zufall>) und nimmt den jüngsten vergangenen Monat, der noch nie abgeschlossen war,
 * lässt sich also wiederholen. Nie gegen ein Live-Office richten: die Adresse ist auf localhost beschränkt.
 */
const Module = require('module');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

if (!process.env.OFFICE_ZEIT_SECRET || !process.env.OFFICE_TICKET_SECRET) { console.log('OFFICE_ZEIT_SECRET oder OFFICE_TICKET_SECRET fehlt (siehe Kopf dieser Datei)'); process.exit(1); }
const OFFICE = process.env.OFFICE_URL || 'http://localhost:8791';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(OFFICE)) { console.log('OFFICE_URL muss ein lokales Office sein (localhost)'); process.exit(1); }
const SHOP = process.env.SHOP_URL || 'http://127.0.0.1:8792';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(SHOP)) { console.log('SHOP_URL muss localhost mit Port sein'); process.exit(1); }
const GEHEIMNIS = process.env.OFFICE_ZEIT_SECRET;
const F = path.join(__dirname, '..', 'netlify', 'functions');
const daten = new Map();
const meta = new Map();   // 'store|key' -> Metadaten wie @netlify/blobs ({} ohne)
const store = (name) => ({
  async get(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async setJSON(k, v, o) { daten.set(name + '|' + k, JSON.stringify(v)); meta.set(name + '|' + k, (o && o.metadata) || {}); return { modified: true }; },
  async getWithMetadata(k, o) { const v = await this.get(k, o); return v === null ? null : { data: v, metadata: meta.get(name + '|' + k) || {} }; },   // ohne ETag, wie lokal
  async set(k, v, o) { daten.set(name + '|' + k, String(v)); meta.set(name + '|' + k, (o && o.metadata) || {}); },
  async delete(k) { daten.delete(name + '|' + k); meta.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
Object.assign(process.env, { ADMIN_PASSWORD: 'kubi-e2e', ZWEI_FAKTOR: 'aus', OFFICE_URL: OFFICE });
delete process.env.NETLIFY_BLOBS_SITE_ID;
console.error = () => {};

const team = require(F + '/team.js');
const geraetFn = require(F + '/team-device.js');
const zeit = require(F + '/zeit.js');
const dienstplan = require(F + '/dienstplan.js');
const officeTicket = require(F + '/office-ticket.js');
const officePersonal = require(F + '/office-personal.js');
const KO = require(path.join(__dirname, '..', 'dienstplan-kosten.js'));
const D = require(F + '/lib/zeit-dienst.js');
const { isDeepStrictEqual: gleich } = require('util');
const { signieren } = require(F + '/lib/office-meldung.js');

let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; console.log((b ? 'OK     ' : 'FEHLER ') + name + (b || info === undefined ? '' : '   -> ' + JSON.stringify(info))); };
const call = async (h, body) => {
  const r = await h.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '127.0.0.1' }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d };
};
const vor = (min) => new Date(Date.now() - min * 60000).toISOString();
const uuid = () => crypto.randomUUID();

(async () => {
  const z = crypto.randomBytes(3).toString('hex');
  const ali = 'e2e-a' + z, bea = 'e2e-b' + z, cem = 'e2e-c' + z, dora = 'e2e-d' + z, emil = 'e2e-e' + z;
  const heute = D.berlinTag(Date.now());
  await call(team, { action: 'add', password: 'kubi-e2e', name: 'Ali E2E', staffPassword: 'ali-e2e-passwort-42' });
  await call(team, { action: 'add', password: 'kubi-e2e', name: 'Dora E2E', staffPassword: 'dora-e2e-passwort-42' });
  await call(team, { action: 'add', password: 'kubi-e2e', name: 'Emil E2E', staffPassword: 'emil-e2e-passwort-42' });
  await store('dienstplan').setJSON('personal', [
    { id: ali, name: 'Ali E2E', farbe: '#E85A24', login: 'ali-e2e' },
    { id: bea, name: 'Bea E2E', farbe: '#6DBE45' },
    { id: cem, name: 'Cem E2E', farbe: '#2B6CB0' },
    { id: dora, name: 'Dora E2E', farbe: '#805AD5', login: 'dora-e2e' },
    { id: emil, name: 'Emil E2E', farbe: '#D69E2E', login: 'emil-e2e' },
  ]);
  await store('dienstplan').setJSON('w:' + D.montagVon(heute), { schichten: { [heute]: [{ pid: bea, von: '00:00', bis: '23:59' }] } });
  const kubi = (await call(team, { action: 'anmelden', password: 'kubi-e2e' })).d.token;
  const aliSitzung = (await call(team, { action: 'anmelden', password: 'ali-e2e-passwort-42' })).d.token;
  const doraSitzung = (await call(team, { action: 'anmelden', password: 'dora-e2e-passwort-42' })).d.token;
  const emilSitzung = (await call(team, { action: 'anmelden', password: 'emil-e2e-passwort-42' })).d.token;
  ok('Anmeldungen am Team', !!kubi && !!aliSitzung && !!doraSitzung && !!emilSitzung);

  // iPad koppeln wie im Cockpit: Code erzeugen und sofort einlösen
  const code = (await call(geraetFn, { action: 'create', password: kubi, zweck: 'stempeluhr', name: 'iPad E2E' })).d.code;
  const red = await call(geraetFn, { action: 'redeem', code, device: 'iPad E2E' });
  const uhr = red.d.token;
  ok('iPad als Stempeluhr gekoppelt', !!uhr && red.d.zweck === 'stempeluhr', red.d);
  const ipad = (aktion, x = {}) => call(zeit, { stempeluhr: uhr, aktion, ...x });

  let r = await ipad('stand');
  const p = (id) => r.d.personen.find((x) => x.id === id);
  ok('Stand: alle frei, Bea mit Schicht zuerst', r.s === 200 && r.d.personen[0].id === bea && p(bea).stand.zustand === 'frei' && p(ali).stand.zustand === 'frei', r.d);
  r = await ipad('stempeln', { person_id: bea, art: 'beginn', schluessel: uuid(), zeit: vor(240) });
  ok('Beginn vor 4 Stunden (aus der Warteschlange): im Dienst', r.s === 200 && r.d.stand.zustand === 'im_dienst', r.d);
  r = await ipad('stempeln', { person_id: bea, art: 'pause_beginn', schluessel: uuid(), zeit: vor(120) });
  ok('Pause', r.d.stand && r.d.stand.zustand === 'pause', r.d);
  r = await ipad('stempeln', { person_id: bea, art: 'pause_ende', schluessel: uuid(), zeit: vor(90) });
  ok('Pause Ende', r.d.stand && r.d.stand.zustand === 'im_dienst', r.d);
  const ende = { person_id: bea, art: 'ende', schluessel: uuid(), zeit: vor(0) };
  r = await ipad('stempeln', ende);
  ok('Ende: 210 Min gearbeitet, +5 Gutschrift', r.s === 200 && r.d.arbeitszeit_min === 210 && r.d.gutschrift_min === 5, r.d);
  ok('Gleicher Schlüssel noch einmal: gleiches Ergebnis', (await ipad('stempeln', ende)).d.arbeitszeit_min === 210);
  r = await ipad('stempeln', { ...ende, art: 'beginn' });
  ok('Gleicher Schlüssel mit anderer Art: 409 schluessel_anders', r.s === 409 && r.d.fehler === 'schluessel_anders', r.d);
  r = await ipad('zuruecknehmen', { person_id: bea, schluessel: uuid(), bezug_schluessel: ende.schluessel, zeit: vor(0) });
  ok('Rückgängig: wieder im Dienst', r.s === 200 && r.d.stand.zustand === 'im_dienst', r.d);
  r = await ipad('stempeln', { person_id: bea, art: 'beginn', schluessel: uuid(), zeit: vor(0) });
  ok('Beginn passt nicht (online): 409 zustand, nichts gespeichert', r.s === 409 && r.d.fehler === 'zustand', r.d);
  r = await ipad('stempeln', { person_id: bea, art: 'ende', schluessel: uuid(), zeit: vor(0) });
  ok('Ende wieder gestempelt', r.s === 200 && r.d.stand.zustand === 'frei', r.d);
  r = await ipad('stempeln', { person_id: bea, art: 'pause_ende', schluessel: uuid(), zeit: vor(30) });
  ok('Unpassender Stempel aus der Warteschlange (30 Min alt): Konflikt, gespeichert', r.s === 200 && r.d.konflikt === true, r.d);
  r = await ipad('stand');
  ok('Konflikt ändert den Stand nicht: Bea frei', p(bea).stand.zustand === 'frei', r.d);

  const handy = (aktion, x = {}) => call(zeit, { password: aliSitzung, aktion, ...x });
  r = await handy('stempeln', { person_id: ali, art: 'beginn', schluessel: uuid(), zeit: vor(60) });
  ok('Handy: Ali stempelt sich ein', r.s === 200 && r.d.stand.zustand === 'im_dienst', r.d);
  r = await handy('stempeln', { person_id: ali, art: 'ende', schluessel: uuid(), zeit: vor(0) });
  ok('Handy: Ali stempelt sich aus', r.s === 200 && r.d.stand.zustand === 'frei', r.d);
  r = await handy('woche', { montag: D.montagVon(heute) });
  ok('Handy: eigene Woche mit 60 Min und Gutschrift', r.s === 200 && r.d.summe.arbeitszeit_min === 60 && r.d.summe.gutschrift_min === 5, r.d.summe || r.d);
  ok('Handy: fremde Person 403', (await handy('stempeln', { person_id: bea, art: 'beginn', schluessel: uuid(), zeit: vor(0) })).s === 403);
  ok('Handy: fremde Woche 403', (await handy('woche', { montag: D.montagVon(heute), person_id: bea })).s === 403);
  ok('iPad: Woche nur am Handy (403)', (await ipad('woche', { montag: D.montagVon(heute) })).s === 403);

  // Teil 4b-1: Soll aus dem Dienstplan, Woche und Monat mit Soll, Korrekturantrag
  r = await call(dienstplan, { password: kubi, action: 'speichern', woche: D.montagVon(heute), schichten: { [heute]: [{ pid: ali, von: '08:00', bis: '16:00' }, { pid: bea, von: '00:00', bis: '23:59' }] } });
  ok('Dienstplan speichern: Soll geht ans Office', r.s === 200 && r.d.office === 'gesendet', r.d);
  r = await handy('woche', { montag: D.montagVon(heute) });
  const tagHeute = r.d.tage && r.d.tage.find((t) => t.tag === heute);
  ok('Handy: Woche zeigt das Soll aus dem Dienstplan (480 Min)', r.s === 200 && tagHeute && tagHeute.soll_min === 480 && r.d.summe.soll_min === 480, tagHeute);
  const schichtAli = r.d.tage && r.d.tage.flatMap((t) => t.schichten).find((s) => s.ende_id);
  r = await handy('monat', { monat: heute.slice(0, 7) });
  ok('Handy: Monatssumme genau 60 Min, 5 Min Gutschrift, 480 Min Soll', r.s === 200 && r.d.summe.arbeitszeit_min === 60 && r.d.summe.gutschrift_min === 5 && r.d.summe.soll_min === 480, r.d);
  r = await handy('antrag', { schluessel: uuid(), art: 'uhrzeit', stempel_id: schichtAli && schichtAli.ende_id, zeit: vor(5), grund: 'Später gegangen' });
  ok('Handy: Antrag auf eine andere Endzeit', r.s === 200 && r.d.antrag && r.d.antrag.status === 'offen', r.d);
  r = await handy('antrag', { schluessel: uuid(), art: 'uhrzeit', stempel_id: schichtAli && schichtAli.ende_id, zeit: vor(6), grund: 'Nochmal' });
  ok('Handy: zweiter Antrag für denselben Stempel 409 schon_offen', r.s === 409 && r.d.fehler === 'schon_offen', r.d);
  r = await handy('antraege');
  ok('Handy: eigene Anträge mit Stempel', r.s === 200 && r.d.antraege.length === 1 && r.d.antraege[0].stempel.art === 'ende', r.d);
  ok('iPad: keine Anträge (403)', (await ipad('antraege')).s === 403);

  // Teil 4b-2: Kubi meldet sich im Office an wie über „Office öffnen“ im Cockpit (Ticket aus office-ticket.js)
  const link = await call(officeTicket, { password: kubi });
  const an = await fetch(OFFICE + '/api/anmelden', { method: 'POST', headers: { origin: OFFICE, 'content-type': 'application/json' },
    body: JSON.stringify({ ticket: String(link.d.url || '').split('#t=')[1] }) });
  const keks = String(an.headers.get('set-cookie') || '').split(';')[0];
  ok('Office: Kubi über den Link aus dem Cockpit angemeldet', link.s === 200 && an.status === 200 && !!keks, { link: link.s, an: an.status });
  const office = async (methode, pfad, daten) => {
    const x = await fetch(OFFICE + '/api/' + pfad, { method: methode, headers: { origin: OFFICE, cookie: keks, ...(daten ? { 'content-type': 'application/json' } : {}) },
      body: daten ? JSON.stringify(daten) : undefined });
    return { s: x.status, d: await x.json() };
  };
  // Monat: der jüngste vor dem laufenden, der noch nie abgeschlossen war und keine offenen Punkte hat
  const monatZurueck = (m, n) => { const x = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 - n; return Math.floor(x / 12) + '-' + String((x % 12) + 1).padStart(2, '0'); };
  let monat = null;
  for (let n = 1; n <= 120 && !monat; n++) {
    const st = await office('GET', 'zeiten/abschluss?monat=' + monatZurueck(heute.slice(0, 7), n));
    if (st.s === 200 && st.d.stand === 'offen' && !st.d.verlauf.length && st.d.kann) monat = st.d.monat;
  }
  ok('Vergangener Monat ohne Abschluss gefunden', !!monat, monat);
  const tag = (t) => monat + '-' + String(t).padStart(2, '0');
  const um = (t, uhr) => tag(t) + 'T' + uhr + ':00.000Z';   // UTC zwischen 08 und 15 Uhr: in Berlin derselbe Tag
  const handyDora = (aktion, x = {}) => call(zeit, { password: doraSitzung, aktion, ...x });
  const handyEmil = (aktion, x = {}) => call(zeit, { password: emilSitzung, aktion, ...x });
  const stempelt = (person, art, zeitpunkt) => ipad('stempeln', { person_id: person, art, schluessel: uuid(), zeit: zeitpunkt });

  // Emil am 6. von 09:00 bis 13:00 (UTC); erst ohne Ende: der Monat lässt sich nicht abschließen
  r = await stempelt(emil, 'beginn', um(6, '09:00'));
  ok('Emil: Beginn im vergangenen Monat gespeichert, die Schicht gilt als vergessen', r.s === 200 && r.d.stempel.status === 'ok'
    && r.d.stand.zustand === 'frei' && r.d.stand.vergessen && r.d.stand.vergessen.tag === tag(6), r.d);
  r = await office('GET', 'zeiten/abschluss?monat=' + monat);
  ok('Office: Monat mit offener Schicht, kann nicht abgeschlossen werden', r.s === 200 && r.d.warum === 'noch_offen' && !r.d.kann
    && r.d.offen.ende_fehlt.length === 1 && r.d.offen.ende_fehlt[0].person_id === emil && r.d.offen.ende_fehlt[0].tag === tag(6), r.d);
  r = await office('POST', 'zeiten/abschluss', { monat, schluessel: uuid(), hinweise_gesehen: false });
  ok('Office: Abschließen mit offener Schicht 409 noch_offen mit Liste', r.s === 409 && r.d.fehler === 'noch_offen' && r.d.offen.ende_fehlt[0].name === 'Emil E2E', r.d);
  r = await stempelt(emil, 'ende', um(6, '13:00'));
  ok('Emil: Ende, 240 Min und 5 Min Gutschrift', r.s === 200 && r.d.arbeitszeit_min === 240 && r.d.gutschrift_min === 5, r.d);
  // Dora am 5. von 08:00 bis 14:30 mit 30 Min Pause und am 12. von 12:00 bis 15:00
  for (const [art, zp] of [['beginn', um(5, '08:00')], ['pause_beginn', um(5, '10:00')], ['pause_ende', um(5, '10:30')], ['ende', um(5, '14:30')],
    ['beginn', um(12, '12:00')], ['ende', um(12, '15:00')]]) r = await stempelt(dora, art, zp);
  ok('Dora: zwei Schichten, die zweite mit 180 Min', r.s === 200 && r.d.arbeitszeit_min === 180 && r.d.gutschrift_min === 5, r.d);
  r = await office('GET', 'zeiten/abschluss?monat=' + monat);
  ok('Office: Monat ohne offene Punkte und ohne Hinweise, kann abgeschlossen werden', r.s === 200 && r.d.stand === 'offen' && r.d.kann && r.d.warum === null
    && !r.d.offen.ende_fehlt.length && !r.d.offen.antraege.length && !r.d.offen.konflikte.length && !r.d.hinweise.length, r.d);

  // Abschluss 1 als Inhaber, gleicher Schlüssel liefert dasselbe Ergebnis
  const k1 = uuid();
  r = await office('POST', 'zeiten/abschluss', { monat, schluessel: k1, hinweise_gesehen: false });
  const a1 = r.d.abschluss || {};
  ok('Office: Monat abgeschlossen, Nummer 1, zwei Personen, Prüfsumme', r.s === 200 && a1.monat === monat && a1.nummer === 1 && a1.personen === 2
    && /^[0-9a-f]{64}$/.test(a1.pruefsumme) && !r.d.wiederholt, r.d);
  r = await office('POST', 'zeiten/abschluss', { monat, schluessel: k1, hinweise_gesehen: false });
  ok('Office: gleicher Schlüssel noch einmal, gleicher Abschluss mit wiederholt', r.s === 200 && gleich(r.d.abschluss, a1) && r.d.wiederholt === true, r.d);
  const bis = D.plusTage(D.berlinTag(Date.parse(a1.am)), 14);

  // Stundenzettel am Handy: genau der eingefrorene Stand, ohne Personalnummer und Löhne
  r = await handyDora('stundenzettel');
  ok('Handy: Doras Stundenzettel zeigt den Monat mit Tagen, Schichten und Summe der Tageswerte', r.s === 200 && gleich(r.d, { ok: true, monate: [{
    monat, abschluss_id: a1.id, nummer: 1, am: a1.am,
    tage: [{ tag: tag(5), bezahlt_h100: 609, schichten: [{ beginn: um(5, '08:00'), ende: um(5, '14:30'), pausen_min: 30, vermerke: [] }] },
      { tag: tag(12), bezahlt_h100: 309, schichten: [{ beginn: um(12, '12:00'), ende: um(12, '15:00'), pausen_min: 0, vermerke: [] }] }],
    summe: { arbeitszeit_min: 540, gutschrift_min: 10, bezahlt_min: 550, bezahlt_h100: 918 }, antwort: null, antrag_bis: bis }] }), r.d);
  ok('iPad: kein Stundenzettel (403 nur_handy)', (await ipad('stundenzettel')).d.fehler === 'nur_handy');

  // „Stimmt so“ von Dora, gleicher Schlüssel noch einmal, zweite Antwort abgelehnt
  const k2 = uuid();
  r = await handyDora('bestaetigen', { schluessel: k2, abschluss_id: a1.id, art: 'stimmt' });
  const doraAm = r.d.antwort && r.d.antwort.am;
  ok('Handy: Dora bestätigt „Stimmt so“', r.s === 200 && r.d.antwort.art === 'stimmt' && !!doraAm && !r.d.wiederholt, r.d);
  r = await handyDora('bestaetigen', { schluessel: k2, abschluss_id: a1.id, art: 'stimmt' });
  ok('Handy: gleicher Schlüssel noch einmal, dieselbe Antwort mit wiederholt', r.s === 200 && r.d.antwort.am === doraAm && r.d.wiederholt === true, r.d);
  r = await handyDora('bestaetigen', { schluessel: uuid(), abschluss_id: a1.id, art: 'stimmt_nicht', text: 'Doch nicht' });
  ok('Handy: zweite Antwort derselben Person 409 schon_geantwortet', r.s === 409 && r.d.fehler === 'schon_geantwortet', r.d);
  // „Stimmt nicht“ von Emil mit zwei Zeilen
  const text = 'Am 6. war ich bis 14 Uhr da.\nDie Pause stimmt.';
  r = await handyEmil('bestaetigen', { schluessel: uuid(), abschluss_id: a1.id, art: 'stimmt_nicht', text });
  const emilAm = r.d.antwort && r.d.antwort.am;
  ok('Handy: Emil meldet „Stimmt nicht“ mit zwei Zeilen', r.s === 200 && r.d.antwort.art === 'stimmt_nicht' && !!emilAm, r.d);
  r = await office('GET', 'zeiten/abschluss?monat=' + monat);
  ok('Office: Monat abgeschlossen mit Doras „stimmt“ und Emils Text samt Zeilenumbruch', r.s === 200 && r.d.stand === 'abgeschlossen' && r.d.warum === 'schon_abgeschlossen'
    && r.d.aktuell.id === a1.id && r.d.aktuell.nummer === 1 && gleich(r.d.personen, [
      { person_id: dora, name: 'Dora E2E', antwort: { art: 'stimmt', am: doraAm, text: null }, uebertragen: false },
      { person_id: emil, name: 'Emil E2E', antwort: { art: 'stimmt_nicht', am: emilAm, text }, uebertragen: false }]), r.d);
  r = await handyDora('stundenzettel');
  ok('Handy: Doras Stundenzettel zeigt ihre Antwort', r.s === 200 && gleich(r.d.monate[0].antwort, { art: 'stimmt', am: doraAm }), r.d.monate);

  // Im abgeschlossenen Monat: Korrektur gesperrt, Antrag geht noch bis antrag_bis, Bestätigen erst nach dem Wiederöffnen
  r = await handyEmil('woche', { montag: D.montagVon(tag(6)) });
  const endeEmil = r.d.tage && r.d.tage.find((t) => t.tag === tag(6)).schichten[0].ende_id;
  r = await office('POST', 'zeiten/korrigieren', { schluessel: uuid(), art: 'uhrzeit', stempel_id: endeEmil, zeit: um(6, '14:00'), grund: 'Emil war länger da' });
  ok('Office: Korrektur im abgeschlossenen Monat 409 monat_zu', r.s === 409 && r.d.fehler === 'monat_zu', r.d);
  r = await handyEmil('antrag', { schluessel: uuid(), art: 'uhrzeit', stempel_id: endeEmil, zeit: um(6, '14:00'), grund: 'Bis 14 Uhr da' });
  const antragEmil = r.d.antrag && r.d.antrag.id;
  ok('Handy: Antrag zu einem Stempel im abgeschlossenen Monat geht (älter als 14 Tage)', r.s === 200 && r.d.antrag.status === 'offen', r.d);
  const k3 = uuid();
  r = await office('POST', 'zeiten/antraege/' + antragEmil, { entscheidung: 'bestaetigt', schluessel: k3 });
  ok('Office: Antrag bestätigen im abgeschlossenen Monat 409 monat_zu', r.s === 409 && r.d.fehler === 'monat_zu', r.d);

  // Wiederöffnen: alte Antworten gelten nicht mehr, der Monat fehlt am Handy bis zum nächsten Abschluss
  r = await office('POST', 'zeiten/wiederoeffnen', { monat, grund: 'Emil meldet eine falsche Endzeit', schluessel: uuid() });
  ok('Office: Monat wieder geöffnet', r.s === 200 && r.d.monat === monat && r.d.id > a1.id, r.d);
  r = await handyEmil('bestaetigen', { schluessel: uuid(), abschluss_id: a1.id, art: 'stimmt' });
  ok('Handy: Antwort auf den alten Abschluss 409 nicht_aktuell', r.s === 409 && r.d.fehler === 'nicht_aktuell', r.d);
  r = await handyDora('stundenzettel');
  ok('Handy: wieder geöffneter Monat fehlt im Stundenzettel', r.s === 200 && gleich(r.d.monate, []), r.d);
  r = await office('POST', 'zeiten/antraege/' + antragEmil, { entscheidung: 'bestaetigt', schluessel: k3 });
  ok('Office: nach dem Wiederöffnen Antrag bestätigt', r.s === 200 && r.d.status === 'bestaetigt', r.d);

  // Abschluss 2: Emils neues Ende mit Vermerk, Sage zeigt den alten Wert, keine Antworten mehr
  r = await office('POST', 'zeiten/abschluss', { monat, schluessel: uuid(), hinweise_gesehen: false });
  const a2 = r.d.abschluss || {};
  ok('Office: zweiter Abschluss mit Nummer 2', r.s === 200 && a2.nummer === 2 && a2.personen === 2 && a2.id > a1.id && a2.pruefsumme !== a1.pruefsumme, r.d);
  r = await handyEmil('stundenzettel');
  ok('Handy: Emils Stundenzettel mit neuem Ende, Vermerk aus dem Antrag und ohne Antwort', r.s === 200 && gleich(r.d.monate, [{
    monat, abschluss_id: a2.id, nummer: 2, am: a2.am,
    tage: [{ tag: tag(6), bezahlt_h100: 509, schichten: [{ beginn: um(6, '09:00'), ende: um(6, '14:00'), pausen_min: 0, vermerke: [{ art: 'korrigiert', grund: 'Antrag: Bis 14 Uhr da' }] }] }],
    summe: { arbeitszeit_min: 300, gutschrift_min: 5, bezahlt_min: 305, bezahlt_h100: 509 }, antwort: null, antrag_bis: D.plusTage(D.berlinTag(Date.parse(a2.am)), 14) }]), r.d.monate);
  r = await office('GET', 'zeiten/sage?monat=' + monat);
  const sEmil = r.d.personen && r.d.personen.find((p) => p.person_id === emil), sDora = r.d.personen && r.d.personen.find((p) => p.person_id === dora);
  ok('Office: Sage zeigt bei Emil den alten Wert 4,09, bei Dora keine Änderung', r.s === 200 && r.d.abschluss.nummer === 2 && sEmil.vorher[tag(6)].bezahlt_h100 === 409
    && sEmil.tage[0].bezahlt_h100 === 509 && gleich(sDora.vorher, {}) && gleich(r.d.fortschritt, { uebertragen: 0, gesamt: 2 }), r.d);
  r = await office('GET', 'zeiten/abschluss?monat=' + monat);
  ok('Office: Verlauf mit zwei Abschlüssen und einer Wiederöffnung, Antworten gelten nicht mehr', r.s === 200 && r.d.verlauf.map((v) => v.art + ':' + v.nummer).join() === 'abgeschlossen:2,geoeffnet:null,abgeschlossen:1'
    && r.d.personen.every((p) => p.antwort === null), r.d);

  // Teil Personal. Der Shop für das Office: SHOP_URL reicht an office-personal.js weiter (gleicher Speicher wie hier im Test)
  const shop = http.createServer(async (anfrage, antwort) => {
    let body = '';
    for await (const teil of anfrage) body += teil;
    const x = await officePersonal.handler({ httpMethod: anfrage.method, headers: { ...anfrage.headers, 'x-nf-client-connection-ip': '127.0.0.1' }, body });
    antwort.writeHead(x.statusCode, x.headers);
    antwort.end(x.body);
  });
  const shopPort = Number(new URL(SHOP).port);
  await new Promise((fertig, fehlt) => shop.once('error', fehlt).listen(shopPort, '127.0.0.1', fertig));
  const dp = (sitzung, action, x = {}) => call(dienstplan, { password: sitzung, action, ...x });
  const ohneLohn = (p) => { if (!p) return p; const { lohn, ...rest } = p; return rest; };
  // Das lokale Office kennt aus früheren Läufen höhere Versionen der Liste; der Shop im Arbeitsspeicher beginnt mit der des Office
  // (die Version steht in den Metadaten der Liste, lib/personal-liste.js)
  r = await office('GET', 'personal');
  const v0 = r.d.version_shop;
  ok('Office: Personal als Inhaber lesen', r.s === 200 && Number.isInteger(v0), r.d);
  await store('dienstplan').setJSON('personal', await store('dienstplan').get('personal', { type: 'json' }), { metadata: { version: v0 } });
  r = await dp(kubi, 'lesen', { woche: D.montagVon(heute) });
  const vorher = r.d.personal || [];
  ok('Dienstplan: Admin liest Liste und Version', r.s === 200 && r.d.version === v0 && vorher.length === 5, r.d);

  // Name im Dienstplan ändern: erscheint im Office, mit Farbe, Login und Rolle
  r = await dp(kubi, 'personal', { personal: vorher.map((p) => (p.id === bea ? { ...p, name: 'Bea Neu E2E' } : p)), version: v0 });
  ok('Dienstplan: Bea umbenannt, neue Version', r.s === 200 && r.d.version === v0 + 1, r.d);
  r = await office('GET', 'personal');
  const imOffice = (id) => ohneLohn((r.d.personen || []).find((p) => p.id === id));
  ok('Office: neuer Name aus dem Dienstplan, Ali mit Farbe, Login und Rolle', r.s === 200 && r.d.version_shop === v0 + 1
    && gleich(imOffice(bea), { id: bea, name: 'Bea Neu E2E', farbe: '#6DBE45', login: null, rolle: null, im_dienstplan: true })
    && gleich(imOffice(ali), { id: ali, name: 'Ali E2E', farbe: '#E85A24', login: 'ali-e2e', rolle: 'staff', im_dienstplan: true }), [imOffice(bea), imOffice(ali)]);
  r = await dp(kubi, 'personal', { personal: vorher, version: v0 });
  ok('Dienstplan: alte Version 409 geaendert mit der aktuellen Liste', r.s === 409 && r.d.error === 'geaendert' && r.d.version === v0 + 1
    && r.d.personal.find((p) => p.id === bea).name === 'Bea Neu E2E', r.d);

  // Farbe im Office ändern: geht signiert an office-personal und erscheint im Dienstplan
  r = await office('POST', 'personal/stammdaten', { version: v0 + 1, person: { id: ali, name: 'Ali E2E', farbe: '#00AA55', login: 'ali-e2e' } });
  ok('Office: Farbe von Ali geändert', r.s === 200 && r.d.person_id === ali && r.d.version === v0 + 2, r.d);
  r = await dp(kubi, 'lesen', { woche: D.montagVon(heute) });
  ok('Dienstplan: neue Farbe und Version aus dem Office', r.s === 200 && r.d.version === v0 + 2
    && gleich(r.d.personal.find((p) => p.id === ali), { id: ali, name: 'Ali E2E', farbe: '#00AA55', login: 'ali-e2e' }), r.d.personal);
  r = await office('POST', 'personal/stammdaten', { version: v0 + 1, person: { id: ali, name: 'Ali E2E', farbe: '#112233', login: 'ali-e2e' } });
  const imPlan = (await store('dienstplan').get('personal', { type: 'json' })).find((p) => p.id === ali);
  ok('Office: alte Version 409 geaendert, der Dienstplan bleibt', r.s === 409 && r.d.fehler === 'geaendert' && r.d.version === v0 + 2 && imPlan.farbe === '#00AA55', r.d);

  // Stundenlohn im Office, Plan in sechs Wochen (ganz nach dem laufenden Monat): Kosten im Dienstplan nur für freigegebene Admins
  r = await office('POST', 'zeiten/lohn', { person_id: ali, ab: heute.slice(0, 7) + '-01', personalnummer: 'E2E', stundenlohn_cent: 1460, minijob: true });
  ok('Office: Stundenlohn 14,60 € mit Minijob für Ali', r.s === 200 && r.d.lohn.stundenlohn_cent === 1460 && r.d.lohn.minijob === 1, r.d);
  const W = D.plusTage(D.montagVon(heute), 42), sa = D.plusTage(W, 5), W2 = D.plusTage(W, 7);
  const planW = { [W]: [{ pid: ali, von: '10:00', bis: '14:00' }], [sa]: [{ pid: ali, von: '18:00', bis: '01:00' }, { pid: bea, von: '11:30', bis: '20:30' }] };
  r = await dp(kubi, 'speichern', { woche: W, schichten: planW });
  const r2 = await dp(kubi, 'speichern', { woche: W2, schichten: { [W2]: [{ pid: ali, von: '10:00', bis: '14:00' }] } });
  ok('Dienstplan: zwei künftige Wochen gespeichert, Soll im Office', r.d.office === 'gesendet' && r2.d.office === 'gesendet', [r.d, r2.d]);
  // Kubi meldet sich hier mit dem Admin-Passwort an, der Shop fragt die Kosten dafür als _admin-passwort. Erst die Freigabe leeren (das
  // lokale Office kennt sie aus früheren Läufen): gesperrt ohne Löhne. Dann gibt der Inhaber den Zugang frei: dieselbe Woche mit Kosten.
  r = await office('POST', 'personal/kosten-sicht', { logins: [] });
  ok('Office: Inhaber nimmt alle Freigaben der Kosten im Dienstplan zurück', r.s === 200 && gleich(r.d.kosten_logins, []), r.d);
  r = await dp(kubi, 'lesen', { woche: W });
  ok('Dienstplan: Admin ohne Freigabe bekommt gesperrt, ohne Löhne und Minijob-Stände', r.s === 200 && r.d.rolle === 'admin' && r.d.version === v0 + 2
    && gleich(r.d.kosten, { montag: W, gesperrt: true, ok: true }), r.d.kosten);
  r = await office('POST', 'personal/kosten-sicht', { logins: ['_admin-passwort'] });
  const frei = await office('GET', 'personal');
  ok('Office: Inhaber gibt den Zugang mit dem Admin-Passwort frei', r.s === 200 && gleich(r.d.kosten_logins, ['_admin-passwort'])
    && gleich(frei.d.kosten_logins, ['_admin-passwort']), [r.d, frei.d.kosten_logins]);
  r = await dp(kubi, 'lesen', { woche: W });
  const k = r.d.kosten || {};
  const wTage = Array.from({ length: 7 }, (_, i) => D.plusTage(W, i));
  const jeTag = (c) => Object.fromEntries(wTage.map((t) => [t, c]));
  const kp = (id) => (k.personen || []).find((p) => p.person_id === id);
  ok('Dienstplan: derselbe Admin bekommt nach der Freigabe die Kosten der Woche vom Office', r.s === 200 && k.ok === true && k.montag === W && k.heute === heute && k.gutschrift_min === 5
    && gleich(k.aufschlag, { minijob: 31, sonst: 21 }) && gleich(kp(ali), { person_id: ali, minijob: true, lohn: jeTag(1460) })
    && gleich(kp(bea), { person_id: bea, minijob: false, lohn: jeTag(null) }), k);
  // Minijob je Monat der Woche: nur Ali; außerhalb der Woche liegt das Soll der Folgewoche, (240 + 5) Min × 14,60 € / 60 = 5962 Cent
  const monate = [...new Set([W.slice(0, 7), sa.slice(0, 7)])];
  ok('Dienstplan: Minijob-Stand je Monat mit dem Soll außerhalb der Woche', gleich((k.monate || []).map((m) => ({ monat: m.monat, personen: m.personen })),
    monate.map((m) => ({ monat: m, personen: [{ person_id: ali, bezahlt_vor_heute_cent: 0, soll_ab_heute_ausserhalb_cent: W2.startsWith(m) ? 5962 : 0 }] }))), k.monate);
  // Wie die Seite rechnet: 10 bis 14 Uhr 7810 Cent (78 €), 18 bis 1 Uhr über Mitternacht 13548 Cent, Bea ohne Lohn
  const plan = r.d.schichten || {};
  ok('dienstplan-kosten.js: Schichten, Woche und Person mit den Daten des Office', KO.schichtCent(k, W, plan[W][0]) === 7810 && KO.schichtCent(k, sa, plan[sa][0]) === 13548
    && KO.schichtCent(k, sa, plan[sa][1]) === null && gleich(KO.wocheCent(k, plan), { cent: 21358, unvollstaendig: true })
    && gleich(KO.personWocheCent(k, plan, ali), { cent: 21358, unvollstaendig: false }) && KO.euro(7810) === '78\u00a0€', plan);
  const browser = (m) => Math.round(((W.startsWith(m) ? 245 : 0) + (sa.startsWith(m) ? 425 : 0)) * 1460 / 60);
  ok('dienstplan-kosten.js: Minijob-Stand mit dem Plan auf dem Bildschirm', gleich(KO.minijobStand(k, plan), monate.map((m) => ({ person_id: ali, monat: m,
    cent: (W2.startsWith(m) ? 5962 : 0) + browser(m), grenze_cent: k.monate.find((x) => x.monat === m).grenze_cent, stufe: 'ok' }))), KO.minijobStand(k, plan));
  r = await dp(aliSitzung, 'lesen', { woche: W });
  ok('Dienstplan: Team liest ohne Kosten, Version und Logins', r.s === 200 && r.d.rolle === 'staff' && !('kosten' in r.d) && !('version' in r.d) && !('logins' in r.d)
    && r.d.personal.every((p) => !('login' in p)), r.d);

  // Office erreicht den Shop nicht: 502 shop_weg, nichts geändert
  shop.closeAllConnections();
  await new Promise((fertig) => shop.close(fertig));
  r = await office('POST', 'personal/stammdaten', { version: v0 + 2, person: { id: ali, name: 'Ali E2E', farbe: '#112233', login: 'ali-e2e' } });
  const danach = await office('GET', 'personal');
  ok('Office ohne Shop: 502 shop_weg, Version und Farbe unverändert', r.s === 502 && r.d.fehler === 'shop_weg' && danach.d.version_shop === v0 + 2
    && danach.d.personen.find((p) => p.id === ali).farbe === '#00AA55', r.d);

  // Office lehnt eine falsche Signatur ab (direkt am Office, ohne Spur)
  const koerper = JSON.stringify({ v: 1, aktion: 'stand', heute, personen: [{ id: bea, name: 'Bea E2E' }] });
  const falsch = signieren(koerper, 'falsches-geheimnis-falsches-geheimnis-0000');
  const fr = await fetch(OFFICE + '/api/zeit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gnc-zeit': falsch.zeit, 'x-gnc-signatur': falsch.signatur }, body: koerper });
  ok('Office: falsche Signatur 401', fr.status === 401, fr.status);
  const gut = signieren(koerper, GEHEIMNIS);
  const gr = await fetch(OFFICE + '/api/zeit', { method: 'POST', headers: { 'content-type': 'application/json', 'x-gnc-zeit': gut.zeit, 'x-gnc-signatur': gut.signatur }, body: koerper });
  ok('Office: richtige Signatur 200', gr.status === 200, gr.status);

  // Shop mit falschem Geheimnis: 503, das iPad behält den Stempel
  process.env.OFFICE_ZEIT_SECRET = 'falsches-geheimnis-falsches-geheimnis-0000';
  r = await ipad('stempeln', { person_id: cem, art: 'beginn', schluessel: uuid(), zeit: vor(0) });
  ok('Shop mit falschem Geheimnis: 503 office_weg', r.s === 503 && r.d.fehler === 'office_weg', r.d);
  process.env.OFFICE_ZEIT_SECRET = GEHEIMNIS;

  process.env.OFFICE_URL = 'http://localhost:9';
  r = await ipad('stempeln', { person_id: cem, art: 'beginn', schluessel: uuid(), zeit: vor(0) });
  ok('Office weg: 503 office_weg, das iPad behält den Stempel', r.s === 503 && r.d.fehler === 'office_weg', r.d);
  r = await dp(kubi, 'lesen', { woche: W });
  ok('Office weg: Dienstplan liest ohne Kosten (die Seite zeigt „Kosten gerade nicht verfügbar“)', r.s === 200 && r.d.rolle === 'admin' && !('kosten' in r.d)
    && r.d.version === v0 + 2, r.d);
  process.env.OFFICE_URL = OFFICE;

  // iPad entkoppeln: danach 401
  const liste = await call(geraetFn, { action: 'list', password: kubi });
  const dev = (liste.d.devices || []).find((x) => x.zweck === 'stempeluhr');
  const rv = await call(geraetFn, { action: 'revoke', password: kubi, id: dev && dev.id });
  ok('iPad entkoppelt', rv.s === 200, rv.d);
  r = await ipad('stand');
  ok('Entkoppeltes iPad: 401', r.s === 401 && r.d.fehler === 'unauthorized', r.d);

  console.log('\n' + (fehler ? fehler + ' von ' + n + ' Prüfungen fehlgeschlagen' : 'Alle ' + n + ' Prüfungen grün'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Absturz:', e && e.stack); process.exit(1); });
