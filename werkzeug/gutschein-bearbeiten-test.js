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
let ohneEtag = false;      // true: getWithMetadata liefert keinen ETag (wie ein lokaler Speicher)
const ablage = (name) => ({
  async get(k, o) {
    const e = daten.get(name + '|' + k);
    if (!e) return null;
    return o && o.type === 'json' ? JSON.parse(e.v) : e.v;
  },
  async getWithMetadata(k, o) {
    const e = daten.get(name + '|' + k);
    if (!e) return null;
    return { data: o && o.type === 'json' ? JSON.parse(e.v) : e.v, etag: ohneEtag ? undefined : e.etag, metadata: {} };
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
const pruefen = require(F + '/voucher-check.js').handler;
const sha = (x) => require('crypto').createHash('sha256').update(x).digest('hex');

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; leiseLog('  ' + (b ? '✅' : '❌') + ' ' + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info).slice(0, 400))); };
const gleich = (a, b) => { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } };
let ipNr = 1;
async function imShop(code, app) {
  const r = await pruefen({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.8.0.' + (ipNr++ % 250) }, body: JSON.stringify({ code, app: !!app }), queryStringParameters: {} });
  return JSON.parse(r.body);
}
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

/* Tage ab heute (Berlin) als JJJJ-MM-TT */
const tag = (plus) => { const d = new Date(Date.parse(felder.heuteBerlin() + 'T12:00:00Z') + plus * 864e5); return d.toISOString().slice(0, 10); };
const ttmmjjjj = (d) => d.split('-').reverse().join('.');
const protokoll = () => schluessel('audit', 'a:').map((k) => lies('audit', k).detail);   // in der Reihenfolge des Schreibens
const etag = (k) => (daten.get('vouchers|' + k) || {}).etag;
/* Felder wie das Blatt im Admin-Tool sie schickt (alles vorausgefüllt), mit Änderungen */
const ausBlatt = (v, aend) => ({
  type: v.type, value: v.value, maxDiscount: v.maxDiscount || 0, minOrder: v.minOrder || 0, validFrom: v.validFrom || null, validUntil: v.validUntil || null,
  maxUses: v.maxUses || 0, maxPerCustomer: v.maxPerCustomer > 0 ? v.maxPerCustomer : (v.oncePerCustomer ? 1 : 0),
  oncePerCustomer: (v.maxPerCustomer > 0 ? v.maxPerCustomer : (v.oncePerCustomer ? 1 : 0)) === 1,
  combinable: !!v.combinable, mode: v.mode || 'any', appOnly: !!v.appOnly, note: v.note || '', ...aend,
});
/* UNI15 wie im Speicher: seit 31.10.2026 abgelaufen, nur in der App, 42 Einlösungen von 2 Kunden */
const UNI15 = () => ({
  code: 'UNI15', type: 'percent', value: 15, maxDiscount: 0, minOrder: 10, validFrom: '2026-10-01', validUntil: '2026-10-31',
  maxUses: 0, oncePerCustomer: true, maxPerCustomer: 1, combinable: false, mode: 'any', appOnly: true, active: true,
  note: 'Uni-Aktion Herbst', createdAt: '2026-09-28T10:00:00.000Z', createdBy: 'Lena', uses: 42,
  usedBy: { [sha('a@example.org')]: 1, [sha('b@example.org')]: 1 }, lastRedeemedAt: '2026-10-31T18:00:00.000Z', redeemedVia: 'checkout',
});

(async () => {
  leiseLog('\nAktionscodes bearbeiten\n');

  /* 1. felderAus: dieselbe Prüfung wie bisher in create */
  const faelle = [
    {}, { type: 'percent' }, { value: '5' }, { value: 0.49 }, { value: 0.5 }, { value: 200 }, { value: 200.01 }, { value: '4,5' },
    { type: 'percent', value: 0.99 }, { type: 'percent', value: 1 }, { type: 'percent', value: 100 }, { type: 'percent', value: 100.5 },
    { type: 'percent', value: 15, maxDiscount: '7.555' }, { type: 'percent', value: 15, maxDiscount: -3 }, { type: 'fixed', value: 5, maxDiscount: 9 },
    { type: 'quatsch', value: 3, minOrder: '19.999' }, { value: 5, minOrder: -1 },
    { value: 5, validFrom: '2026-12-24', validUntil: '2026-12-31' }, { value: 5, validFrom: '2026-12-31', validUntil: '2026-12-24' },
    { value: 5, validFrom: '2026-12-24', validUntil: '2026-12-24' }, { value: 5, validFrom: '', validUntil: null },
    { value: 5, maxUses: '7' }, { value: 5, maxUses: -2 }, { value: 5, maxUses: 'viele' },
    { value: 5, maxPerCustomer: 99 }, { value: 5, maxPerCustomer: -1 }, { value: 5, maxPerCustomer: '3', oncePerCustomer: 1 },
    { value: 5, mode: 'pickup' }, { value: 5, mode: 'delivery' }, { value: 5, mode: 'drohne' },
    { value: 5, appOnly: 'ja', combinable: 0 }, { value: 5, note: 'x'.repeat(130) }, { value: 5, note: null },
  ];
  const abweichend = faelle.filter((e) => !gleich(felder.felderAus(e), bisherigePruefung(e)));
  ok('felderAus: ' + faelle.length + ' Eingaben ergeben dasselbe wie die bisherige Prüfung in create', abweichend.length === 0, abweichend);
  const schlecht = ['31.12.2026', '2026-02-30', '2026-13-01', '2026-12-24T10:00:00Z', '2026-1-5', 'morgen', ' 2026-12-24', 20261224];
  const schlechtOk = schlecht.every((d) => ['validFrom', 'validUntil'].every((f) => {
    const x = felder.felderAus({ value: 5, [f]: d });
    return x.error === 'bad_dates' && x.hint === 'Datum bitte als JJJJ-MM-TT.';
  }));
  ok('felderAus: schlecht geformte Daten (' + schlecht.length + ' Fälle, Ab und Bis) abgewiesen mit bad_dates', schlechtOk);
  ok('felderAus: 29.02.2028 (Schaltjahr) gilt, 29.02.2027 nicht',
    !felder.felderAus({ value: 5, validUntil: '2028-02-29' }).error && felder.felderAus({ value: 5, validUntil: '2027-02-29' }).error === 'bad_dates');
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
  for (const d of ['31.12.2026', '2026-02-30']) {
    r = await rufe({ action: 'create', voucher: { code: 'neu11', value: 5, validUntil: d } });
    ok('create: Datum ' + d + ' abgewiesen (bad_dates), nichts geschrieben', r.s === 400 && r.d.error === 'bad_dates' && r.d.hint === 'Datum bitte als JJJJ-MM-TT.' && !lies('vouchers', 'c:NEU11'), r);
  }
  const eingabe = { code: 'neu10', type: 'percent', value: 10, maxDiscount: 6, minOrder: 15, validFrom: '2026-12-01', validUntil: '2026-12-31',
    maxUses: 50, maxPerCustomer: 2, combinable: true, mode: 'pickup', appOnly: true, note: 'Flyer Uni' };
  r = await rufe({ action: 'create', voucher: eingabe });
  const neu10 = lies('vouchers', 'c:NEU10');
  const { code: _c, active: _a, createdAt: _ca, createdBy: _cb, uses: _u, usedBy: _ub, ...gespeichert } = neu10 || {};
  ok('create: gespeicherte Felder sind genau felderAus der Eingabe', r.s === 200 && gleich(gespeichert, felder.felderAus(eingabe)), neu10);
  ok('create: Code, aktiv, Zähler und Anlage wie bisher', neu10 && neu10.code === 'NEU10' && neu10.active === true && neu10.uses === 0
    && gleich(neu10.usedBy, {}) && neu10.createdBy === 'Kubi' && !!neu10.createdAt, neu10);

  /* 3. update ändert die Felder, Zähler und Anlage bleiben */
  lege('vouchers', 'c:UNI15', UNI15());
  lege('vouchers', 'n:UNI15:' + sha('a@example.org'), { seit: '2026-09-28T10:00:00.000Z', n: 1, zuletzt: '2026-10-30' });
  lege('vouchers', 't:UNI15:' + sha('491701112223'), { seit: '2026-09-28T10:00:00.000Z', n: 1, zuletzt: '2026-10-30' });
  lege('vouchers', 'stat:UNI15', { einloesungen: 42, stand: new Date().toISOString() });
  const zaehlerVorher = JSON.stringify([lies('vouchers', 'n:UNI15:' + sha('a@example.org')), lies('vouchers', 't:UNI15:' + sha('491701112223'))]);
  r = await rufe({ action: 'update', code: 'uni15', voucher: ausBlatt(UNI15(), { minOrder: 12, note: 'Uni-Aktion Winter' }) });
  let u = lies('vouchers', 'c:UNI15');
  ok('update: Felder ersetzt (Mindestbestellwert, Notiz), 200 mit Gutschein ohne usedBy',
    r.s === 200 && r.d.ok && u.minOrder === 12 && u.note === 'Uni-Aktion Winter' && r.d.voucher.code === 'UNI15' && !('usedBy' in r.d.voucher), r);
  const a0 = UNI15();
  ok('update: code, uses, usedBy, createdAt, createdBy und Einlöse-Felder unverändert',
    u.code === a0.code && u.uses === 42 && gleich(u.usedBy, a0.usedBy) && u.createdAt === a0.createdAt && u.createdBy === 'Lena'
    && u.lastRedeemedAt === a0.lastRedeemedAt && u.redeemedVia === 'checkout', u);
  ok('update: Zähler je Kunde (n: und t:) unverändert', JSON.stringify([lies('vouchers', 'n:UNI15:' + sha('a@example.org')), lies('vouchers', 't:UNI15:' + sha('491701112223'))]) === zaehlerVorher);
  ok('update: editedAt und editedBy gesetzt, active bleibt', !!u.editedAt && u.editedBy === 'Kubi' && u.active === true, u);
  ok('update: zwischengespeicherte Auswertung stat:UNI15 gelöscht', !lies('vouchers', 'stat:UNI15'));
  ok('update: Protokoll „Geändert:“ mit Vorher und Nachher',
    protokoll().pop() === 'Geändert: UNI15: Mindestbestellwert 10,00 € → 12,00 €; Notiz „Uni-Aktion Herbst“ → „Uni-Aktion Winter“', protokoll());

  /* 4. Nicht bearbeitbar, unbekannt, ungültig, nicht angemeldet */
  lege('vouchers', 'c:GNCK7M2PQ', { code: 'GNCK7M2PQ', type: 'fixed', value: 30, minOrder: 30, maxUses: 1, active: true, giftcard: true, uses: 0, usedBy: {}, createdAt: '2026-11-01T00:00:00.000Z' });
  lege('vouchers', 'c:BONUSAB12', { code: 'BONUSAB12', type: 'fixed', value: 5, minOrder: 20, maxUses: 1, active: true, giftcard: false, kind: 'bonus', uses: 0, usedBy: {} });
  lege('vouchers', 'c:GRILLAB12C', { code: 'GRILLAB12C', type: 'fixed', value: 5, minOrder: 15, maxPerCustomer: 1, active: true, referral: true, ownerKey: 'c:x', uses: 0, usedBy: {} });
  for (const [code, was] of [['GNCK7M2PQ', 'Geschenkgutschein'], ['BONUSAB12', 'Bonus-Code'], ['GRILLAB12C', 'Empfehlungscode']]) {
    const vorher = daten.get('vouchers|c:' + code);
    r = await rufe({ action: 'update', code, voucher: { type: 'fixed', value: 99, note: 'geändert' } });
    ok('update ' + was + ': 403 nicht_bearbeitbar, nichts geschrieben', r.s === 403 && r.d.error === 'nicht_bearbeitbar' && daten.get('vouchers|c:' + code) === vorher, r);
  }
  r = await rufe({ action: 'update', code: 'GIBTSNICHT', voucher: { value: 5 } });
  ok('update unbekannter Code: 404 not_found', r.s === 404 && r.d.error === 'not_found', r);
  let e0 = etag('c:UNI15');
  r = await rufe({ action: 'update', code: 'UNI15', voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { value: 0 }) });
  ok('update Prozent 0: 400 bad_value mit Hinweis wie beim Anlegen, nichts geschrieben', r.s === 400 && r.d.error === 'bad_value' && r.d.hint === 'Prozent: 1–100' && etag('c:UNI15') === e0, r);
  r = await rufe({ action: 'update', code: 'UNI15', voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { validFrom: '2026-12-31', validUntil: '2026-12-01' }) });
  ok('update Ende vor Start: 400 bad_dates, nichts geschrieben', r.s === 400 && r.d.error === 'bad_dates' && etag('c:UNI15') === e0, r);
  for (const d of ['31.12.2026', '2026-02-30']) {
    for (const feld of ['validFrom', 'validUntil']) {
      r = await rufe({ action: 'update', code: 'UNI15', voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { [feld]: d }) });
      ok('update: ' + feld + ' ' + d + ' abgewiesen (bad_dates), nichts geschrieben', r.s === 400 && r.d.error === 'bad_dates' && r.d.hint === 'Datum bitte als JJJJ-MM-TT.' && etag('c:UNI15') === e0, r);
    }
  }
  r = await rufe({ action: 'update', code: 'UNI15', voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { note: 'fremd' }) }, 'falsch');
  ok('update ohne Anmeldung: 401, nichts geschrieben', r.s === 401 && etag('c:UNI15') === e0, r);

  /* 5. Keine Änderung */
  const anzahlProtokoll = protokoll().length;
  r = await rufe({ action: 'update', code: 'UNI15', voucher: ausBlatt(lies('vouchers', 'c:UNI15')) });
  ok('update ohne Änderung: 200 unveraendert, nichts geschrieben, kein Protokoll',
    r.s === 200 && r.d.unveraendert === true && etag('c:UNI15') === e0 && protokoll().length === anzahlProtokoll, r);
  lege('vouchers', 'c:ALTEINMAL', { code: 'ALTEINMAL', type: 'fixed', value: 3, minOrder: 0, maxUses: 0, oncePerCustomer: true, active: true, uses: 4, usedBy: {}, createdAt: '2026-05-01T00:00:00.000Z' });
  e0 = etag('c:ALTEINMAL');
  r = await rufe({ action: 'update', code: 'ALTEINMAL', voucher: ausBlatt(lies('vouchers', 'c:ALTEINMAL')) });
  ok('alter Schalter oncePerCustomer: Blatt zeigt 1 pro Kunde, Speichern ohne Änderung bleibt unveraendert', r.s === 200 && r.d.unveraendert === true && etag('c:ALTEINMAL') === e0, r);

  /* 6. voucher-check nach dem Bearbeiten, Reaktivieren eines abgelaufenen Codes */
  let vc = await imShop('UNI15', false);
  ok('voucher-check vorher: UNI15 im Browser app_only (Nur App)', vc.valid === false && vc.reason === 'app_only', vc);
  vc = await imShop('UNI15', true);
  ok('voucher-check vorher: UNI15 in der App abgelaufen', vc.valid === false && vc.reason === 'expired', vc);
  e0 = etag('c:UNI15');
  r = await rufe({ action: 'update', code: 'UNI15', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { appOnly: false }) });
  ok('Reaktivieren ohne neues Ende: 400 noch_abgelaufen mit Hinweis, nichts geschrieben',
    r.s === 400 && r.d.error === 'noch_abgelaufen' && r.d.hint === 'Bitte ein neues Ende ab heute wählen.' && etag('c:UNI15') === e0, r);
  r = await rufe({ action: 'update', code: 'UNI15', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { appOnly: false, validUntil: tag(-1) }) });
  ok('Reaktivieren mit Ende gestern: 400 noch_abgelaufen', r.s === 400 && r.d.error === 'noch_abgelaufen' && etag('c:UNI15') === e0, r);
  const ende = tag(30);
  r = await rufe({ action: 'update', code: 'UNI15', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { appOnly: false, validUntil: ende }) });
  u = lies('vouchers', 'c:UNI15');
  ok('Reaktivieren mit neuem Ende: aktiv, Ende gesetzt, Nur App aus', r.s === 200 && u.active === true && u.validUntil === ende && u.appOnly === false && u.uses === 42, u);
  ok('Protokoll „Reaktiviert:“ mit Gültig bis und Nur in der App',
    protokoll().pop() === 'Reaktiviert: UNI15: Gültig bis 31.10.2026 → ' + ttmmjjjj(ende) + '; Nur in der App ja → nein', protokoll());
  vc = await imShop('UNI15', false);
  ok('voucher-check: UNI15 mit appOnly false im Browser gültig', vc.valid === true && vc.value === 15 && vc.appOnly === false, vc);
  r = await rufe({ action: 'update', code: 'UNI15', voucher: ausBlatt(lies('vouchers', 'c:UNI15'), { appOnly: true }) });
  vc = await imShop('UNI15', false);
  ok('voucher-check: nach appOnly true im Browser app_only', r.s === 200 && vc.valid === false && vc.reason === 'app_only', vc);
  vc = await imShop('UNI15', true);
  ok('voucher-check: in der App gültig', vc.valid === true, vc);
  lege('vouchers', 'c:HEUTEAUS', { ...UNI15(), code: 'HEUTEAUS', appOnly: false, validUntil: tag(-3) });
  e0 = etag('c:HEUTEAUS');
  r = await rufe({ action: 'update', code: 'HEUTEAUS', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:HEUTEAUS'), { validUntil: '' }) });
  ok('Reaktivieren eines abgelaufenen Codes mit leerem Ende: 400 ende_fehlt mit Hinweis, nichts geschrieben',
    r.s === 400 && r.d.error === 'ende_fehlt' && r.d.hint === 'Bitte ein neues Ende wählen. Ohne Ende geht über Bearbeiten.' && etag('c:HEUTEAUS') === e0, r);
  const nProt = protokoll().length;
  r = await rufe({ action: 'update', code: 'HEUTEAUS', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:HEUTEAUS'), { validUntil: null, maxUses: 5 }) });
  ok('ende_fehlt kommt vor noch_aufgebraucht (null statt leer, auch mit Limit unter uses)', r.d.error === 'ende_fehlt' && etag('c:HEUTEAUS') === e0 && protokoll().length === nProt, r);
  r = await rufe({ action: 'update', code: 'HEUTEAUS', voucher: ausBlatt(lies('vouchers', 'c:HEUTEAUS'), { validUntil: '' }) });
  ok('Bearbeiten (ohne Reaktivieren) mit leerem Ende bleibt erlaubt („offen“ im Protokoll)',
    r.s === 200 && lies('vouchers', 'c:HEUTEAUS').validUntil === null && / → offen$/.test(protokoll().pop()), r);
  lege('vouchers', 'c:BISHEUTE', { ...UNI15(), code: 'BISHEUTE', appOnly: false, active: false });
  r = await rufe({ action: 'update', code: 'BISHEUTE', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:BISHEUTE'), { validUntil: tag(0) }) });
  ok('Reaktivieren mit Ende heute: erlaubt, pausierter Code wird aktiv', r.s === 200 && lies('vouchers', 'c:BISHEUTE').active === true, r);
  lege('vouchers', 'c:SPAETER', { ...UNI15(), code: 'SPAETER', appOnly: false });
  r = await rufe({ action: 'update', code: 'SPAETER', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:SPAETER'), { validFrom: tag(7), validUntil: tag(37) }) });
  vc = await imShop('SPAETER', false);
  ok('Reaktivieren mit Start in der Zukunft: erlaubt, voucher-check not_started', r.s === 200 && vc.valid === false && vc.reason === 'not_started', vc);

  /* 7. Reaktivieren eines aufgebrauchten Codes (send-email hat ihn pausiert) */
  lege('vouchers', 'c:FLYER5', { code: 'FLYER5', type: 'fixed', value: 5, maxDiscount: 0, minOrder: 15, validFrom: null, validUntil: null, maxUses: 20,
    oncePerCustomer: false, maxPerCustomer: 0, combinable: false, mode: 'any', appOnly: false, active: false, note: '', uses: 20, usedBy: {},
    createdAt: '2026-11-02T09:00:00.000Z', createdBy: 'Kubi', lastRedeemedAt: '2026-12-01T12:00:00.000Z', redeemedVia: 'checkout' });
  e0 = etag('c:FLYER5');
  r = await rufe({ action: 'update', code: 'FLYER5', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:FLYER5')) });
  ok('Reaktivieren ohne höheres Limit: 400 noch_aufgebraucht mit Zahl, nichts geschrieben',
    r.s === 400 && r.d.error === 'noch_aufgebraucht' && r.d.hint === 'Bisher 20 eingelöst. Neues Limit über 20 oder 0 für unbegrenzt.' && etag('c:FLYER5') === e0, r);
  r = await rufe({ action: 'update', code: 'FLYER5', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:FLYER5'), { maxUses: 30 }) });
  ok('Reaktivieren eines aufgebrauchten Codes ohne Ende (nie befristet) braucht kein Datum', r.s === 200 && lies('vouchers', 'c:FLYER5').validUntil === null, r);
  ok('Reaktivieren mit Limit 30: aktiv, uses bleibt 20', r.s === 200 && lies('vouchers', 'c:FLYER5').active === true && lies('vouchers', 'c:FLYER5').uses === 20, r);
  ok('Protokoll: Reaktiviert mit Einlösungen gesamt', protokoll().pop() === 'Reaktiviert: FLYER5: Einlösungen gesamt 20 → 30', protokoll());
  vc = await imShop('FLYER5', false);
  ok('voucher-check: FLYER5 wieder gültig', vc.valid === true, vc);
  lege('vouchers', 'c:BEIDES', { ...lies('vouchers', 'c:FLYER5'), code: 'BEIDES', active: false, maxUses: 20, validUntil: tag(-5) });
  r = await rufe({ action: 'update', code: 'BEIDES', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:BEIDES')) });
  const r2 = await rufe({ action: 'update', code: 'BEIDES', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:BEIDES'), { validUntil: tag(10) }) });
  const r3 = await rufe({ action: 'update', code: 'BEIDES', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:BEIDES'), { validUntil: tag(10), maxUses: 0 }) });
  ok('abgelaufen und aufgebraucht: erst noch_abgelaufen, dann noch_aufgebraucht, mit 0 (unbegrenzt) aktiv',
    r.d.error === 'noch_abgelaufen' && r2.d.error === 'noch_aufgebraucht' && r3.s === 200 && lies('vouchers', 'c:BEIDES').active === true, [r, r2, r3]);

  /* 8. Gleichzeitige Einlösung zwischen Lesen und Schreiben */
  const einloesen = (k) => { const v = lies('vouchers', k); v.uses = (v.uses || 0) + 1; v.lastRedeemedAt = new Date().toISOString(); lege('vouchers', k, v); };
  let eingeschoben = 0;
  vorSchreiben = async (name, k, o) => { if (name === 'vouchers' && k === 'c:FLYER5' && o.onlyIfMatch && eingeschoben < 1) { eingeschoben++; einloesen(k); } };
  r = await rufe({ action: 'update', code: 'FLYER5', voucher: ausBlatt(lies('vouchers', 'c:FLYER5'), { minOrder: 20 }) });
  vorSchreiben = null;
  u = lies('vouchers', 'c:FLYER5');
  ok('Einlösung zwischen Lesen und Schreiben: zweiter Versuch übernimmt uses 21, neue Felder gespeichert',
    r.s === 200 && eingeschoben === 1 && u.uses === 21 && u.minOrder === 20 && r.d.voucher.uses === 21, u);
  const anzahlVorher = protokoll().length;
  eingeschoben = 0;
  vorSchreiben = async (name, k, o) => { if (name === 'vouchers' && k === 'c:FLYER5' && o.onlyIfMatch) { eingeschoben++; einloesen(k); } };
  r = await rufe({ action: 'update', code: 'FLYER5', voucher: ausBlatt(lies('vouchers', 'c:FLYER5'), { minOrder: 25 }) });
  vorSchreiben = null;
  u = lies('vouchers', 'c:FLYER5');
  ok('dreimal Konflikt: 409 parallel mit Hinweis, Felder unverändert, alle Einlösungen gezählt, kein Protokoll',
    r.s === 409 && r.d.error === 'parallel' && r.d.hint === 'Gerade gleichzeitig geändert. Bitte noch einmal speichern.'
    && eingeschoben === 3 && u.minOrder === 20 && u.uses === 24 && protokoll().length === anzahlVorher, [r, u.uses, u.minOrder]);
  /* Reaktivieren, während eine Einlösung uses auf maxUses hebt */
  lege('vouchers', 'c:RENNEN', { ...lies('vouchers', 'c:FLYER5'), code: 'RENNEN', active: false, maxUses: 20, uses: 19 });
  eingeschoben = 0;
  vorSchreiben = async (name, k, o) => { if (name === 'vouchers' && k === 'c:RENNEN' && o.onlyIfMatch && eingeschoben < 1) { eingeschoben++; einloesen(k); } };
  r = await rufe({ action: 'update', code: 'RENNEN', reaktivieren: true, voucher: ausBlatt(lies('vouchers', 'c:RENNEN'), { maxUses: 20 }) });
  vorSchreiben = null;
  u = lies('vouchers', 'c:RENNEN');
  ok('Reaktivieren, während eine Einlösung uses auf maxUses hebt: zweiter Versuch noch_aufgebraucht, Code bleibt aus',
    eingeschoben === 1 && r.s === 400 && r.d.error === 'noch_aufgebraucht' && /^Bisher 20 eingelöst/.test(r.d.hint) && u.active === false && u.uses === 20, [r, u]);
  /* Löschen zwischen Lesen und Schreiben */
  lege('vouchers', 'c:WEGDAMIT', { ...lies('vouchers', 'c:FLYER5'), code: 'WEGDAMIT' });
  eingeschoben = 0;
  vorSchreiben = async (name, k, o) => { if (name === 'vouchers' && k === 'c:WEGDAMIT' && o.onlyIfMatch && eingeschoben < 1) { eingeschoben++; daten.delete('vouchers|' + k); } };
  r = await rufe({ action: 'update', code: 'WEGDAMIT', voucher: ausBlatt(lies('vouchers', 'c:WEGDAMIT'), { minOrder: 40 }) });
  vorSchreiben = null;
  ok('Löschen zwischen Lesen und Schreiben: zweiter Versuch 404 not_found, nichts neu angelegt',
    eingeschoben === 1 && r.s === 404 && r.d.error === 'not_found' && !lies('vouchers', 'c:WEGDAMIT'), r);
  ohneEtag = true;
  let bedingung = null;
  vorSchreiben = async (name, k, o) => { if (name === 'vouchers' && k === 'c:FLYER5') bedingung = o; };
  r = await rufe({ action: 'update', code: 'FLYER5', voucher: ausBlatt(lies('vouchers', 'c:FLYER5'), { minOrder: 25 }) });
  vorSchreiben = null;
  ohneEtag = false;
  ok('ohne ETag (lokaler Speicher): schreibt ohne Bedingung', r.s === 200 && bedingung && !bedingung.onlyIfMatch && lies('vouchers', 'c:FLYER5').minOrder === 25, bedingung);

  /* 9. list liefert bearbeitbar */
  r = await rufe({ action: 'list' });
  const b = Object.fromEntries((r.d.vouchers || []).map((v) => [v.code, v.bearbeitbar]));
  ok('list: Aktionscodes und GRILL5 bearbeitbar', b.UNI15 === true && b.FLYER5 === true && b.NEU10 === true && b.GRILL5 === true, b);
  ok('list: WM, Geschenk-, Bonus- und Empfehlungscode nicht bearbeitbar', b.WM === false && b.GNCK7M2PQ === false && b.BONUSAB12 === false && b.GRILLAB12C === false, b);
  r = await rufe({ action: 'update', code: 'GRILL5', voucher: ausBlatt(lies('vouchers', 'c:GRILL5'), { maxPerCustomer: 4 }) });
  ok('GRILL5 bearbeiten: Limit pro Kunde 3 → 4', r.s === 200 && lies('vouchers', 'c:GRILL5').maxPerCustomer === 4 && protokoll().pop() === 'Geändert: GRILL5: Einlösungen pro Kunde 3 → 4', protokoll());

  /* 10. Protokolltext */
  ok('protokollText: leeres Datum „offen“, Art und Wert, Rabatt-Deckel nur bei Prozent',
    felder.protokollText('X', { type: 'fixed', value: 5, validFrom: '2026-12-01' }, { type: 'percent', value: 12.5, maxDiscount: 8, validFrom: null }, false)
      === 'Geändert: X: Art Festbetrag → Prozent; Wert 5,00 € → 12,5 %; Rabatt-Deckel ohne → 8,00 €; Gültig ab 01.12.2026 → offen');
  ok('protokollText: Reaktivieren ohne Feldänderung nennt nur den Code', felder.protokollText('X', UNI15(), UNI15(), true) === 'Reaktiviert: X');

  leiseLog('\n' + (n - fehler) + ' von ' + n + (fehler ? ', ' + fehler + ' FEHLER' : ' grün'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { leiseLog('Absturz:', e); process.exit(1); });
