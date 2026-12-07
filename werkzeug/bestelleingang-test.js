#!/usr/bin/env node
/**
 * werkzeug/bestelleingang-test.js
 * ----------------------------------------------------------------------------
 * Öffentlicher Bestelleingang in send-email.js gegen den echten Handler, mit
 * Speicher im Arbeitsspeicher und abgefangenem Netz (Brevo, Telegram, SumUp):
 *
 *   node werkzeug/bestelleingang-test.js
 *
 * Geprüft:
 *   A3  Rohe Werte aus dem Browser landen nicht in Mails und Telegram:
 *       Referenz nur [A-Za-z0-9-], Mengen 1 bis 99, Stammkunden-Zähler nur
 *       als Zahl, Aktionscode nur im Shop-Muster. Gilt für alle
 *       Bestell-Typen, auch für interne Aufrufe.
 *
 * Alle Werte sind erfunden. Echte Mails und Zahlungen gibt es nicht.
 * ----------------------------------------------------------------------------
 */
const Module = require('module');
const path = require('path');
const F = path.join(__dirname, '..', 'netlify', 'functions');

/* ---- Speicher ------------------------------------------------------------- */
const daten = new Map();
const ablage = (name) => ({
  async get(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async getWithMetadata(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : { data: o && o.type === 'json' ? JSON.parse(v) : v, etag: '"e"', metadata: {} }; },
  async setJSON(k, v, o) { const id = name + '|' + k; if (o && o.onlyIfNew && daten.has(id)) return { modified: false }; daten.set(id, JSON.stringify(v)); return { modified: true, etag: '"e"' }; },
  async set(k, v, o) { const id = name + '|' + k; if (o && o.onlyIfNew && daten.has(id)) return { modified: false }; daten.set(id, String(v)); return { modified: true }; },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const lies = (name, k) => { const v = daten.get(name + '|' + k); return v === undefined ? null : JSON.parse(v); };
const lege = (name, k, v) => daten.set(name + '|' + k, JSON.stringify(v));
const origLoad = Module._load;
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  if (anfrage === 'web-push') return { setVapidDetails() {}, sendNotification: async () => ({}) };
  return origLoad.call(this, anfrage, ...rest);
};

/* ---- Umgebung (erfundene Werte) ------------------------------------------ */
const TESTCODE = 'ERFUNDENERTEST42';
Object.assign(process.env, {
  ADMIN_PASSWORD: 'kubi-test-passwort',
  BREVO_API_KEY: 'test-nicht-echt', BREVO_SENDER_EMAIL: 'test@example.org',
  OWNER_EMAIL: 'inhaber@example.org', STATUS_UPDATE_SECRET: 'test-status-geheim',
  INTERNAL_HOOK_SECRET: 'test-intern-geheim',
  SUMUP_API_KEY: 'sup_sk_test_erfunden',
  TELEGRAM_BOT_TOKEN: 'test-bot', TELEGRAM_CHAT_ID: '42',
  TEST_ORDER_CODE: TESTCODE,
  SITE_URL: 'https://example.org', URL: 'https://example.org',
});
delete process.env.ZWEI_FAKTOR;
delete process.env.NETLIFY_BLOBS_SITE_ID;
delete process.env.LOYALTY_TRUST_CASH;

/* ---- Netz: Brevo, Telegram, SumUp ---------------------------------------- */
const netz = [];
const SUMUP = new Map();   // checkoutId -> { status, ref } | 'netzfehler' | { http }
const sumupAufrufe = [];
global.fetch = async (url, opts) => {
  const u = String(url);
  const body = (opts && opts.body) || '';
  netz.push({ url: u, body });
  if (u.startsWith('https://api.sumup.com/v0.1/checkouts/')) {
    sumupAufrufe.push({ url: u, opts: opts || {} });
    const id = decodeURIComponent(u.split('/checkouts/')[1] || '');
    const c = SUMUP.get(id);
    if (!c) throw new Error('SumUp-Attrappe: Checkout ' + id + ' nicht vorgesehen');
    if (c === 'netzfehler') throw new TypeError('fetch failed');
    if (c.http) return { ok: false, status: c.http, json: async () => ({}), text: async () => '' };
    return { ok: true, status: 200, json: async () => ({ id, status: c.status, checkout_reference: c.ref, transactions: [] }), text: async () => '' };
  }
  return { ok: true, status: 200, json: async () => ({ messageId: 'm' }), text: async () => '' };
};
const brevo = () => netz.filter((x) => x.url.includes('api.brevo.com')).map((x) => JSON.parse(x.body));
const telegramme = () => netz.filter((x) => x.url.includes('api.telegram.org')).map((x) => JSON.parse(x.body).text || '');
const kundenMail = (adr) => brevo().find((m) => m.to && m.to[0].email === adr);
const inhaberMail = () => brevo().find((m) => m.to && m.to[0].email === 'inhaber@example.org');
const alles = () => brevo().map((m) => m.subject + '\n' + m.htmlContent).join('\n') + '\n' + telegramme().join('\n');
console.error = () => {}; console.warn = () => {};

const mail = require(F + '/send-email.js');
const { internHeader } = require(F + '/lib/bremse.js');
const SK = require(path.join(__dirname, '..', 'speisekarte.js'));

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '\n   ' + info)); if (!b) fehler++; };
let ipZ = 1;
const post = async (body, headers) => {
  const r = await mail.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.9.' + Math.floor(ipZ / 250) + '.' + (ipZ++ % 250), ...(headers || {}) }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d, raw: r.body };
};
let refZ = 0;
const neueRef = () => 'GNC-' + (1800000000000 + (++refZ));
const korb = (qty) => ({ classic: { menuId: 'classic', qty, double: false } });
const W1 = SK.warenwert(korb(1));
const bestellung = (ref, nr, extra) => Object.assign({
  reference: ref, name: 'Mia Test', email: 'kunde' + nr + '@example.org', phone: '0170 55500' + nr,
  mode: 'pickup', payment: 'cash', items: [{ name: 'Classic Burger', qty: 1, price: W1, total: W1 }],
  cartSnapshot: korb(1), subtotal: W1, discount: 0, loyaltyDiscount: 0, deliveryFee: 0, tip: 0, total: W1,
}, extra || {});
const abholnrVergeben = (ref) => [...daten.keys()].some((k) => k.startsWith('abholnr|') && daten.get(k).includes(ref));
const kasse = (ref, order, extra) => lege('orders', 'o:' + ref, Object.assign({
  status: 'pending', createdAt: new Date().toISOString(), checkoutId: 'ck-' + ref, zahlweg: 'weiterleitung', quelle: 'online', order,
}, extra || {}));

