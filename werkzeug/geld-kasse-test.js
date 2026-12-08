#!/usr/bin/env node
/**
 * werkzeug/geld-kasse-test.js
 * ----------------------------------------------------------------------------
 * Eine ältere SumUp-Kasse wird nur abgelöst, wenn SumUp sie nicht bezahlt hat
 * (Befund D1), und der Abgleich prüft stornierte und abgebrochene Vorgänge
 * 48 Stunden lang bei SumUp nach (Befund D5).
 *
 *   node werkzeug/geld-kasse-test.js
 *
 * Fährt die echten Handler (sumup-checkout, giftcard-checkout, burger-pass,
 * orders-reconcile, sumup-webhook) gegen einen Speicher im Arbeitsspeicher mit
 * ETag, onlyIfNew und onlyIfMatch wie @netlify/blobs v10. SumUp ist
 * nachgebaut: Status je Checkout frei einstellbar, GET, DELETE und POST
 * werden gezählt, Netzfehler und hängende Antworten lassen sich auslösen.
 * send-email ist nur ein Zähler.
 *
 * Geprüft:
 *   1-3  sumup-checkout cancelOnly: alter Checkout PAID, PENDING, SumUp weg
 *   4-7  neuer Checkout mit supersedes: PAID (409), SumUp weg (503),
 *        PENDING (ablösen), falsche Checkout-ID (kein GET)
 *   8    dasselbe für giftcard-checkout und burger-pass
 *   9    orders-reconcile prüft stornierte und abgebrochene Vorgänge nach
 *   10   Randfälle: PAID mit fremder Referenz, FAILED, DELETE scheitert,
 *        Datensatz ändert sich während der Abfrage, Speicherfehler, Frist
 *   11   Abgleich: offene Vorgänge haben Vorrang vor der Nachprüfung
 *   Nachbesserung (fix-server, F1-F9):
 *   12   F4 erledigter (completed) oder stornierter Vorversuch
 *   13   F5 Speicherfehler, nachdem SumUp die alte Kasse geschlossen hat
 *   14   F6 DELETE scheitert: erneut bei SumUp fragen
 *   15   F7 FAILED wird ebenfalls deaktiviert
 *   16   F8 Zeitbudget der Ablösung und Frist für das Anlegen (Maßstab 1:10)
 *   17   F9 Erstattung im Dashboard (transactions[])
 *   18   F7/F9 im Abgleich
 *   19   F1 Sperren ol:<ref> aufräumen
 *   Gesamtprüfung:
 *   20   Minor 1: erstattet nur, wenn eine Transaktion einen bekannten
 *        Statuswert trägt
 *   21   Minor 2: SumUp 404 beim Status-GET gilt als geschlossen;
 *        Vorversuche älter als 48 h: SumUp wird weiter gefragt (PAID →
 *        409), nur ein unklarer Stand zählt als „nichts“ (zweite
 *        Nachbesserung, Punkt 1)
 *
 * Alle Werte sind erfunden. Echte Mails und Zahlungen gibt es nicht.
 * ----------------------------------------------------------------------------
 */
const Module = require('module');
const path = require('path');
const F = path.join(__dirname, '..', 'netlify', 'functions');

/* ---- Speicher mit ETag ---------------------------------------------------- */
const daten = new Map();   // 'store|key' -> { v, etag }
let etagZ = 0;
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
let vorSchreiben = null;      // async (name, key) => void: fremder Schreiber direkt vor unserem Schreibzugriff
let leseStoerung = null;      // (name, key) => true: dieser Lesezugriff wirft
let loeschStoerung = null;    // (name, key) => true: dieses Löschen wirft

function bedingtSchreiben(id, wert, o) {
  const e = daten.get(id);
  if (o && o.onlyIfNew && e) return { modified: false };
  if (o && o.onlyIfMatch && (!e || e.etag !== o.onlyIfMatch)) return { modified: false };
  const etag = '"e' + (++etagZ) + '"';
  daten.set(id, { v: wert, etag });
  return { modified: true, etag };
}
const ablage = (name) => ({
  async get(k, o) {
    await warte(1);
    if (leseStoerung && leseStoerung(name, k)) throw new Error('Speicher gestört');
    const e = daten.get(name + '|' + k);
    if (!e) return null;
    return o && o.type === 'json' ? JSON.parse(e.v) : e.v;
  },
  async getWithMetadata(k, o) {
    await warte(1);
    if (leseStoerung && leseStoerung(name, k)) throw new Error('Speicher gestört');
    const e = daten.get(name + '|' + k);
    if (!e) return null;
    return { data: o && o.type === 'json' ? JSON.parse(e.v) : e.v, etag: e.etag, metadata: {} };
  },
  async setJSON(k, v, o) {
    await warte(1);
    if (vorSchreiben) await vorSchreiben(name, k);
    return bedingtSchreiben(name + '|' + k, JSON.stringify(v), o);
  },
  async set(k, v, o) {
    await warte(1);
    return bedingtSchreiben(name + '|' + k, String(v), o);
  },
  async delete(k) {
    await warte(1);
    if (loeschStoerung && loeschStoerung(name, k)) throw new Error('Speicher gestört');
    daten.delete(name + '|' + k);
  },
  async list({ prefix } = {}) {
    await warte(1);
    return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) };
  },
});
const lies = (name, k) => { const e = daten.get(name + '|' + k); return e ? JSON.parse(e.v) : null; };
const lege = (name, k, v) => daten.set(name + '|' + k, { v: JSON.stringify(v), etag: '"e' + (++etagZ) + '"' });

const origLoad = Module._load;
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  if (anfrage === 'web-push') return { setVapidDetails() {}, sendNotification: async () => ({}) };
  return origLoad.call(this, anfrage, ...rest);
};

/* ---- Umgebung (erfundene Werte) ------------------------------------------ */
Object.assign(process.env, {
  BREVO_API_KEY: 'test-nicht-echt', BREVO_SENDER_EMAIL: 'test@example.org',
  OWNER_EMAIL: 'inhaber@example.org', STATUS_UPDATE_SECRET: 'test-status-geheim',
  INTERNAL_HOOK_SECRET: 'test-intern-geheim',
  SUMUP_API_KEY: 'sup_sk_test_erfunden', SUMUP_MERCHANT_CODE: 'MERFUNDEN1',
  TELEGRAM_BOT_TOKEN: 'test-bot', TELEGRAM_CHAT_ID: '42',
  SITE_URL: 'https://example.org', URL: 'https://example.org',
});
delete process.env.ZWEI_FAKTOR;
delete process.env.NETLIFY_BLOBS_SITE_ID;
delete process.env.GOOGLE_PAY_MERCHANT_ID;

/* ---- Netz: SumUp, Webhook, send-email ------------------------------------ */
// checkoutId -> { status, ref, deleteFehler?, statusFolge?, transactions? }
//   statusFolge: Status für die nächsten GETs der Reihe nach ('NETZ' = Netzfehler)
//   transactions: wird beim GET mitgeliefert (Erstattung im Dashboard, F9)
const SUMUP = new Map();
const aufrufe = [];           // { art: GET|DELETE|POST|WEBHOOK|MAIL, id?, kopf?, haengt? }
let sumupWeg = false;         // true: Netzfehler bei jedem SumUp-Aufruf
let sumupHaengt = false;      // true: SumUp antwortet nie, nur der Abbruch (Frist) beendet den Aufruf
let verzoegerung = null;      // (art, id) => ms oder 'haengt': SumUp antwortet später bzw. nie (nur die Frist beendet den Aufruf)
let beimAbfragen = null;      // async (id) => void: läuft, während SumUp den Status liefert
let ckZ = 0;
const antwort = (status, d) => ({ ok: status >= 200 && status < 300, status, json: async () => d, text: async () => JSON.stringify(d) });
const nieAntworten = (signal) => new Promise((_, nein) => {
  if (signal) signal.addEventListener('abort', () => nein(new Error('abgebrochen')));
});
const warteAbbrechbar = (ms, signal) => new Promise((ja, nein) => {
  const t = setTimeout(ja, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); nein(new Error('abgebrochen')); });
});
let hook = null;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const art = String(opts.method || 'GET').toUpperCase();
  await warte(2);
  if (u.startsWith('https://api.sumup.com/v0.1/checkouts')) {
    if (sumupHaengt) return nieAntworten(opts.signal);
    if (sumupWeg) throw new TypeError('fetch failed');
    const idRoh = decodeURIComponent(u.split('/checkouts/')[1] || '');
    const v = verzoegerung ? verzoegerung(art, idRoh) : 0;
    if (v === 'haengt') { aufrufe.push({ art, id: idRoh, haengt: true }); return nieAntworten(opts.signal); }
    if (v) await warteAbbrechbar(v, opts.signal);
    if (art === 'POST') {
      const b = JSON.parse(opts.body);
      const id = 'ck-neu-' + (++ckZ);
      SUMUP.set(id, { status: 'PENDING', ref: b.checkout_reference });
      aufrufe.push({ art: 'POST', id, ref: b.checkout_reference });
      return antwort(201, { id, status: 'PENDING', hosted_checkout_url: 'https://checkout.example/' + id });
    }
    const id = idRoh;
    aufrufe.push({ art, id });
    const c = SUMUP.get(id);
    if (!c) return antwort(404, { message: 'not found' });
    if (art === 'DELETE') {
      // Eine bezahlte (oder schon abgelaufene) Kasse lässt sich nicht deaktivieren
      if ((c.status !== 'PENDING' && c.status !== 'FAILED') || c.deleteFehler) return antwort(409, { error_code: 'CHECKOUT_PROCESSED' });
      c.status = 'EXPIRED';
      return antwort(200, { id, status: 'EXPIRED', checkout_reference: c.ref });
    }
    if (c.statusFolge && c.statusFolge.length) {
      const naechster = c.statusFolge.shift();
      if (naechster === 'NETZ') throw new TypeError('fetch failed');
      c.status = naechster;
    }
    if (beimAbfragen) await beimAbfragen(id);
    return antwort(200, { id, status: c.status, checkout_reference: c.ref, ...(c.transactions ? { transactions: c.transactions } : {}) });
  }
  if (u.endsWith('/.netlify/functions/sumup-webhook')) {
    aufrufe.push({ art: 'WEBHOOK', kopf: opts.headers || {}, body: opts.body });
    const r = await hook.handler({ httpMethod: 'POST', headers: opts.headers || {}, body: opts.body, queryStringParameters: {} });
    return antwort(r.statusCode, JSON.parse(r.body || '{}'));
  }
  if (u.endsWith('/.netlify/functions/send-email')) {
    aufrufe.push({ art: 'MAIL', body: opts.body });
    return antwort(200, { ok: true });
  }
  return antwort(200, { ok: true });
};
// Fehlermeldungen nicht stumm schalten, sondern mitschreiben: einzelne Fälle
// prüfen, dass der Server sie protokolliert (z. B. PAID mit fremder Referenz)
const protokoll = [];
console.error = (...a) => { protokoll.push(a.map((x) => (x && x.message) || String(x)).join(' ')); };
console.warn = () => {};
const protokolliert = (...teile) => protokoll.some((z) => teile.every((t) => z.includes(t)));

