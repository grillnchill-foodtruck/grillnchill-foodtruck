#!/usr/bin/env node
/**
 * werkzeug/office-plan-test.js
 * Soll-Schichten aus dem Dienstplan ans GNC Office (Zeiterfassung 4b-1): Plan bauen, sofort senden, vormerken wenn das Office
 * weg ist, stündlich nachsenden, Startwochen einmalig, abgelehnte Woche nicht wiederholen, Dienstplan „speichern“ schickt mit.
 * Teil 4b-2: Startlauf mit lauter Ablehnungen gilt als erledigt, Speichern wartet höchstens 1,5 Sekunden aufs Office.
 *   node werkzeug/office-plan-test.js
 */
const Module = require('module');
const path = require('path');
const crypto = require('crypto');

const F = path.join(__dirname, '..', 'netlify', 'functions');
const daten = new Map();
const store = (name) => ({
  async get(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async setJSON(k, v) { daten.set(name + '|' + k, JSON.stringify(v)); },
  async set(k, v) { daten.set(name + '|' + k, String(v)); },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
const G = 'office-zeit-testgeheimnis-0123456789-abcdef';
Object.assign(process.env, { ADMIN_PASSWORD: 'kubi-test-passwort', OFFICE_URL: 'https://office.test', OFFICE_ZEIT_SECRET: G });
delete process.env.ZWEI_FAKTOR;
delete process.env.NETLIFY_BLOBS_SITE_ID;
console.error = () => {};

// Office im Test: prüft die Signatur, merkt sich jede Anfrage
const anfragen = [];
let antwort = () => ({ status: 200, body: { ok: true } });
global.fetch = async (url, o) => {
  const sigOk = crypto.createHmac('sha256', G).update(o.headers['x-gnc-zeit'] + '.' + o.body).digest('base64url') === o.headers['x-gnc-signatur'];
  const d = JSON.parse(o.body);
  anfragen.push({ url, d, sigOk });
  const a = antwort(d);
  if (a.wirft) throw new Error('getaddrinfo ENOTFOUND office.test');
  // Office antwortet nie: erst das Zeitlimit (AbortSignal) beendet die Anfrage. Der Timer hält Node so lange wach
  // (AbortSignal.timeout allein hält den Prozess nicht am Leben).
  if (a.haengt) return new Promise((_, nein) => { const wach = setTimeout(() => {}, 10000); o.signal.addEventListener('abort', () => { clearTimeout(wach); nein(o.signal.reason); }); });
  return { ok: a.status < 400, status: a.status, json: async () => a.body };
};

const zf = require(F + '/lib/zweifaktor.js');
const team = require(F + '/team.js');
const dienstplan = require(F + '/dienstplan.js');
const P = require(F + '/lib/office-plan.js');
const D = require(F + '/lib/zeit-dienst.js');

let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info))); };
let ip = 1;
const call = async (h, body) => {
  const r = await h.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.4.0.' + (ip++ % 250) }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d };
};
const code = (geheim) => zf.hotp(zf.base32lesen(geheim), zf.schrittVon(Date.now()));
async function sitzung(pw) {
  let r = await call(team, { action: 'anmelden', password: pw });
  r = await call(team, { action: 'anmelden', password: pw, einrichtung: r.d.einrichtung, code: code(r.d.geheim) });
  return r.d.token;
}
const offen = () => [...daten.keys()].filter((k) => k.startsWith('office-lauf|plan-offen:')).map((k) => k.slice('office-lauf|plan-offen:'.length)).sort();

