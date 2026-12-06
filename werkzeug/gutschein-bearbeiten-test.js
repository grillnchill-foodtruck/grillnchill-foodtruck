#!/usr/bin/env node
/**
 * werkzeug/gutschein-bearbeiten-test.js
 * ----------------------------------------------------------------------------
 * Aktionscodes anlegen und bearbeiten (vouchers-admin.js, lib/gutschein-felder.js):
 *
 *   node werkzeug/gutschein-bearbeiten-test.js
 *
 * Fährt die ECHTEN Handler gegen einen Blob-Speicher im Arbeitsspeicher, der
 * wie @netlify/blobs mit ETag bedingt schreibt (onlyIfMatch, onlyIfNew).
 * Über vorSchreiben lässt sich zwischen Lesen und Schreiben eine Einlösung
 * einschieben. Nichts verlässt den Rechner: fetch ist abgefangen.
 * Spec: docs/superpowers/specs/2026-12-06-gutschein-bearbeiten-design.md
 * ----------------------------------------------------------------------------
 */
const path = require('path');
const Module = require('module');
const assert = require('assert');

/* ---- Speicher mit ETag ---------------------------------------------------- */
const daten = new Map();   // "store|key" -> { v, etag }
let etagNr = 0;
let vorSchreiben = null;   // async (store, key, optionen): läuft in setJSON vor der Bedingung
const ablage = (name) => ({
  async get(k, o) {
    const e = daten.get(name + '|' + k);
    if (!e) return null;
    return o && o.type === 'json' ? JSON.parse(e.v) : e.v;
  },
  async getWithMetadata(k, o) {
    const e = daten.get(name + '|' + k);
    if (!e) return null;
    return { data: o && o.type === 'json' ? JSON.parse(e.v) : e.v, etag: e.etag, metadata: {} };
  },
  async setJSON(k, v, o) {
    if (vorSchreiben) await vorSchreiben(name, k, o || {});
    const id = name + '|' + k;
    const e = daten.get(id);
    if (o && o.onlyIfNew && e) return { modified: false };
    if (o && o.onlyIfMatch && (!e || e.etag !== o.onlyIfMatch)) return { modified: false };
    const etag = '"e' + (++etagNr) + '"';
    daten.set(id, { v: JSON.stringify(v), etag });
    return { modified: true, etag };
  },
  async set(k, v) { daten.set(name + '|' + k, { v: String(v), etag: '"e' + (++etagNr) + '"' }); return { modified: true }; },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) {
    return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) };
  },
});
const lies = (name, k) => { const e = daten.get(name + '|' + k); return e ? JSON.parse(e.v) : null; };
const lege = (name, k, v) => daten.set(name + '|' + k, { v: JSON.stringify(v), etag: '"e' + (++etagNr) + '"' });
const schluessel = (name, prefix) => [...daten.keys()].filter((k) => k.startsWith(name + '|' + prefix)).map((k) => k.slice(name.length + 1));

const originalLoad = Module._load;
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  return originalLoad.call(this, anfrage, ...rest);
};
Object.assign(process.env, { ADMIN_PASSWORD: 'kubi-test-passwort', ZWEI_FAKTOR: 'aus' });
delete process.env.NETLIFY_BLOBS_SITE_ID;
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TEST_ORDER_CODE;
global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });
const leiseLog = console.log;
console.error = () => {};
console.warn = () => {};

const F = path.join(__dirname, '..', 'netlify', 'functions');
const felder = require(F + '/lib/gutschein-felder.js');
const admin = require(F + '/vouchers-admin.js').handler;

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; leiseLog('  ' + (b ? '✅' : '❌') + ' ' + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info).slice(0, 400))); };
const gleich = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };
let ipNr = 1;
async function rufe(body, pw) {
  const r = await admin({
    httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.7.0.' + (ipNr++ % 250) },
    body: JSON.stringify({ password: pw === undefined ? 'kubi-test-passwort' : pw, ...body }), queryStringParameters: {},
  });
  return { s: r.statusCode, d: JSON.parse(r.body) };
}

/* Die Prüfung, wie sie bis 749c5b7 in create stand (Zeile für Zeile übernommen).
   felderAus muss für jede Eingabe dasselbe liefern. */
function bisherigePruefung(inV) {
  const type = inV.type === 'percent' ? 'percent' : 'fixed';
  const value = Math.round((parseFloat(inV.value) || 0) * 100) / 100;
  if (type === 'percent' && (value < 1 || value > 100)) return { error: 'bad_value', hint: 'Prozent: 1–100' };
  if (type === 'fixed' && (value < 0.5 || value > 200)) return { error: 'bad_value', hint: 'Betrag: 0,50–200 €' };
  const v = {
    type,
    value,
    maxDiscount: type === 'percent' ? Math.max(0, Math.round((parseFloat(inV.maxDiscount) || 0) * 100) / 100) : 0,
    minOrder: Math.max(0, Math.round((parseFloat(inV.minOrder) || 0) * 100) / 100),
    validFrom: inV.validFrom ? String(inV.validFrom).slice(0, 10) : null,
    validUntil: inV.validUntil ? String(inV.validUntil).slice(0, 10) : null,
    maxUses: Math.max(0, parseInt(inV.maxUses, 10) || 0),
    oncePerCustomer: !!inV.oncePerCustomer,
    maxPerCustomer: Math.min(50, Math.max(0, parseInt(inV.maxPerCustomer, 10) || 0)),
    combinable: !!inV.combinable,
    mode: ['pickup', 'delivery'].includes(inV.mode) ? inV.mode : 'any',
    appOnly: !!inV.appOnly,
    note: String(inV.note || '').slice(0, 120),
  };
  if (v.validFrom && v.validUntil && v.validFrom > v.validUntil) {
    return { error: 'bad_dates', hint: '„Gültig bis" liegt vor „Gültig ab"' };
  }
  return v;
}

