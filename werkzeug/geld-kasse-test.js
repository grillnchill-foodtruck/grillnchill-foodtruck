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
  async delete(k) { await warte(1); daten.delete(name + '|' + k); },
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
const SUMUP = new Map();      // checkoutId -> { status, ref, deleteFehler? }
const aufrufe = [];           // { art: GET|DELETE|POST|WEBHOOK|MAIL, id?, kopf? }
let sumupWeg = false;         // true: Netzfehler bei jedem SumUp-Aufruf
let sumupHaengt = false;      // true: SumUp antwortet nie, nur der Abbruch (Frist) beendet den Aufruf
let beimAbfragen = null;      // async (id) => void: läuft, während SumUp den Status liefert
let ckZ = 0;
const antwort = (status, d) => ({ ok: status >= 200 && status < 300, status, json: async () => d, text: async () => JSON.stringify(d) });
let hook = null;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const art = String(opts.method || 'GET').toUpperCase();
  await warte(2);
  if (u.startsWith('https://api.sumup.com/v0.1/checkouts')) {
    if (sumupHaengt) {
      return new Promise((_, nein) => {
        if (opts.signal) opts.signal.addEventListener('abort', () => nein(new Error('abgebrochen')));
      });
    }
    if (sumupWeg) throw new TypeError('fetch failed');
    if (art === 'POST') {
      const b = JSON.parse(opts.body);
      const id = 'ck-neu-' + (++ckZ);
      SUMUP.set(id, { status: 'PENDING', ref: b.checkout_reference });
      aufrufe.push({ art: 'POST', id, ref: b.checkout_reference });
      return antwort(201, { id, status: 'PENDING', hosted_checkout_url: 'https://checkout.example/' + id });
    }
    const id = decodeURIComponent(u.split('/checkouts/')[1] || '');
    aufrufe.push({ art, id });
    const c = SUMUP.get(id);
    if (!c) return antwort(404, { message: 'not found' });
    if (art === 'DELETE') {
      // Eine bezahlte Kasse lässt sich nicht deaktivieren
      if (c.status !== 'PENDING' || c.deleteFehler) return antwort(409, { error_code: 'CHECKOUT_PROCESSED' });
      c.status = 'EXPIRED';
      return antwort(200, { id, status: 'EXPIRED', checkout_reference: c.ref });
    }
    if (beimAbfragen) await beimAbfragen(id);
    return antwort(200, { id, status: c.status, checkout_reference: c.ref });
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
console.error = () => {}; console.warn = () => {};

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
    let r = await neueKasse({ reference: ref, checkoutId: ck });
    ok('[10] PAID mit fremder Referenz: 503 vorheriger_unklar, kein POST', r.statusCode === 503 && body(r).error === 'vorheriger_unklar' && zaehle('POST') === 0 && rec(ref).status === 'pending', r.statusCode + ' ' + r.body);

    // FAILED: storniert mit payStatus, kein DELETE nötig
    ({ ref, ck } = alteKasse('FAILED'));
    aufrufe.length = 0;
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[10] FAILED: cancelled mit payStatus FAILED, kein DELETE', body(r).cancelled === true && rec(ref).status === 'cancelled' && rec(ref).payStatus === 'FAILED' && zaehle('DELETE') === 0, r.body + ' ' + JSON.stringify(rec(ref)));

    // DELETE scheitert (Nicht-2xx): trotzdem storniert, sumupDeaktiviert false
    ({ ref, ck } = alteKasse('PENDING'));
    SUMUP.get(ck).deleteFehler = true;
    r = await kasse.handler(ev({ cancelOnly: true, supersedes: { reference: ref, checkoutId: ck } }));
    ok('[10] DELETE scheitert: cancelled, sumupDeaktiviert false, kein Fehler', r.statusCode === 200 && body(r).cancelled === true && rec(ref).status === 'cancelled' && rec(ref).sumupDeaktiviert === false, r.body + ' ' + JSON.stringify(rec(ref)));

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
      const e = await lib.kasseAbloesen(ablage('orders'), { reference: ref, checkoutId: ck }, { apiKey: 'sup_sk_test_erfunden', muster: /^GNC-/, grund: 'superseded', fristMs: 60 });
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

  console.log(`\n${n - fehler} von ${n} grün`);
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Abbruch:', e && e.stack); process.exit(1); });