(async () => {
  const personal = [{ id: 'p-ali', name: 'Ali' }, { id: 'p-bea', name: 'Bea' }];
  const plan = { schichten: { '2027-01-05': [{ pid: 'p-ali', von: '12:00', bis: '20:30', notiz: '' }, { pid: 'p-weg', von: '12:00', bis: '20:30' }],
    '2027-01-08': [{ pid: 'p-bea', von: '18:00', bis: '01:30' }, { pid: 'p-bea', von: '24:00', bis: '26:00' }], '2027-01-12': [{ pid: 'p-ali', von: '10:00', bis: '18:00' }] } };
  const w = P.planFuer('2027-01-04', personal, plan);
  ok('Plan: nur Schichten der Woche, mit bekannter Person und gültiger Zeit; Personen genau dazu',
    JSON.stringify(w) === JSON.stringify({ montag: '2027-01-04', personen: [{ id: 'p-ali', name: 'Ali' }, { id: 'p-bea', name: 'Bea' }],
      schichten: [{ person_id: 'p-ali', tag: '2027-01-05', von: '12:00', bis: '20:30' }, { person_id: 'p-bea', tag: '2027-01-08', von: '18:00', bis: '01:30' }] }), w);
  ok('Plan einer leeren Woche: leere Listen (das Office leert die Woche)', JSON.stringify(P.planFuer('2027-01-18', personal, { schichten: {} })) === '{"montag":"2027-01-18","personen":[],"schichten":[]}');
  const kaputt = P.planFuer('2027-01-04', personal, { schichten: { '2027-01-05': [{ pid: 'p-ali', von: ['12:00'], bis: '20:30' }, { pid: 'p-ali', von: '12:00', bis: ['20:30'] },
    { pid: 'p-bea', von: '10:00', bis: '18:00' }] } });
  ok('Plan: von und bis nur als Text (ein Array besteht den Vergleich, das Office antwortete mit 500)',
    JSON.stringify(kaputt.schichten) === '[{"person_id":"p-bea","tag":"2027-01-05","von":"10:00","bis":"18:00"}]', kaputt);

  /* ---- Sofort senden oder vormerken ---- */
  let e = await P.nachSpeichern('2027-01-04', { personal, plan });
  let a = anfragen[anfragen.length - 1];
  ok('Nach dem Speichern: aktion plan, signiert, Woche gesendet', e === 'gesendet' && a.d.aktion === 'plan' && a.d.v === 1 && a.sigOk && a.d.schichten.length === 2 && !offen().length);
  antwort = () => ({ wirft: true });
  e = await P.nachSpeichern('2027-01-11', { personal, plan });
  ok('Office weg: Woche vorgemerkt', e === 'vorgemerkt' && offen().join() === '2027-01-11');
  antwort = () => ({ status: 400, body: { ok: false, fehler: 'schicht' } });
  e = await P.nachSpeichern('2027-01-11', { personal, plan });
  ok('Office lehnt ab: nicht wiederholen, alter Vermerk der Woche weg', e === 'abgelehnt' && !offen().length);
  antwort = () => ({ status: 400, body: { ok: false, fehler: 'aktion' } });
  e = await P.nachSpeichern('2027-01-11', { personal, plan });
  ok('Office ohne Teil 4b-1 (400 aktion): Woche vorgemerkt, nicht verworfen', e === 'vorgemerkt' && offen().join() === '2027-01-11', e);

  /* ---- Stündlich nachsenden ---- */
  daten.set('dienstplan|personal', JSON.stringify(personal));
  daten.set('dienstplan|w:2027-01-04', JSON.stringify(plan));
  // Erster Lauf, aber das Office ist noch das alte (Shop zuerst ausgeliefert): nichts verworfen, kein plan-start
  antwort = () => ({ status: 400, body: { ok: false, fehler: 'aktion' } });
  let vorher = anfragen.length;
  let r = await P.nachsenden({ heute: '2027-01-06' });
  ok('Erster Lauf gegen ein Office ohne 4b-1: ein Versuch, alle fünf Startwochen bleiben, plan-start noch nicht gesetzt',
    anfragen.length - vorher === 1 && r.gesendet === 0 && offen().join() === '2027-01-04,2027-01-11,2027-01-18,2027-01-25,2027-02-01' && !daten.get('office-lauf|plan-start'), r);
  // Erst eine Woche kommt an, dann ist das Office weg: plan-start steht, die übrigen Wochen bleiben vorgemerkt
  let zahl = 0;
  antwort = () => (zahl++ ? { wirft: true } : { status: 200, body: { ok: true } });
  r = await P.nachsenden({ heute: '2027-01-06' });
  ok('plan-start erst, wenn mindestens eine Woche gesendet ist', r.gesendet === 1 && !!daten.get('office-lauf|plan-start') && offen().join() === '2027-01-11,2027-01-18,2027-01-25,2027-02-01', r);
  daten.delete('office-lauf|plan-start');
  antwort = () => ({ status: 200, body: { ok: true } });
  vorher = anfragen.length;
  r = await P.nachsenden({ heute: '2027-01-06' });
  const gesendet = anfragen.slice(vorher).map((x) => x.d.montag);
  ok('Erster Lauf: aktuelle Woche und die vier folgenden, älteste zuerst', gesendet.join() === '2027-01-04,2027-01-11,2027-01-18,2027-01-25,2027-02-01' && r.gesendet === 5 && r.offen === 0, gesendet);
  ok('Startwochen nur einmal', !!daten.get('office-lauf|plan-start') && (await P.nachsenden({ heute: '2027-01-06' })).gesendet === 0);
  // Kleinbefund 3 aus 4b-1: Lehnt das Office im Startlauf jede Woche ab (4xx), ist der Start trotzdem erledigt
  daten.delete('office-lauf|plan-start');
  antwort = () => ({ status: 400, body: { ok: false, fehler: 'schicht' } });
  vorher = anfragen.length;
  r = await P.nachsenden({ heute: '2027-01-06' });
  ok('Startlauf mit fünf Ablehnungen (4xx): plan-start gesetzt, keine Woche bleibt vorgemerkt',
    anfragen.length - vorher === 5 && r.gesendet === 0 && r.offen === 0 && !offen().length && !!daten.get('office-lauf|plan-start'), r);
  vorher = anfragen.length;
  r = await P.nachsenden({ heute: '2027-01-06' });
  ok('Nächster Lauf nach den Ablehnungen: keine Wiederholung der Startwochen', anfragen.length === vorher && r.gesendet === 0 && r.offen === 0, r);
  antwort = () => ({ wirft: true });
  await P.nachSpeichern('2027-01-04', { personal, plan });
  await P.nachSpeichern('2027-01-11', { personal, plan });
  r = await P.nachsenden({ heute: '2027-01-06' });
  ok('Office weiter weg: Lauf bricht nach dem ersten Versuch ab, beide Wochen bleiben', r.gesendet === 0 && offen().join() === '2027-01-04,2027-01-11', r);
  antwort = () => ({ status: 200, body: { ok: true } });
  r = await P.nachsenden({ heute: '2027-01-06' });
  ok('Office wieder da: beide nachgesendet, Vermerke weg', r.gesendet === 2 && !offen().length, r);
  ok('Nachgesendet wird der aktuelle Plan aus dem Dienstplan', anfragen[anfragen.length - 2].d.schichten.length === 2);

  /* ---- Dienstplan „speichern“ ---- */
  const kubi = await sitzung('kubi-test-passwort');
  let s = await call(dienstplan, { password: kubi, action: 'speichern', woche: '2027-01-04', schichten: { '2027-01-05': [{ pid: 'p-ali', von: '11:00', bis: '19:00' }] } });
  a = anfragen[anfragen.length - 1];
  ok('Dienstplan speichern: Woche geht ans Office (office gesendet)', s.s === 200 && s.d.office === 'gesendet' && a.d.aktion === 'plan' && a.d.schichten[0].von === '11:00', s.d);
  antwort = () => ({ wirft: true });
  s = await call(dienstplan, { password: kubi, action: 'speichern', woche: '2027-01-04', schichten: {} });
  ok('Dienstplan speichern, Office weg: trotzdem gespeichert, Woche vorgemerkt', s.s === 200 && s.d.office === 'vorgemerkt' && offen().join() === '2027-01-04'
    && JSON.parse(daten.get('dienstplan|w:2027-01-04')).schichten && Object.keys(JSON.parse(daten.get('dienstplan|w:2027-01-04')).schichten).length === 0);
  // Kleinbefund 2 aus 4b-1: Kubi wartet beim Speichern höchstens 1,5 Sekunden, danach ist die Woche vorgemerkt
  antwort = () => ({ haengt: true });
  const t0 = Date.now();
  s = await call(dienstplan, { password: kubi, action: 'speichern', woche: '2027-01-11', schichten: {} });
  const dauer = Date.now() - t0;
  ok('Dienstplan speichern, Office antwortet nicht: nach 1,5 Sekunden vorgemerkt', s.s === 200 && s.d.office === 'vorgemerkt' && dauer >= 1400 && dauer < 2500
    && offen().join() === '2027-01-04,2027-01-11', { dauer, office: s.d.office, offen: offen() });
  ok('Zeitlimits: Speichern 1500 ms, stündlicher Lauf 4000 ms', P.SPEICHERN_MS === 1500 && P.ZEITLIMIT_MS === 4000);
  ok('Jede Anfrage ans Office ist signiert', anfragen.every((x) => x.sigOk));

  console.log('\n' + (fehler ? '❌ ' + fehler + ' von ' + n + ' Prüfungen fehlgeschlagen' : '✅ Alle ' + n + ' Prüfungen grün'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Absturz:', e && e.stack); process.exit(1); });