(async () => {
  /* ======================= A3: rohe Werte ============================== */
  console.log('\n[A3 Rohe Werte]');

  // 1. Referenz mit Anführungszeichen und Link
  netz.length = 0;
  const boeseRef = 'GNC-1" style="display:none"><a href="https://phish.example/x">Jetzt bezahlen</a>';
  let r = await post({ type: 'order_confirmation', order: bestellung(boeseRef, 1) });
  ok('1. Referenz mit " und <a href>: 400 reference', r.s === 400 && r.d.error === 'reference', r.raw);
  ok('1. … kein Brevo-, kein Telegram-Aufruf, keine Abholnummer', brevo().length === 0 && telegramme().length === 0 && !abholnrVergeben('phish'));
  r = await post({ type: 'status_update', status: 'preparing', order: bestellung('GNC-2"><b>x', 1) }, internHeader());
  ok('1. Gilt auch intern (status_update): 400 reference', r.s === 400 && r.d.error === 'reference', r.raw);
  r = await post({ type: 'order_confirmation', order: bestellung('GNC-' + 'A'.repeat(57), 1) });
  ok('1. Referenz über 60 Zeichen: 400 reference', r.s === 400 && r.d.error === 'reference', r.raw);

  // 2. Menge mit HTML
  netz.length = 0;
  const ref2 = neueRef();
  const phishQty = '1</span><a href="https://phish.example/x">Jetzt bezahlen</a><span>';
  r = await post({ type: 'order_confirmation', order: bestellung(ref2, 2, { items: [{ name: 'Classic Burger', qty: phishQty, price: W1, total: W1 }] }) });
  ok('2. qty mit HTML bei Barzahlung: 200', r.s === 200, r.raw);
  const km2 = kundenMail('kunde2@example.org'), im2 = inhaberMail();
  const tg2 = telegramme().find((t) => t.includes('NEUE BESTELLUNG')) || '';
  ok('2. Kein phish.example in Kunden-, Inhabermail und Telegram', !!km2 && !!im2 && !!tg2 && !alles().includes('phish.example'));
  ok('2. Menge erscheint als 1 (Kunde ×&nbsp;1, Inhaber × 1, Telegram 1×)',
    km2 && km2.htmlContent.includes('×&nbsp;1</span>') && im2 && im2.htmlContent.includes('Classic Burger × 1<') && tg2.includes('• 1× Classic Burger'),
    [km2 && (km2.htmlContent.match(/×&nbsp;[^<]*/) || [])[0], im2 && (im2.htmlContent.match(/Classic Burger × [^<]*/) || [])[0]].join(' | '));
  ok('2. Archiv: Menge als Zahl 1', (lies('orders', 'o:' + ref2) || { order: { items: [{}] } }).order.items[0].qty === 1);

  // 2b. Mengen außerhalb des Bereichs, Positionen ohne Objekt, items kein Array
  netz.length = 0;
  const ref2b = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref2b, 3, { items: [{ name: 'Viel', qty: 500, total: 1 }, { name: 'Minus', qty: -4, total: 1 }, 'kein Objekt', null, ['x'], { name: 'Leer', total: 1 }] }) });
  const a2b = lies('orders', 'o:' + ref2b);
  ok('2b. 500 wird 99, -4 wird 1, fehlende Menge wird 1, Nicht-Objekte verworfen',
    r.s === 200 && a2b && JSON.stringify(a2b.order.items.map((i) => i.qty)) === '[99,1,1]', a2b && JSON.stringify(a2b.order.items));
  const ref2c = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref2c, 4, { items: '<b>kein Array</b>' }) });
  const a2c = lies('orders', 'o:' + ref2c);
  ok('2c. items als Text: 200, leeres Array, nichts davon in Mails', r.s === 200 && a2c && Array.isArray(a2c.order.items) && a2c.order.items.length === 0 && !alles().includes('<b>kein Array'));

  // 3. Stammkunden-Zähler und Aktionscode
  netz.length = 0;
  const ref3 = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref3, 5, { customerOrderNo: '<b>7</b>', promo: { code: '<i>X</i>' }, discount: 2, total: W1 - 2 }) });
  ok('3. customerOrderNo und promo mit HTML: 200', r.s === 200, r.raw);
  ok('3. Kein <b>7 und kein <i>X in Mails und Telegram', brevo().length === 2 && !alles().includes('<b>7') && !alles().includes('<i>X'));
  const a3 = lies('orders', 'o:' + ref3);
  ok('3. Archiv: customerOrderNo null, promo null', a3 && a3.order.customerOrderNo === null && a3.order.promo === null, a3 && JSON.stringify({ c: a3.order.customerOrderNo, p: a3.order.promo }));
  netz.length = 0;
  const ref3b = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref3b, 6, { customerOrderNo: 7, promo: { code: 'GRÜN10', pct: '<i>5</i>' } }) });
  const a3b = lies('orders', 'o:' + ref3b);
  ok('3b. Gültige Werte bleiben: Zähler 7 in Inhabermail und Telegram, Code GRÜN10 behalten',
    r.s === 200 && a3b.order.customerOrderNo === 7 && a3b.order.promo && a3b.order.promo.code === 'GRÜN10'
    && inhaberMail().htmlContent.includes('Stammkunden-Zähler: 7.') && telegramme().some((t) => t.includes('Stammkunden-Zähler: 7.')));
  ok('3b. pct mit HTML wird verworfen', a3b.order.promo && !('pct' in a3b.order.promo) && !alles().includes('<i>5'), JSON.stringify(a3b.order.promo));
  for (const [wert, was] of [[0, '0'], [-3, '-3'], [2.5, '2,5'], ['7', 'Text "7"']]) {
    const rr = neueRef();
    await post({ type: 'order_confirmation', order: bestellung(rr, 7, { customerOrderNo: wert }) });
    ok('3c. customerOrderNo ' + was + ' wird null', lies('orders', 'o:' + rr).order.customerOrderNo === null);
  }

  // Statuslink in der Kundenmail
  ok('Statuslink: href ohne rohe Zeichen, Referenz im Pfad', km2 && km2.htmlContent.includes('href="https://example.org/s/' + ref2 + '?k='));

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('❌ Abbruch: ' + (e && e.stack || e)); process.exit(1); });