(async () => {
  leiseLog('\nAktionscodes bearbeiten\n');

  /* 1. felderAus: dieselbe Prüfung wie bisher in create */
  const faelle = [
    {}, { type: 'percent' }, { value: '5' }, { value: 0.49 }, { value: 0.5 }, { value: 200 }, { value: 200.01 }, { value: '4,5' },
    { type: 'percent', value: 0.99 }, { type: 'percent', value: 1 }, { type: 'percent', value: 100 }, { type: 'percent', value: 100.5 },
    { type: 'percent', value: 15, maxDiscount: '7.555' }, { type: 'percent', value: 15, maxDiscount: -3 }, { type: 'fixed', value: 5, maxDiscount: 9 },
    { type: 'quatsch', value: 3, minOrder: '19.999' }, { value: 5, minOrder: -1 },
    { value: 5, validFrom: '2026-12-24T10:00:00Z', validUntil: '2026-12-31' }, { value: 5, validFrom: '2026-12-31', validUntil: '2026-12-24' },
    { value: 5, validFrom: '2026-12-24', validUntil: '2026-12-24' }, { value: 5, validFrom: '', validUntil: null },
    { value: 5, maxUses: '7' }, { value: 5, maxUses: -2 }, { value: 5, maxUses: 'viele' },
    { value: 5, maxPerCustomer: 99 }, { value: 5, maxPerCustomer: -1 }, { value: 5, maxPerCustomer: '3', oncePerCustomer: 1 },
    { value: 5, mode: 'pickup' }, { value: 5, mode: 'delivery' }, { value: 5, mode: 'drohne' },
    { value: 5, appOnly: 'ja', combinable: 0 }, { value: 5, note: 'x'.repeat(130) }, { value: 5, note: null },
  ];
  const abweichend = faelle.filter((e) => !gleich(felder.felderAus(e), bisherigePruefung(e)));
  ok('felderAus: ' + faelle.length + ' Eingaben ergeben dasselbe wie die bisherige Prüfung in create', abweichend.length === 0, abweichend);
  ok('felderAus: Prozent 0,99 abgewiesen, Hinweis wie bisher', gleich(felder.felderAus({ type: 'percent', value: 0.99 }), { error: 'bad_value', hint: 'Prozent: 1–100' }));
  ok('felderAus: Betrag 200,01 abgewiesen, Hinweis wie bisher', gleich(felder.felderAus({ value: 200.01 }), { error: 'bad_value', hint: 'Betrag: 0,50–200 €' }));
  ok('felderAus: Ende vor Start abgewiesen (bad_dates)', felder.felderAus({ value: 5, validFrom: '2026-12-31', validUntil: '2026-12-24' }).error === 'bad_dates');
  const fa = felder.felderAus({ type: 'percent', value: 15, maxDiscount: 8, maxUses: '7', maxPerCustomer: 99, note: 'x'.repeat(130), code: 'NEU', uses: 5, active: false });
  ok('felderAus: Limits begrenzt, Notiz 120 Zeichen, Code, Zähler und Schalter bleiben draußen',
    fa.maxUses === 7 && fa.maxPerCustomer === 50 && fa.note.length === 120 && !('code' in fa) && !('uses' in fa) && !('active' in fa), fa);
  ok('felderAus: ohne Eingabe gilt der kleinste Fehler (Betrag fehlt)', felder.felderAus(undefined).error === 'bad_value');

  /* 2. create nutzt felderAus: gleiche Fehler, gleiche Felder */
  let r = await rufe({ action: 'create', voucher: { code: 'neu10', type: 'percent', value: 150 } });
  ok('create: Prozent über 100 abgewiesen, Hinweis wie bisher', r.s === 400 && r.d.error === 'bad_value' && r.d.hint === 'Prozent: 1–100' && !lies('vouchers', 'c:NEU10'), r);
  r = await rufe({ action: 'create', voucher: { code: 'neu10', value: 5, validFrom: '2026-12-31', validUntil: '2026-12-01' } });
  ok('create: Ende vor Start abgewiesen, nichts geschrieben', r.s === 400 && r.d.error === 'bad_dates' && !lies('vouchers', 'c:NEU10'), r);
  const eingabe = { code: 'neu10', type: 'percent', value: 10, maxDiscount: 6, minOrder: 15, validFrom: '2026-12-01', validUntil: '2026-12-31',
    maxUses: 50, maxPerCustomer: 2, combinable: true, mode: 'pickup', appOnly: true, note: 'Flyer Uni' };
  r = await rufe({ action: 'create', voucher: eingabe });
  const neu10 = lies('vouchers', 'c:NEU10');
  const { code: _c, active: _a, createdAt: _ca, createdBy: _cb, uses: _u, usedBy: _ub, ...gespeichert } = neu10 || {};
  ok('create: gespeicherte Felder sind genau felderAus der Eingabe', r.s === 200 && gleich(gespeichert, felder.felderAus(eingabe)), neu10);
  ok('create: Code, aktiv, Zähler und Anlage wie bisher', neu10 && neu10.code === 'NEU10' && neu10.active === true && neu10.uses === 0
    && gleich(neu10.usedBy, {}) && neu10.createdBy === 'Kubi' && !!neu10.createdAt, neu10);

  leiseLog('\n' + (n - fehler) + ' von ' + n + (fehler ? ', ' + fehler + ' FEHLER' : ' grün'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { leiseLog('Absturz:', e); process.exit(1); });