const kasse = require(F + '/sumup-checkout.js');
const gutschein = require(F + '/giftcard-checkout.js');
const pass = require(F + '/burger-pass.js');
const abgleich = require(F + '/orders-reconcile.js');
hook = require(F + '/sumup-webhook.js');
const bp = require(F + '/lib/burger-pass.js');
let lib = null;
try { lib = require(F + '/lib/kasse-abloesen.js'); } catch (e) { lib = null; }

/* ---- Hilfen --------------------------------------------------------------- */
let fehler = 0, n = 0;
const ok = (name, b, info) => {
  n++;
  console.log((b ? '✅ ' : '❌ ') + name + (!b && info ? '\n     ' + info : ''));
  if (!b) fehler++;
};
const body = (r) => { try { return JSON.parse(r.body); } catch (e) { return {}; } };
let ipZ = 1, refZ = 0, kundeZ = 0;
const ev = (b, headers) => ({
  httpMethod: 'POST',
  headers: { 'x-nf-client-connection-ip': '10.40.' + Math.floor(ipZ / 250) + '.' + (ipZ++ % 250), ...(headers || {}) },
  body: JSON.stringify(b), queryStringParameters: {},
});
const neueRef = (praefix) => (praefix || 'GNC-') + (1765200000000 + (++refZ) * 1000);
const bestellung = (ref) => {
  const k = ++kundeZ;
  return {
    reference: ref, name: 'Lena Test', email: 'lena' + k + '@example.org', phone: '0170 66' + String(k).padStart(5, '0'),
    mode: 'pickup', payment: 'sumup', items: [{ name: 'Classic Burger', qty: 2, price: 8, total: 16 }],
    cartSnapshot: { classic: { menuId: 'classic', qty: 2, double: false } }, subtotal: 16, total: 16,
  };
};
// Offener Kassenvorgang wie aus sumup-checkout.js, Kasse bei SumUp mit Status
function alteKasse(sumupStatus, extra) {
  const ref = neueRef((extra && extra.praefix) || 'GNC-');
  const ck = 'ck-alt-' + refZ;
  SUMUP.set(ck, { status: sumupStatus, ref });
  const rec = { status: 'pending', createdAt: new Date(Date.now() - 10 * 60000).toISOString(), checkoutId: ck, zahlweg: 'weiterleitung', order: bestellung(ref), ...((extra && extra.rec) || {}) };
  lege('orders', 'o:' + ref, rec);
  return { ref, ck };
}
const rec = (ref) => lies('orders', 'o:' + ref);
const zaehle = (art, id) => aufrufe.filter((a) => a.art === art && (id === undefined || a.id === id)).length;
// Anfrage für eine neue Kasse wie aus der Seite (dieselbe Anfrage lässt sich wiederholen)
const kassenAnfrage = (sup) => {
  const ref = neueRef();
  const o = bestellung(ref);
  return { zahlweg: 'weiterleitung', amount: 16, reference: ref, customer: { name: 'Lena', email: o.email, phone: o.phone }, order: o, supersedes: sup };
};
const neueKasse = (sup, headers) => kasse.handler(ev(kassenAnfrage(sup), headers));
const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const STUNDE = 3600000;
const iso = (ms) => new Date(ms).toISOString();

// Burger-Pass: Verkauf an, Kunde mit gültiger Anmeldung
lege('shop-status', 'zahlung', { pass: { aktiv: true, name: 'Burger-Pass', preis: 39, menus: 4, tage: 60 } });
const PASS_MAIL = 'pass@example.org', PASS_TOKEN = 'a1'.repeat(24);
lege('customers', bp.kundenSchluessel(PASS_MAIL), { email: PASS_MAIL, name: 'Pia Test', tokens: { [PASS_TOKEN]: new Date().toISOString() } });
const gutscheinKauf = (sup) => ({
  v: 2, amount: 30, preset: 'zwei', email: 'kaeufer' + (++kundeZ) + '@example.org', buyerName: 'Kim',
  recipientName: 'Ayse', recipientEmail: 'ayse@example.org', message: 'Lass es dir schmecken.',
  delivery: 'mail', sendOn: '', terms: true, supersedes: sup,
});

(async () => {
  /* 1) cancelOnly, alter Checkout PAID -------------------------------------- */
  console.log('\n[1] sumup-checkout cancelOnly: alter Checkout ist bei SumUp bezahlt');
  {
    const { ref, ck } = alteKasse('PAID');
    const vorher = rec(ref);
    aufrufe.length = 0;
    const r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    const d = body(r);
    ok('[1] Antwort 200 mit bezahlt: true, cancelled: false', r.statusCode === 200 && d.bezahlt === true && d.cancelled === false && d.unklar === false, r.statusCode + ' ' + r.body);
    ok('[1] Datensatz bleibt unverändert pending', gleich(rec(ref), vorher), JSON.stringify(rec(ref)));
    ok('[1] SumUp gefragt, kein DELETE', zaehle('GET', ck) === 1 && zaehle('DELETE') === 0, JSON.stringify(aufrufe));
  }

  /* 2) cancelOnly, alter Checkout PENDING ----------------------------------- */
  console.log('\n[2] sumup-checkout cancelOnly: alter Checkout ist offen');
  {
    const { ref, ck } = alteKasse('PENDING');
    aufrufe.length = 0;
    const r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    const d = body(r); const a = rec(ref);
    ok('[2] Antwort cancelled: true', r.statusCode === 200 && d.cancelled === true && d.bezahlt === false && d.unklar === false, r.body);
    ok('[2] DELETE an SumUp für genau diese Kasse', zaehle('DELETE', ck) === 1 && SUMUP.get(ck).status === 'EXPIRED', JSON.stringify(aufrufe));
    ok('[2] Datensatz cancelled mit cancelledAt, cancelReason user_back, sumupDeaktiviert true',
      a.status === 'cancelled' && !!a.cancelledAt && a.cancelReason === 'user_back' && a.sumupDeaktiviert === true, JSON.stringify(a));
  }

  /* 3) cancelOnly, SumUp nicht erreichbar ----------------------------------- */
  console.log('\n[3] sumup-checkout cancelOnly: SumUp nicht erreichbar');
  {
    const { ref, ck } = alteKasse('PENDING');
    const vorher = rec(ref);
    sumupWeg = true;
    const r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    sumupWeg = false;
    const d = body(r);
    ok('[3] Antwort unklar: true, cancelled: false', r.statusCode === 200 && d.unklar === true && d.cancelled === false && d.bezahlt === false, r.body);
    ok('[3] Datensatz bleibt pending', gleich(rec(ref), vorher), JSON.stringify(rec(ref)));
  }

  /* 4) supersedes, alter PAID ----------------------------------------------- */
  console.log('\n[4] Neuer Checkout mit supersedes: alter ist bei SumUp bezahlt');
  {
    const { ref, ck } = alteKasse('PAID');
    const vorher = rec(ref);
    aufrufe.length = 0;
    const KEY = 'kasse-44444444-aaaa-4bbb-8ccc-dddddddddddd';
    const roh = kassenAnfrage({ reference: ref, checkoutId: ck });
    const r = await kasse.handler(ev(roh, { 'Idempotency-Key': KEY }));
    const d = body(r);
    ok('[4] 409 vorheriger_bezahlt mit alter Referenz', r.statusCode === 409 && d.error === 'vorheriger_bezahlt' && d.reference === ref, r.statusCode + ' ' + r.body);
    ok('[4] kein POST an SumUp (keine neue Kasse)', zaehle('POST') === 0, JSON.stringify(aufrufe));
    ok('[4] alter Datensatz unverändert', gleich(rec(ref), vorher), JSON.stringify(rec(ref)));
    // Dieselbe Anfrage mit demselben Idempotency-Key noch einmal: 409 ist nicht gemerkt, der Server prüft erneut
    const r2 = await kasse.handler(ev(roh, { 'Idempotency-Key': KEY }));
    ok('[4] Wiederholung mit gleichem Schlüssel prüft erneut bei SumUp (409 nicht gemerkt)',
      r2.statusCode === 409 && !(r2.headers || {})['Idempotent-Replayed'] && zaehle('GET', ck) === 2 && zaehle('POST') === 0,
      r2.statusCode + ' GET: ' + zaehle('GET', ck));
  }

  /* 5) supersedes, SumUp nicht erreichbar ----------------------------------- */
  console.log('\n[5] Neuer Checkout mit supersedes: SumUp nicht erreichbar');
  {
    const { ref, ck } = alteKasse('PENDING');
    const vorher = rec(ref);
    aufrufe.length = 0;
    const KEY = 'kasse-55555555-aaaa-4bbb-8ccc-dddddddddddd';
    const roh = kassenAnfrage({ reference: ref, checkoutId: ck });
    sumupWeg = true;
    const r = await kasse.handler(ev(roh, { 'Idempotency-Key': KEY }));
    sumupWeg = false;
    ok('[5] 503 vorheriger_unklar', r.statusCode === 503 && body(r).error === 'vorheriger_unklar', r.statusCode + ' ' + r.body);
    ok('[5] kein POST an SumUp', zaehle('POST') === 0, JSON.stringify(aufrufe));
    ok('[5] alter Datensatz unverändert pending', gleich(rec(ref), vorher), JSON.stringify(rec(ref)));
    // Gleicher Schlüssel, SumUp wieder da: 503 war nicht gemerkt, jetzt klappt es
    const r2 = await kasse.handler(ev(roh, { 'Idempotency-Key': KEY }));
    ok('[5] gleicher Schlüssel nach Störung: neue Kasse (503 nicht gemerkt)', r2.statusCode === 200 && zaehle('POST') === 1 && rec(ref).status === 'cancelled', r2.statusCode + ' ' + r2.body);
  }

  /* 6) supersedes, alter PENDING -------------------------------------------- */
  console.log('\n[6] Neuer Checkout mit supersedes: alter ist offen');
  {
    const { ref, ck } = alteKasse('PENDING');
    aufrufe.length = 0;
    const r = await neueKasse({ reference: ref, checkoutId: ck });
    const d = body(r); const a = rec(ref);
    ok('[6] neue Kasse angelegt (200)', r.statusCode === 200 && /^ck-neu-/.test(d.id) && rec(d.reference) && rec(d.reference).status === 'pending', r.statusCode + ' ' + r.body);
    ok('[6] alte Kasse vor dem Anlegen deaktiviert (DELETE vor POST)',
      zaehle('DELETE', ck) === 1 && aufrufe.findIndex((x) => x.art === 'DELETE') < aufrufe.findIndex((x) => x.art === 'POST'), JSON.stringify(aufrufe));
    ok('[6] alter Datensatz cancelled, cancelReason superseded, sumupDeaktiviert true',
      a.status === 'cancelled' && a.cancelReason === 'superseded' && a.sumupDeaktiviert === true && !!a.cancelledAt, JSON.stringify(a));
  }

  /* 7) supersedes mit falscher Checkout-ID ---------------------------------- */
  console.log('\n[7] Neuer Checkout mit supersedes: falsche Checkout-ID');
  {
    const { ref, ck } = alteKasse('PAID');
    const vorher = rec(ref);
    aufrufe.length = 0;
    const r = await neueKasse({ reference: ref, checkoutId: 'ck-geraten' });
    ok('[7] neue Kasse angelegt (200)', r.statusCode === 200 && zaehle('POST') === 1, r.statusCode + ' ' + r.body);
    ok('[7] kein GET und kein DELETE für die alte Kasse', zaehle('GET', ck) === 0 && zaehle('GET', 'ck-geraten') === 0 && zaehle('DELETE') === 0, JSON.stringify(aufrufe));
    ok('[7] alter Datensatz unverändert', gleich(rec(ref), vorher));
  }

  /* 8) giftcard-checkout und burger-pass ------------------------------------ */
  console.log('\n[8] giftcard-checkout und burger-pass');
  {
    let { ref, ck } = alteKasse('PAID', { praefix: 'GNC-GC-', rec: { kind: 'giftcard', gift: { amount: 30 }, order: undefined } });
    let vorher = rec(ref);
    aufrufe.length = 0;
    let r = await gutschein.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[8] Gutschein cancelOnly, alter PAID: bezahlt: true, Datensatz pending, kein DELETE',
      r.statusCode === 200 && body(r).bezahlt === true && body(r).cancelled === false && gleich(rec(ref), vorher) && zaehle('DELETE') === 0, r.body);
    r = await gutschein.handler(ev(gutscheinKauf({ reference: ref, checkoutId: ck })));
    ok('[8] Gutschein supersedes, alter PAID: 409 vorheriger_bezahlt, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && body(r).reference === ref && zaehle('POST') === 0 && gleich(rec(ref), vorher), r.statusCode + ' ' + r.body);

    ({ ref, ck } = alteKasse('PAID', { praefix: 'GNC-BP-', rec: { kind: 'burgerpass', bp: { email: PASS_MAIL }, order: undefined } }));
    vorher = rec(ref);
    aufrufe.length = 0;
    r = await pass.handler(ev({ action: 'abbrechen', supersedes: { reference: ref, checkoutId: ck } }));
    ok('[8] Pass abbrechen, alter PAID: bezahlt: true, Datensatz pending, kein DELETE',
      r.statusCode === 200 && body(r).bezahlt === true && body(r).cancelled === false && gleich(rec(ref), vorher) && zaehle('DELETE') === 0, r.body);
    r = await pass.handler(ev({ action: 'kaufen', email: PASS_MAIL, token: PASS_TOKEN, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[8] Pass kaufen mit supersedes, alter PAID: 409 vorheriger_bezahlt, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && body(r).reference === ref && zaehle('POST') === 0 && gleich(rec(ref), vorher), r.statusCode + ' ' + r.body);

    ({ ref, ck } = alteKasse('PENDING', { praefix: 'GNC-BP-', rec: { kind: 'burgerpass', bp: { email: PASS_MAIL }, order: undefined } }));
    aufrufe.length = 0;
    r = await pass.handler(ev({ action: 'kaufen', email: PASS_MAIL, token: PASS_TOKEN, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[8] Pass kaufen, alter PENDING: alte Kasse vor dem Anlegen deaktiviert, neue angelegt',
      r.statusCode === 200 && rec(ref).status === 'cancelled' && rec(ref).cancelReason === 'superseded'
      && aufrufe.findIndex((x) => x.art === 'DELETE') >= 0 && aufrufe.findIndex((x) => x.art === 'DELETE') < aufrufe.findIndex((x) => x.art === 'POST'),
      r.statusCode + ' ' + JSON.stringify(aufrufe));
    sumupWeg = true;
    ({ ref, ck } = alteKasse('PENDING', { praefix: 'GNC-GC-', rec: { kind: 'giftcard', gift: { amount: 30 }, order: undefined } }));
    r = await gutschein.handler(ev(gutscheinKauf({ reference: ref, checkoutId: ck })));
    sumupWeg = false;
    ok('[8] Gutschein supersedes, SumUp weg: 503 vorheriger_unklar', r.statusCode === 503 && body(r).error === 'vorheriger_unklar' && rec(ref).status === 'pending', r.statusCode + ' ' + r.body);
  }

  /* 10) Randfälle ----------------------------------------------------------- */
  console.log('\n[10] Randfälle');
  {
    // PAID, aber SumUp nennt eine andere Referenz: nichts ablösen, nichts anlegen
    let { ref, ck } = alteKasse('PAID');
    SUMUP.get(ck).ref = 'GNC-1700000000000';
    aufrufe.length = 0;
    protokoll.length = 0;
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[10] PAID mit fremder Referenz: 503 vorheriger_unklar, kein POST', r.statusCode === 503 && body(r).error === 'vorheriger_unklar' && zaehle('POST') === 0 && rec(ref).status === 'pending', r.statusCode + ' ' + r.body);
    ok('[10] PAID mit fremder Referenz: Fehlermeldung mit beiden Referenzen protokolliert (M6)',
      protokolliert('fremder Referenz', ref, 'GNC-1700000000000'), JSON.stringify(protokoll));

    // FAILED: storniert mit payStatus (seit F7 auch bei SumUp deaktiviert, siehe [15])
    ({ ref, ck } = alteKasse('FAILED'));
    aufrufe.length = 0;
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[10] FAILED: cancelled mit payStatus FAILED, DELETE versucht (F7)', body(r).cancelled === true && rec(ref).status === 'cancelled' && rec(ref).payStatus === 'FAILED' && zaehle('DELETE', ck) === 1, r.body + ' ' + JSON.stringify(rec(ref)));

    // DELETE scheitert (Nicht-2xx), SumUp meldet danach weiter PENDING: die alte
    // Kasse ist womöglich noch bezahlbar, also nicht stornieren (F6, mehr in [14])
    ({ ref, ck } = alteKasse('PENDING'));
    SUMUP.get(ck).deleteFehler = true;
    const vorherD = rec(ref);
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[10] DELETE scheitert, SumUp weiter PENDING: unklar, Datensatz bleibt pending (F6)', r.statusCode === 200 && body(r).unklar === true && body(r).cancelled === false && gleich(rec(ref), vorherD), r.body + ' ' + JSON.stringify(rec(ref)));

    // Während der SumUp-Abfrage schließt der Webhook den Vorgang ab: nicht überschreiben
    ({ ref, ck } = alteKasse('PENDING'));
    beimAbfragen = async (id) => { if (id === ck) { const x = rec(ref); x.status = 'completed'; x.completedAt = new Date().toISOString(); lege('orders', 'o:' + ref, x); } };
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    beimAbfragen = null;
    ok('[10] Datensatz ändert sich während der Abfrage: 503, completed bleibt, kein POST', r.statusCode === 503 && rec(ref).status === 'completed' && zaehle('POST') === 0, r.statusCode + ' ' + JSON.stringify(rec(ref)));

    // Fremder Schreiber genau zwischen Lesen und Schreiben: bedingtes Schreiben greift
    ({ ref, ck } = alteKasse('PENDING'));
    vorSchreiben = async (name, k) => {
      if (name === 'orders' && k === 'o:' + ref) { vorSchreiben = null; const x = rec(ref); x.status = 'completed'; lege('orders', 'o:' + ref, x); }
    };
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    vorSchreiben = null;
    ok('[10] Schreibkonflikt (onlyIfMatch): unklar, completed bleibt', body(r).unklar === true && rec(ref).status === 'completed', r.body + ' ' + JSON.stringify(rec(ref)));

    // Speicherfehler beim Lesen: unklar, keine neue Kasse
    ({ ref, ck } = alteKasse('PENDING'));
    leseStoerung = (name, k) => name === 'orders' && k === 'o:' + ref;
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    leseStoerung = null;
    ok('[10] Speicherfehler: 503 vorheriger_unklar, kein POST', r.statusCode === 503 && body(r).error === 'vorheriger_unklar' && zaehle('POST') === 0, r.statusCode + ' ' + r.body);

    // Frist: SumUp antwortet nie, der Aufruf endet trotzdem
    ok('[10] lib/kasse-abloesen.js vorhanden', !!lib);
    if (lib) {
      sumupHaengt = true;
      let t0 = Date.now();
      const st = await lib.sumupCheckout('ck-haengt', { apiKey: 'sup_sk_test_erfunden', fristMs: 60 });
      const dauer1 = Date.now() - t0;
      ({ ref, ck } = alteKasse('PENDING'));
      const vorher = rec(ref);
      t0 = Date.now();
      const e = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, { apiKey: 'sup_sk_test_erfunden', muster: /^GNC-/, grund: 'superseded', budgetMs: 120, getMs: 60, deleteMs: 60, minNachMs: 20 });
      const dauer2 = Date.now() - t0;
      sumupHaengt = false;
      ok('[10] Frist: sumupCheckout liefert null nach der Frist', st === null && dauer1 < 1000, 'Ergebnis ' + JSON.stringify(st) + ', ' + dauer1 + ' ms');
      ok('[10] Frist: kasseAbloesen liefert unklar, Datensatz unverändert', e && e.ergebnis === 'unklar' && dauer2 < 1000 && gleich(rec(ref), vorher), JSON.stringify(e) + ', ' + dauer2 + ' ms');
      const st2 = await lib.sumupCheckout(ck, { apiKey: 'sup_sk_test_erfunden' });
      ok('[10] sumupCheckout liefert { status, referenz }', st2 && st2.status === 'PENDING' && st2.referenz === ref, JSON.stringify(st2));
      const e2 = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, { apiKey: 'sup_sk_test_erfunden', muster: /^GNC-GC-/, grund: 'superseded' });
      ok('[10] Referenz passt nicht zum Muster: nichts', e2 && e2.ergebnis === 'nichts' && rec(ref).status === 'pending', JSON.stringify(e2));
    }
  }

  const vor = (a, b) => aufrufe.findIndex((x) => x.art === a) >= 0 && aufrufe.findIndex((x) => x.art === a) < aufrufe.findIndex((x) => x.art === b);
  const API = 'sup_sk_test_erfunden';

  /* 12) F4: erledigter oder stornierter Vorversuch -------------------------- */
  console.log('\n[12] Erledigter oder stornierter Vorversuch ist kein Freifahrtschein (F4)');
  {
    // Webhook war schneller: Datensatz completed, Referenz und geheime ID passen
    let { ref, ck } = alteKasse('PAID', { rec: { status: 'completed', completedAt: iso(Date.now() - 30000) } });
    let vorher = rec(ref);
    aufrufe.length = 0;
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] completed mit passender ID: 409 vorheriger_bezahlt, ohne SumUp-Abfrage, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && body(r).reference === ref
        && zaehle('GET') === 0 && zaehle('POST') === 0 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[12] cancelOnly auf completed: bezahlt: true, Datensatz unverändert',
      r.statusCode === 200 && body(r).bezahlt === true && body(r).cancelled === false && gleich(rec(ref), vorher), r.body);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: 'ck-geraten' });
    ok('[12] completed, aber falsche ID: neue Kasse wie bisher, kein GET',
      r.statusCode === 200 && zaehle('POST') === 1 && zaehle('GET') === 0 && gleich(rec(ref), vorher), r.statusCode + ' ' + r.body);

    // Storniert, aber bei SumUp nicht sicher deaktiviert: SumUp fragen
    ({ ref, ck } = alteKasse('PAID', { rec: { status: 'cancelled', cancelledAt: iso(Date.now() - 60000), cancelReason: 'superseded', sumupDeaktiviert: false } }));
    vorher = rec(ref);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] cancelled ohne sumupDeaktiviert, SumUp PAID: 409 vorheriger_bezahlt, kein POST, Datensatz unverändert',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && body(r).reference === ref
        && zaehle('GET', ck) === 1 && zaehle('POST') === 0 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('PAID', { praefix: 'GNC-GC-', rec: { kind: 'giftcard', gift: { amount: 30 }, order: undefined, status: 'abandoned', abandonedAt: iso(Date.now() - 60000) } }));
    aufrufe.length = 0;
    r = await gutschein.handler(ev(gutscheinKauf({ reference: ref, checkoutId: ck })));
    ok('[12] Gutschein abandoned (Feld sumupDeaktiviert fehlt), SumUp PAID: 409, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && zaehle('POST') === 0, r.statusCode + ' ' + r.body);

    ({ ref, ck } = alteKasse('PAID', { praefix: 'GNC-BP-', rec: { kind: 'burgerpass', bp: { email: PASS_MAIL }, order: undefined, status: 'completed', completedAt: iso(Date.now()) } }));
    aufrufe.length = 0;
    r = await pass.handler(ev({ action: 'kaufen', email: PASS_MAIL, token: PASS_TOKEN, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[12] Pass completed mit passender ID: 409, kein GET, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && zaehle('GET') === 0 && zaehle('POST') === 0, r.statusCode + ' ' + r.body);

    // Bei SumUp sicher deaktiviert oder endgültig geklärt: ohne Abfrage weiter
    ({ ref, ck } = alteKasse('PAID', { rec: { status: 'cancelled', cancelledAt: iso(Date.now() - 60000), cancelReason: 'user_back', sumupDeaktiviert: true } }));
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] cancelled mit sumupDeaktiviert: neue Kasse ohne GET',
      r.statusCode === 200 && zaehle('GET', ck) === 0 && zaehle('POST') === 1, r.statusCode + ' ' + JSON.stringify(aufrufe));
    ({ ref, ck } = alteKasse('PAID', { rec: { status: 'abandoned', abandonedAt: iso(Date.now() - 60000), payStatus: 'EXPIRED', endgueltig: true } }));
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] abandoned mit endgueltig: neue Kasse ohne GET',
      r.statusCode === 200 && zaehle('GET', ck) === 0 && zaehle('POST') === 1, r.statusCode + ' ' + JSON.stringify(aufrufe));

    // Storniert, SumUp meldet noch PENDING (DELETE ging früher schief): jetzt deaktivieren
    ({ ref, ck } = alteKasse('PENDING', { rec: { status: 'cancelled', cancelledAt: iso(Date.now() - 60000), cancelReason: 'user_back', sumupDeaktiviert: false } }));
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] cancelled, SumUp PENDING: DELETE vor POST, sumupDeaktiviert vermerkt, bleibt cancelled (user_back)',
      r.statusCode === 200 && zaehle('DELETE', ck) === 1 && vor('DELETE', 'POST') && rec(ref).status === 'cancelled'
        && rec(ref).sumupDeaktiviert === true && rec(ref).cancelReason === 'user_back',
      r.statusCode + ' ' + JSON.stringify(rec(ref)) + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('EXPIRED', { rec: { status: 'abandoned', abandonedAt: iso(Date.now() - 60000), payStatus: 'PENDING' } }));
    vorher = rec(ref);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] abandoned, SumUp EXPIRED: neue Kasse, kein DELETE, Datensatz unverändert',
      r.statusCode === 200 && zaehle('GET', ck) === 1 && zaehle('DELETE') === 0 && zaehle('POST') === 1 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('PENDING', { rec: { status: 'cancelled', cancelledAt: iso(Date.now() - 60000), cancelReason: 'superseded', sumupDeaktiviert: false } }));
    aufrufe.length = 0;
    sumupWeg = true;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    sumupWeg = false;
    ok('[12] cancelled, SumUp nicht erreichbar: 503 vorheriger_unklar, kein POST',
      r.statusCode === 503 && body(r).error === 'vorheriger_unklar' && zaehle('POST') === 0, r.statusCode + ' ' + r.body);

    ({ ref, ck } = alteKasse('PAID', { rec: { status: 'refunded', refundedAt: iso(Date.now() - 60000) } }));
    vorher = rec(ref);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[12] refunded: neue Kasse wie bisher, kein GET',
      r.statusCode === 200 && zaehle('GET', ck) === 0 && zaehle('POST') === 1 && gleich(rec(ref), vorher), r.statusCode + ' ' + r.body);
  }

  /* 13) F5: Speicherfehler nach geklärter Lage ------------------------------ */
  console.log('\n[13] Speicherfehler nach von SumUp bestätigter Schließung blockiert nicht (F5)');
  {
    let { ref, ck } = alteKasse('PENDING');
    vorSchreiben = async (name, k) => { if (name === 'orders' && k === 'o:' + ref) throw new Error('Speicher gestört'); };
    aufrufe.length = 0; protokoll.length = 0;
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    vorSchreiben = null;
    ok('[13] DELETE ok, Schreiben wirft: neue Kasse wird angelegt (200)',
      r.statusCode === 200 && zaehle('DELETE', ck) === 1 && zaehle('POST') === 1 && SUMUP.get(ck).status === 'EXPIRED',
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));
    ok('[13] … alter Datensatz bleibt pending (räumt der Abgleich auf), Fehler mit Referenz protokolliert',
      rec(ref).status === 'pending' && protokolliert(ref), JSON.stringify(rec(ref)) + ' ' + JSON.stringify(protokoll));

    ({ ref, ck } = alteKasse('EXPIRED'));
    vorSchreiben = async (name, k) => { if (name === 'orders' && k === 'o:' + ref) throw new Error('Speicher gestört'); };
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    vorSchreiben = null;
    ok('[13] EXPIRED, Schreiben wirft: storniert (cancelled: true), Datensatz unverändert',
      r.statusCode === 200 && body(r).cancelled === true && body(r).unklar === false && rec(ref).status === 'pending', r.body);

    // Schon das Lesen scheitert: unklar (keine neue Kasse)
    ({ ref, ck } = alteKasse('PENDING'));
    leseStoerung = (name, k) => name === 'orders' && k === 'o:' + ref;
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    leseStoerung = null;
    ok('[13] Lesen scheitert: 503 vorheriger_unklar, kein GET, kein POST',
      r.statusCode === 503 && zaehle('GET', ck) === 0 && zaehle('POST') === 0, r.statusCode + ' ' + r.body);
  }

  /* 14) F6: Fenster zwischen Statusabfrage und DELETE ----------------------- */
  console.log('\n[14] DELETE scheitert: noch einmal bei SumUp fragen (F6)');
  {
    let { ref, ck } = alteKasse('PENDING');
    Object.assign(SUMUP.get(ck), { deleteFehler: true, statusFolge: ['PENDING', 'PAID'] });
    let vorher = rec(ref);
    aufrufe.length = 0;
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[14] DELETE scheitert, zweites GET PAID: 409 vorheriger_bezahlt, kein POST, Datensatz pending',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && body(r).reference === ref
        && zaehle('GET', ck) === 2 && zaehle('DELETE', ck) === 1 && zaehle('POST') === 0 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('PENDING'));
    SUMUP.get(ck).deleteFehler = true;
    vorher = rec(ref);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[14] DELETE scheitert, zweites GET PENDING: 503 vorheriger_unklar, kein POST, Datensatz pending',
      r.statusCode === 503 && body(r).error === 'vorheriger_unklar' && zaehle('GET', ck) === 2 && zaehle('POST') === 0 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('PENDING'));
    Object.assign(SUMUP.get(ck), { deleteFehler: true, statusFolge: ['PENDING', 'NETZ'] });
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[14] DELETE scheitert, zweites GET nicht erreichbar: 503, kein POST',
      r.statusCode === 503 && zaehle('POST') === 0 && rec(ref).status === 'pending', r.statusCode + ' ' + r.body);

    ({ ref, ck } = alteKasse('PENDING'));
    Object.assign(SUMUP.get(ck), { deleteFehler: true, statusFolge: ['PENDING', 'EXPIRED'] });
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[14] DELETE scheitert, zweites GET EXPIRED: neue Kasse, alter cancelled mit payStatus EXPIRED, sumupDeaktiviert false',
      r.statusCode === 200 && zaehle('POST') === 1 && rec(ref).status === 'cancelled' && rec(ref).payStatus === 'EXPIRED' && rec(ref).sumupDeaktiviert === false,
      r.statusCode + ' ' + JSON.stringify(rec(ref)));
  }

  /* 15) F7: FAILED ebenfalls deaktivieren ----------------------------------- */
  console.log('\n[15] FAILED wird bei SumUp deaktiviert (F7)');
  {
    let { ref, ck } = alteKasse('FAILED');
    aufrufe.length = 0;
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[15] FAILED: DELETE vor POST, alter cancelled mit payStatus FAILED und sumupDeaktiviert true',
      r.statusCode === 200 && zaehle('DELETE', ck) === 1 && vor('DELETE', 'POST') && rec(ref).status === 'cancelled'
        && rec(ref).payStatus === 'FAILED' && rec(ref).sumupDeaktiviert === true,
      r.statusCode + ' ' + JSON.stringify(rec(ref)) + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('FAILED'));
    SUMUP.get(ck).deleteFehler = true;
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[15] FAILED, DELETE scheitert, erneut FAILED: storniert, neue Kasse, sumupDeaktiviert false',
      r.statusCode === 200 && zaehle('GET', ck) === 2 && zaehle('POST') === 1 && rec(ref).status === 'cancelled'
        && rec(ref).payStatus === 'FAILED' && rec(ref).sumupDeaktiviert === false,
      r.statusCode + ' ' + JSON.stringify(rec(ref)) + ' ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('FAILED'));
    Object.assign(SUMUP.get(ck), { deleteFehler: true, statusFolge: ['FAILED', 'PAID'] });
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[15] FAILED, DELETE scheitert, zweiter Versuch inzwischen PAID: 409, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && zaehle('POST') === 0 && rec(ref).status === 'pending', r.statusCode + ' ' + r.body);
  }

  /* 16) F8: Zeitbudget ------------------------------------------------------ */
  console.log('\n[16] Zeitbudget für Ablösung und Kassen-Anlage (F8)');
  if (lib && lib.ZEIT && lib.anlegeFrist) {
    const Z = lib.ZEIT;
    ok('[16] Vorgaben: Ablösung 5 s, GET 2,5 s, DELETE 2 s, erneutes GET ab 0,8 s, Anlegen bis 9 s, mindestens 3 s',
      Z.budgetMs === 5000 && Z.getMs === 2500 && Z.deleteMs === 2000 && Z.minNachMs === 800 && Z.anlegenBisMs === 9000 && Z.anlegenMinMs === 3000,
      JSON.stringify(Z));
    const t = 1765000000000;
    ok('[16] anlegeFrist: Restzeit bis 9 s seit Handlerbeginn, mindestens 3 s',
      lib.anlegeFrist(t, t) === 9000 && lib.anlegeFrist(t, t + 1500) === 7500 && lib.anlegeFrist(t, t + 7000) === 3000 && lib.anlegeFrist(t, t + 20000) === 3000,
      [0, 1500, 7000, 20000].map((d) => lib.anlegeFrist(t, t + d)).join('/'));

    // Maßstab 1:10, damit der Test keine echten Sekunden wartet
    const klein = { apiKey: API, muster: /^GNC-/, grund: 'superseded', budgetMs: 500, getMs: 250, deleteMs: 200, minNachMs: 80 };
    let { ref, ck } = alteKasse('PENDING');
    verzoegerung = (art, id) => (id === ck && art === 'GET' ? 'haengt' : 0);
    aufrufe.length = 0;
    let t0 = Date.now();
    let e = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, klein);
    let dauer = Date.now() - t0;
    verzoegerung = null;
    ok('[16] GET hängt: unklar nach der GET-Frist (~250 ms), Datensatz pending',
      e.ergebnis === 'unklar' && dauer >= 230 && dauer < 450 && rec(ref).status === 'pending', JSON.stringify(e) + ', ' + dauer + ' ms');

    ({ ref, ck } = alteKasse('PENDING'));
    SUMUP.get(ck).statusFolge = ['PENDING', 'EXPIRED'];
    verzoegerung = (art, id) => (id === ck && art === 'DELETE' ? 'haengt' : 0);
    aufrufe.length = 0;
    t0 = Date.now();
    e = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, klein);
    dauer = Date.now() - t0;
    verzoegerung = null;
    ok('[16] DELETE hängt: nach der DELETE-Frist erneut GET mit der Restzeit, EXPIRED → storniert',
      e.ergebnis === 'storniert' && zaehle('GET', ck) === 2 && zaehle('DELETE', ck) === 1 && dauer >= 180 && dauer < 550 && rec(ref).status === 'cancelled',
      JSON.stringify(e) + ', ' + dauer + ' ms, ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('PENDING'));
    verzoegerung = (art, id) => (id === ck && art === 'GET' ? 240 : (id === ck && art === 'DELETE' ? 'haengt' : 0));
    aufrufe.length = 0;
    t0 = Date.now();
    e = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, klein);
    dauer = Date.now() - t0;
    verzoegerung = null;
    ok('[16] GET langsam, DELETE hängt: Restzeit unter 0,8 s (Maßstab) → unklar ohne zweites GET, Gesamtdauer unter 5,5 s (Maßstab)',
      e.ergebnis === 'unklar' && zaehle('GET', ck) === 1 && dauer < 550 && rec(ref).status === 'pending',
      JSON.stringify(e) + ', ' + dauer + ' ms, ' + JSON.stringify(aufrufe));

    ({ ref, ck } = alteKasse('PENDING'));
    verzoegerung = () => 'haengt';
    t0 = Date.now();
    e = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, klein);
    dauer = Date.now() - t0;
    verzoegerung = null;
    ok('[16] SumUp hängt ganz: unklar, Gesamtdauer unter dem Budget', e.ergebnis === 'unklar' && dauer < 550, JSON.stringify(e) + ', ' + dauer + ' ms');

    // Anlegen der Kasse: POST hängt → 5xx nach der Frist (Maßstab: bis 400 ms, mindestens 150 ms)
    const zeitVorher = { ...Z };
    Object.assign(Z, { anlegenBisMs: 400, anlegenMinMs: 150 });
    verzoegerung = (art) => (art === 'POST' ? 'haengt' : 0);
    const KEY = 'kasse-16161616-aaaa-4bbb-8ccc-dddddddddddd';
    const roh = kassenAnfrage(null);
    aufrufe.length = 0;
    t0 = Date.now();
    let r = await kasse.handler(ev(roh, { 'Idempotency-Key': KEY }));
    dauer = Date.now() - t0;
    ok('[16] sumup-checkout: POST hängt → 5xx nach der Anlege-Frist, kein Datensatz',
      r.statusCode >= 500 && zaehle('POST') === 1 && dauer >= 380 && dauer < 900 && !rec(roh.reference),
      r.statusCode + ' ' + r.body + ', ' + dauer + ' ms');
    verzoegerung = null;
    r = await kasse.handler(ev(roh, { 'Idempotency-Key': KEY }));
    ok('[16] … Idempotenz-Marke gelöscht: gleicher Schlüssel legt die Kasse jetzt an',
      r.statusCode === 200 && !(r.headers || {})['Idempotent-Replayed'] && rec(roh.reference) && rec(roh.reference).status === 'pending',
      r.statusCode + ' ' + r.body);
    verzoegerung = (art) => (art === 'POST' ? 'haengt' : 0);
    t0 = Date.now();
    r = await gutschein.handler(ev(gutscheinKauf(null)));
    dauer = Date.now() - t0;
    ok('[16] giftcard-checkout: POST hängt → 5xx nach der Anlege-Frist', r.statusCode >= 500 && dauer < 900, r.statusCode + ' ' + r.body + ', ' + dauer + ' ms');
    t0 = Date.now();
    r = await pass.handler(ev({ action: 'kaufen', email: PASS_MAIL, token: PASS_TOKEN }));
    dauer = Date.now() - t0;
    ok('[16] burger-pass: POST hängt → 5xx nach der Anlege-Frist', r.statusCode >= 500 && dauer < 900, r.statusCode + ' ' + r.body + ', ' + dauer + ' ms');
    verzoegerung = null;
    Object.assign(Z, zeitVorher);
  } else {
    ok('[16] lib/kasse-abloesen.js exportiert ZEIT und anlegeFrist', false);
  }

  /* 17) F9: im Dashboard erstattete Zahlung --------------------------------- */
  console.log('\n[17] Erstattung im SumUp-Dashboard (F9)');
  {
    const erst = async (tx) => {
      SUMUP.set('ck-tx', { status: 'PAID', ref: 'GNC-1765999000000', transactions: tx });
      return lib.sumupCheckout('ck-tx', { apiKey: API });
    };
    let s = await erst([{ id: 't1', status: 'SUCCESSFUL', simple_status: 'REFUNDED' }]);
    ok('[17] sumupCheckout: simple_status REFUNDED → erstattet', s && s.status === 'PAID' && s.erstattet === true, JSON.stringify(s));
    s = await erst([{ id: 't1', status: 'refunded' }]);
    ok('[17] sumupCheckout: status refunded (klein) → erstattet', s && s.erstattet === true, JSON.stringify(s));
    s = await erst([{ id: 't1', status: 'CANCELLED' }]);
    ok('[17] sumupCheckout: Transaktionen, aber keine erfolgreiche → erstattet', s && s.erstattet === true, JSON.stringify(s));
    s = await erst([{ id: 't0', status: 'FAILED' }, { id: 't1', status: 'SUCCESSFUL' }]);
    ok('[17] sumupCheckout: erfolgreiche Transaktion ohne Erstattung → nicht erstattet', s && s.erstattet === false, JSON.stringify(s));
    s = await erst([{ id: 't1', simple_status: 'PAID_OUT' }]);
    ok('[17] sumupCheckout: nur simple_status PAID_OUT (ausgezahlt) → nicht erstattet', s && s.erstattet === false, JSON.stringify(s));
    s = await erst([]);
    ok('[17] sumupCheckout: keine Transaktionen → nicht erstattet', s && s.erstattet === false, JSON.stringify(s));
    s = await erst(undefined);
    ok('[17] sumupCheckout: Feld transactions fehlt → nicht erstattet', s && s.erstattet === false, JSON.stringify(s));

    const { ref, ck } = alteKasse('PAID');
    SUMUP.get(ck).transactions = [{ id: 't9', status: 'SUCCESSFUL', simple_status: 'REFUNDED' }];
    aufrufe.length = 0; protokoll.length = 0;
    const r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[17] Ablösung: PAID, aber erstattet → storniert, neue Kasse, kein DELETE',
      r.statusCode === 200 && zaehle('POST') === 1 && zaehle('DELETE') === 0, r.statusCode + ' ' + r.body);
    ok('[17] … alter Datensatz cancelled, payStatus REFUNDED, endgueltig, Fehler mit Referenz protokolliert',
      rec(ref).status === 'cancelled' && rec(ref).payStatus === 'REFUNDED' && rec(ref).endgueltig === true && protokolliert(ref),
      JSON.stringify(rec(ref)) + ' ' + JSON.stringify(protokoll));
  }

  /* 9) orders-reconcile: Nachprüfung ---------------------------------------- */
  console.log('\n[9] orders-reconcile prüft stornierte und abgebrochene Vorgänge nach');
  for (const k of [...daten.keys()]) if (k.startsWith('orders|')) daten.delete(k);
  const jetzt = Date.now();
  const vorgang = (status, ck, sumupStatus, felder) => {
    const ref = neueRef();
    if (ck) SUMUP.set(ck, { status: sumupStatus, ref });
    lege('orders', 'o:' + ref, { status, createdAt: iso(jetzt - 4 * 24 * STUNDE), checkoutId: ck, zahlweg: 'weiterleitung', order: bestellung(ref), ...felder });
    return ref;
  };
  const refBezahlt = vorgang('cancelled', 'ck-r-bezahlt', 'PAID', { cancelledAt: iso(jetzt - STUNDE), cancelReason: 'user_back' });
  const refAlt = vorgang('cancelled', 'ck-r-alt', 'PAID', { cancelledAt: iso(jetzt - 3 * 24 * STUNDE), cancelReason: 'user_back' });
  const refFrisch = vorgang('cancelled', 'ck-r-frisch', 'PAID', { cancelledAt: iso(jetzt - STUNDE), cancelReason: 'superseded', nachgeprueftAt: iso(jetzt - 5 * 60000) });
  const refAbgelaufen = vorgang('abandoned', 'ck-r-expired', 'EXPIRED', { abandonedAt: iso(jetzt - 2 * STUNDE), payStatus: 'PENDING' });
  const refOffen = vorgang('cancelled', 'ck-r-offen', 'PENDING', { cancelledAt: iso(jetzt - 2 * STUNDE), cancelReason: 'user_back' });
  const refOhne = vorgang('cancelled', null, null, { cancelledAt: iso(jetzt - STUNDE), cancelReason: 'eingabe' });
  const vorherAlt = rec(refAlt), vorherFrisch = rec(refFrisch), vorherOhne = rec(refOhne);
  aufrufe.length = 0;
  let lauf = body(await abgleich.handler({}));
  const webhook = aufrufe.filter((a) => a.art === 'WEBHOOK');
  ok('[9] cancelled vor 1 h, SumUp PAID: Webhook intern angestoßen mit { id }',
    webhook.length === 1 && JSON.parse(webhook[0].body).id === 'ck-r-bezahlt' && !!(webhook[0].kopf || {})['x-gnc-intern'], JSON.stringify(webhook));
  ok('[9] … Webhook belebt den Vorgang und löst die Bestätigung aus', rec(refBezahlt).status === 'pending' && !!rec(refBezahlt).revivedAt && zaehle('MAIL') === 1, JSON.stringify(rec(refBezahlt)));
  ok('[9] cancelled vor 3 Tagen: nicht geprüft', zaehle('GET', 'ck-r-alt') === 0 && gleich(rec(refAlt), vorherAlt));
  ok('[9] cancelled, vor 5 Minuten schon nachgeprüft: nicht erneut', zaehle('GET', 'ck-r-frisch') === 0 && gleich(rec(refFrisch), vorherFrisch));
  ok('[9] abandoned mit EXPIRED: endgueltig true, payStatus EXPIRED', rec(refAbgelaufen).endgueltig === true && rec(refAbgelaufen).payStatus === 'EXPIRED' && rec(refAbgelaufen).status === 'abandoned', JSON.stringify(rec(refAbgelaufen)));
  ok('[9] cancelled, SumUp PENDING: nur nachgeprueftAt gesetzt', rec(refOffen).status === 'cancelled' && !!rec(refOffen).nachgeprueftAt && !rec(refOffen).endgueltig, JSON.stringify(rec(refOffen)));
  ok('[9] cancelled ohne checkoutId: nicht geprüft', gleich(rec(refOhne), vorherOhne));
  ok('[9] Ergebnis nennt nachgeprueft und reconciled', lauf.nachgeprueft === 3 && lauf.reconciled === 1, JSON.stringify(lauf));
  // Zweiter Lauf, 20 Minuten später: der endgültige Fall bleibt draußen
  const spaeter = rec(refAbgelaufen); spaeter.nachgeprueftAt = iso(jetzt - 20 * 60000); lege('orders', 'o:' + refAbgelaufen, spaeter);
  const offen2 = rec(refOffen); offen2.nachgeprueftAt = iso(jetzt - 20 * 60000); lege('orders', 'o:' + refOffen, offen2);
  aufrufe.length = 0;
  lauf = body(await abgleich.handler({}));
  ok('[9] nächster Lauf: endgültig geklärter Vorgang nicht mehr geprüft', zaehle('GET', 'ck-r-expired') === 0, JSON.stringify(aufrufe));
  ok('[9] nächster Lauf: offener stornierter Vorgang nach 15 Minuten wieder geprüft', zaehle('GET', 'ck-r-offen') === 1, JSON.stringify(aufrufe));

  /* 11) Vorrang der offenen Vorgänge ---------------------------------------- */
  console.log('\n[11] Abgleich: offene Vorgänge zuerst, Nachprüfung zählt gegen die Höchstzahl');
  for (const k of [...daten.keys()]) if (k.startsWith('orders|')) daten.delete(k);
  const MAX = 40;   // MAX_CHECKS_PER_RUN in orders-reconcile.js
  const refNach = vorgang('cancelled', 'ck-v-nach', 'PAID', { cancelledAt: iso(jetzt - STUNDE), cancelReason: 'user_back' });
  const offene = [];
  for (let i = 0; i < MAX; i++) offene.push(vorgang('pending', 'ck-v-' + i, 'PENDING', { createdAt: iso(jetzt - 10 * 60000) }));
  aufrufe.length = 0;
  lauf = body(await abgleich.handler({}));
  ok('[11] 40 offene Vorgänge verbrauchen alle Prüfungen: Nachprüfung wartet', zaehle('GET', 'ck-v-nach') === 0 && zaehle('GET') === MAX && lauf.nachgeprueft === 0, JSON.stringify(lauf) + ' GET: ' + zaehle('GET'));
  for (const r of offene) { const x = rec(r); x.status = 'completed'; x.completedAt = iso(jetzt); lege('orders', 'o:' + r, x); }
  aufrufe.length = 0;
  lauf = body(await abgleich.handler({}));
  ok('[11] ohne offene Vorgänge: Nachprüfung läuft, Webhook angestoßen', zaehle('GET', 'ck-v-nach') >= 1 && zaehle('WEBHOOK') === 1 && lauf.nachgeprueft === 1, JSON.stringify(lauf));
  ok('[11] … und der Vorgang ist wiederbelebt', rec(refNach).status === 'pending' && !!rec(refNach).revivedAt);

  /* 18) Abgleich: FAILED deaktivieren (F7), Erstattung (F9) ----------------- */
  console.log('\n[18] Abgleich: FAILED bei SumUp deaktivieren (F7), Erstattung nicht wiederbeleben (F9)');
  for (const k of [...daten.keys()]) if (k.startsWith('orders|')) daten.delete(k);
  {
    const refErstattet = vorgang('cancelled', 'ck-n-erstattet', 'PAID', { cancelledAt: iso(jetzt - STUNDE), cancelReason: 'user_back' });
    SUMUP.get('ck-n-erstattet').transactions = [{ id: 't5', status: 'SUCCESSFUL', simple_status: 'REFUNDED' }];
    const refFailedOk = vorgang('abandoned', 'ck-n-failed-ok', 'FAILED', { abandonedAt: iso(jetzt - STUNDE), payStatus: 'FAILED' });
    const refFailedNein = vorgang('cancelled', 'ck-n-failed-nein', 'FAILED', { cancelledAt: iso(jetzt - STUNDE), cancelReason: 'superseded' });
    SUMUP.get('ck-n-failed-nein').deleteFehler = true;
    aufrufe.length = 0; protokoll.length = 0;
    lauf = body(await abgleich.handler({}));
    ok('[18] PAID mit REFUNDED-Transaktion: kein Webhook, endgueltig, payStatus REFUNDED, Status bleibt',
      zaehle('WEBHOOK') === 0 && rec(refErstattet).endgueltig === true && rec(refErstattet).payStatus === 'REFUNDED' && rec(refErstattet).status === 'cancelled',
      JSON.stringify(rec(refErstattet)) + ' ' + JSON.stringify(aufrufe.filter((a) => a.art === 'WEBHOOK')));
    ok('[18] … Fehlermeldung mit Referenz protokolliert', protokolliert(refErstattet), JSON.stringify(protokoll));
    ok('[18] FAILED: DELETE versucht; gelungen → endgueltig, sumupDeaktiviert true',
      zaehle('DELETE', 'ck-n-failed-ok') === 1 && rec(refFailedOk).endgueltig === true && rec(refFailedOk).sumupDeaktiviert === true && rec(refFailedOk).payStatus === 'FAILED',
      JSON.stringify(rec(refFailedOk)));
    ok('[18] FAILED, DELETE scheitert: nicht endgueltig, payStatus FAILED, nachgeprueftAt gesetzt',
      zaehle('DELETE', 'ck-n-failed-nein') === 1 && !rec(refFailedNein).endgueltig && rec(refFailedNein).payStatus === 'FAILED' && !!rec(refFailedNein).nachgeprueftAt,
      JSON.stringify(rec(refFailedNein)));
    const x = rec(refFailedNein); x.nachgeprueftAt = iso(jetzt - 20 * 60000); lege('orders', 'o:' + refFailedNein, x);
    aufrufe.length = 0;
    lauf = body(await abgleich.handler({}));
    ok('[18] nächster Fälligkeitstermin: FAILED ohne Deaktivierung wieder geprüft, geklärte nicht',
      zaehle('GET', 'ck-n-failed-nein') === 1 && zaehle('DELETE', 'ck-n-failed-nein') === 1 && zaehle('GET', 'ck-n-failed-ok') === 0 && zaehle('GET', 'ck-n-erstattet') === 0,
      JSON.stringify(aufrufe));
  }

  /* 19) F1: Sperren ol:<ref> aufräumen -------------------------------------- */
  console.log('\n[19] Abgleich räumt die Bestätigungssperren ol:<ref> mit auf (F1)');
  for (const k of [...daten.keys()]) if (k.startsWith('orders|')) daten.delete(k);
  {
    const TAG = 24 * STUNDE;
    const mitSperre = (status, felder, sperreAlter) => {
      const ref = neueRef();
      lege('orders', 'o:' + ref, { status, createdAt: iso(jetzt - 200 * TAG), checkoutId: null, order: bestellung(ref), ...felder });
      lege('orders', 'ol:' + ref, { at: jetzt - (sperreAlter || 100 * TAG) });
      return ref;
    };
    const refC = mitSperre('completed', { completedAt: iso(jetzt - 100 * TAG) });
    const refX = mitSperre('cancelled', { cancelledAt: iso(jetzt - 20 * TAG) });
    const refA = mitSperre('abandoned', { abandonedAt: iso(jetzt - 20 * TAG) });
    const refR = mitSperre('refunded', { refundedAt: iso(jetzt - 100 * TAG) });
    const refJung = mitSperre('completed', { completedAt: iso(jetzt - TAG) });
    const waiseAlt = neueRef(); lege('orders', 'ol:' + waiseAlt, { at: jetzt - 15 * TAG });
    const waiseJung = neueRef(); lege('orders', 'ol:' + waiseJung, { at: jetzt - 13 * TAG });
    const waiseOhneZeit = neueRef(); lege('orders', 'ol:' + waiseOhneZeit, {});
    lege('orders', 'rev:2026-01-01', { oCount: 1, oTotal: 16 });
    ok('[19] Präfix o: passt nicht auf ol: (list({ prefix: "o:" }) sieht keine Sperren)',
      !('ol:' + refC).startsWith('o:') && (await ablage('orders').list({ prefix: 'o:' })).blobs.every((b) => !b.key.startsWith('ol:')));
    aufrufe.length = 0;
    lauf = body(await abgleich.handler({}));
    const da = (k) => daten.has('orders|' + k);
    ok('[19] completed > 90 Tage: o: und ol: gelöscht', !da('o:' + refC) && !da('ol:' + refC));
    ok('[19] cancelled > 14 Tage: o: und ol: gelöscht', !da('o:' + refX) && !da('ol:' + refX));
    ok('[19] abandoned > 14 Tage: o: und ol: gelöscht', !da('o:' + refA) && !da('ol:' + refA));
    ok('[19] refunded > 90 Tage: o: und ol: gelöscht', !da('o:' + refR) && !da('ol:' + refR));
    ok('[19] junge Bestellung: o: und ol: bleiben', da('o:' + refJung) && da('ol:' + refJung));
    ok('[19] verwaiste Sperre älter als 14 Tage: gelöscht', !da('ol:' + waiseAlt));
    ok('[19] verwaiste Sperre jünger als 14 Tage: bleibt', da('ol:' + waiseJung));
    ok('[19] verwaiste Sperre ohne Zeitstempel: gelöscht', !da('ol:' + waiseOhneZeit));
    ok('[19] andere Einträge (rev:) unberührt, keine SumUp-Abfrage, keine Fehler',
      da('rev:2026-01-01') && zaehle('GET') === 0 && lauf.errors === 0 && lauf.cleaned === 4, JSON.stringify(lauf));
    ok('[19] Ergebnis nennt die gelöschten Sperren', lauf.sperren === 6, JSON.stringify(lauf));

    // Löschen der Sperre scheitert: still schlucken, die Bestellung ist trotzdem weg
    const refS = mitSperre('cancelled', { cancelledAt: iso(jetzt - 20 * TAG) });
    loeschStoerung = (name, k) => name === 'orders' && k === 'ol:' + refS;
    lauf = body(await abgleich.handler({}));
    loeschStoerung = null;
    ok('[19] Löschen der Sperre scheitert: o: trotzdem gelöscht, kein Abbruch, kein Fehlerzähler',
      !da('o:' + refS) && da('ol:' + refS) && lauf.ok === true && lauf.errors === 0, JSON.stringify(lauf));
    lauf = body(await abgleich.handler({}));
    ok('[19] … nächster Lauf räumt die nun verwaiste Sperre ab', !da('ol:' + refS), JSON.stringify(lauf));
  }

  /* 20) Gesamtprüfung Minor 1: Erstattung nur mit bekanntem Statuswert ---- */
  console.log('\n[20] Erstattung nur, wenn eine Transaktion einen bekannten Status trägt (Gesamtprüfung Minor 1)');
  {
    const erst = async (tx) => {
      SUMUP.set('ck-tx20', { status: 'PAID', ref: 'GNC-1765999100000', transactions: tx });
      return lib.sumupCheckout('ck-tx20', { apiKey: API });
    };
    let s = await erst([{ id: 't1' }]);
    ok('[20] Transaktion ohne status und simple_status → nicht erstattet', s && s.status === 'PAID' && s.erstattet === false, JSON.stringify(s));
    s = await erst([{ id: 't1', status: null, simple_status: '' }, 'kaputt', null]);
    ok('[20] leere Felder, kaputte Einträge → nicht erstattet', s && s.erstattet === false, JSON.stringify(s));
    s = await erst([{ id: 't1', status: 'PENDING' }]);
    ok('[20] nur unbekannter Wert (PENDING) → nicht erstattet', s && s.erstattet === false, JSON.stringify(s));
    s = await erst([{ id: 't1', status: 'cancelled' }]);
    ok('[20] CANCELLED (klein) ohne erfolgreiche → erstattet wie bisher', s && s.erstattet === true, JSON.stringify(s));
    s = await erst([{ id: 't1', simple_status: 'Failed' }]);
    ok('[20] FAILED (gemischt) ohne erfolgreiche → erstattet wie bisher', s && s.erstattet === true, JSON.stringify(s));
    s = await erst([{ id: 't1' }, { id: 't2', simple_status: 'REFUNDED' }]);
    ok('[20] REFUNDED neben einer Transaktion ohne Felder → erstattet', s && s.erstattet === true, JSON.stringify(s));

    // Ablösung: PAID mit Transaktionen ohne Statusfelder ist bezahlt, nicht erstattet
    const { ref, ck } = alteKasse('PAID');
    SUMUP.get(ck).transactions = [{ id: 't20' }];
    const vorher = rec(ref);
    aufrufe.length = 0;
    const r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[20] Ablösung: PAID, Transaktion ohne Status → 409 vorheriger_bezahlt, keine neue Kasse, Datensatz unverändert',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && zaehle('POST') === 0 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(rec(ref)));
  }

  /* 21) Gesamtprüfung Minor 2: 404 und Vorversuche älter als 48 h ---------- */
  console.log('\n[21] SumUp kennt die alte Kasse nicht (404) oder der Vorversuch ist älter als 48 h (Gesamtprüfung Minor 2)');
  {
    // a) pending, SumUp antwortet 404
    let { ref, ck } = alteKasse('PENDING');
    SUMUP.delete(ck);
    aufrufe.length = 0;
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[21] pending, Status-GET 404: neue Kasse (200), kein DELETE',
      r.statusCode === 200 && zaehle('GET', ck) === 1 && zaehle('DELETE') === 0 && zaehle('POST') === 1, r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));
    ok('[21] … alter Datensatz cancelled (superseded), payStatus NOT_FOUND',
      rec(ref).status === 'cancelled' && rec(ref).cancelReason === 'superseded' && rec(ref).payStatus === 'NOT_FOUND', JSON.stringify(rec(ref)));

    // cancelOnly mit 404: storniert
    ({ ref, ck } = alteKasse('PENDING'));
    SUMUP.delete(ck);
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[21] cancelOnly, Status-GET 404: cancelled: true, unklar: false',
      r.statusCode === 200 && body(r).cancelled === true && body(r).unklar === false && rec(ref).status === 'cancelled', r.body);

    // b) cancelled ohne sumupDeaktiviert, SumUp 404: weiter wie EXPIRED, Datensatz bleibt
    ({ ref, ck } = alteKasse('PENDING', { rec: { status: 'cancelled', cancelledAt: iso(Date.now() - 60000), cancelReason: 'superseded', sumupDeaktiviert: false } }));
    SUMUP.delete(ck);
    let vorher = rec(ref);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[21] cancelled, Status-GET 404: neue Kasse, Datensatz unverändert',
      r.statusCode === 200 && zaehle('POST') === 1 && gleich(rec(ref), vorher), r.statusCode + ' ' + r.body);

    // c) Gutschein und Pass: 404 sperrt den Kauf nicht
    ({ ref, ck } = alteKasse('PENDING', { praefix: 'GNC-GC-', rec: { kind: 'giftcard', gift: { amount: 30 }, order: undefined, status: 'abandoned', abandonedAt: iso(Date.now() - 60000) } }));
    SUMUP.delete(ck);
    aufrufe.length = 0;
    r = await gutschein.handler(ev(gutscheinKauf({ reference: ref, checkoutId: ck })));
    ok('[21] Gutschein abandoned, Status-GET 404: neue Kasse statt 503', r.statusCode === 200 && zaehle('POST') === 1, r.statusCode + ' ' + r.body);
    ({ ref, ck } = alteKasse('PENDING', { praefix: 'GNC-BP-', rec: { kind: 'burgerpass', bp: { email: PASS_MAIL }, order: undefined } }));
    SUMUP.delete(ck);
    aufrufe.length = 0;
    r = await pass.handler(ev({ action: 'kaufen', email: PASS_MAIL, token: PASS_TOKEN, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[21] Pass pending, Status-GET 404: neue Kasse statt 503', r.statusCode === 200 && zaehle('POST') === 1 && rec(ref).status === 'cancelled', r.statusCode + ' ' + r.body);

    // DELETE scheitert, erneute Abfrage 404: geschlossen
    ({ ref, ck } = alteKasse('PENDING'));
    SUMUP.get(ck).deleteFehler = true;
    beimAbfragen = null;
    const ckZweit = ck;
    let geloescht = false;
    const altFetch = global.fetch;
    global.fetch = async (url, opts = {}) => {
      const res = await altFetch(url, opts);
      if (!geloescht && String(opts.method || 'GET').toUpperCase() === 'DELETE' && String(url).endsWith('/' + ckZweit)) { geloescht = true; SUMUP.delete(ckZweit); }
      return res;
    };
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    global.fetch = altFetch;
    ok('[21] DELETE scheitert, erneute Abfrage 404: neue Kasse, Datensatz cancelled mit payStatus NOT_FOUND',
      r.statusCode === 200 && zaehle('GET', ck) === 2 && rec(ref).status === 'cancelled' && rec(ref).payStatus === 'NOT_FOUND',
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(rec(ref)));

    // SumUp antwortet 500: weiter unklar (kein Freifahrtschein)
    ({ ref, ck } = alteKasse('PENDING'));
    verzoegerung = null;
    const altFetch2 = global.fetch;
    global.fetch = async (url, opts = {}) => (String(url).endsWith('/checkouts/' + ck) ? antwort(500, { message: 'kaputt' }) : altFetch2(url, opts));
    r = await neueKasse({ reference: ref, checkoutId: ck });
    global.fetch = altFetch2;
    ok('[21] Status-GET 500: weiter 503 vorheriger_unklar, Datensatz pending', r.statusCode === 503 && rec(ref).status === 'pending', r.statusCode + ' ' + r.body);

    // d) Vorversuch älter als 48 h (zweite Nachbesserung, Punkt 1): SumUp wird
    //    weiter gefragt, PAID bleibt erkannt. Nur ein unklarer Stand (nicht
    //    erreichbar, Zeitablauf, sonstige Nicht-2xx) zählt dann als „nichts“,
    //    damit ein Kauf nie tagelang gesperrt ist.
    const alt49 = iso(Date.now() - 49 * STUNDE);
    ({ ref, ck } = alteKasse('PAID', { rec: { createdAt: alt49 } }));
    vorher = rec(ref);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[21] pending, 49 h alt, alte Kasse PAID: 409 vorheriger_bezahlt, SumUp gefragt, kein POST, Datensatz unverändert',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && zaehle('GET', ck) === 1 && zaehle('POST') === 0 && gleich(rec(ref), vorher),
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));
    ({ ref, ck } = alteKasse('PAID', { praefix: 'GNC-BP-', rec: { kind: 'burgerpass', bp: { email: PASS_MAIL }, order: undefined, createdAt: iso(Date.now() - 5 * 24 * STUNDE), status: 'cancelled', cancelledAt: iso(Date.now() - 4 * 24 * STUNDE), sumupDeaktiviert: false } }));
    aufrufe.length = 0;
    r = await pass.handler(ev({ action: 'kaufen', email: PASS_MAIL, token: PASS_TOKEN, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[21] Pass cancelled, 5 Tage alt, alte Kasse PAID: 409 vorheriger_bezahlt, kein POST',
      r.statusCode === 409 && body(r).error === 'vorheriger_bezahlt' && zaehle('GET', ck) === 1 && zaehle('POST') === 0, r.statusCode + ' ' + r.body);
    // 49 h, SumUp antwortet 500: unklar zählt als nichts, neue Kasse, Datensatz bleibt
    ({ ref, ck } = alteKasse('PENDING', { rec: { createdAt: alt49 } }));
    vorher = rec(ref);
    const altFetch3 = global.fetch;
    global.fetch = async (url, opts = {}) => {
      if (String(url).endsWith('/checkouts/' + ck)) { aufrufe.push({ art: String(opts.method || 'GET').toUpperCase(), id: ck }); return antwort(500, { message: 'kaputt' }); }
      return altFetch3(url, opts);
    };
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    global.fetch = altFetch3;
    ok('[21] pending, 49 h alt, Status-GET 500: neue Kasse statt 503, Datensatz unverändert (räumt der Abgleich ab)',
      r.statusCode === 200 && zaehle('GET', ck) === 1 && zaehle('POST') === 1 && gleich(rec(ref), vorher), r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));
    // 49 h, SumUp hängt (Zeitablauf der Abfrage): ebenso neue Kasse
    ({ ref, ck } = alteKasse('PENDING', { rec: { createdAt: alt49 } }));
    verzoegerung = (art, id) => (id === ck ? 'haengt' : 0);
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    verzoegerung = null;
    ok('[21] pending, 49 h alt, Status-GET hängt: neue Kasse statt 503', r.statusCode === 200 && zaehle('POST') === 1 && rec(ref).status === 'pending',
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(aufrufe));
    // 49 h, SumUp nicht erreichbar (Netzfehler): Gutschein abandoned, neue Kasse
    ({ ref, ck } = alteKasse('PENDING', { praefix: 'GNC-GC-', rec: { kind: 'giftcard', gift: { amount: 30 }, order: undefined, status: 'abandoned', abandonedAt: iso(Date.now() - 48 * STUNDE), createdAt: alt49 } }));
    SUMUP.get(ck).statusFolge = ['NETZ'];
    aufrufe.length = 0;
    r = await gutschein.handler(ev(gutscheinKauf({ reference: ref, checkoutId: ck })));
    ok('[21] Gutschein abandoned, 49 h alt, SumUp nicht erreichbar: neue Kasse statt 503', r.statusCode === 200 && zaehle('POST') === 1, r.statusCode + ' ' + r.body);
    // 49 h, PENDING: wie bisher bei SumUp schließen, dann neue Kasse
    ({ ref, ck } = alteKasse('PENDING', { rec: { createdAt: alt49 } }));
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[21] pending, 49 h alt, alte Kasse PENDING: DELETE, Datensatz cancelled, neue Kasse',
      r.statusCode === 200 && zaehle('DELETE', ck) === 1 && zaehle('POST') === 1 && rec(ref).status === 'cancelled' && rec(ref).sumupDeaktiviert === true,
      r.statusCode + ' ' + r.body + ' ' + JSON.stringify(rec(ref)));
    // Gegenprobe jünger als 48 h: unklar bleibt 503 (oben „Status-GET 500“)

    // e) 47 h: wird noch gefragt
    ({ ref, ck } = alteKasse('PAID', { rec: { createdAt: iso(Date.now() - 47 * STUNDE) } }));
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[21] pending, 47 h alt: SumUp gefragt, PAID → 409, keine neue Kasse',
      r.statusCode === 409 && zaehle('GET', ck) === 1 && zaehle('POST') === 0, r.statusCode + ' ' + r.body);
    // ohne oder mit kaputtem createdAt: im Zweifel fragen
    ({ ref, ck } = alteKasse('PAID', { rec: { createdAt: 'kaputt' } }));
    aufrufe.length = 0;
    r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[21] createdAt kaputt: SumUp gefragt (im Zweifel nicht ablösen), PAID → 409', r.statusCode === 409 && zaehle('GET', ck) === 1, r.statusCode + ' ' + r.body);
  }

  console.log(`\n${n - fehler} von ${n} grün`);
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Abbruch:', e && e.stack); process.exit(1); });
