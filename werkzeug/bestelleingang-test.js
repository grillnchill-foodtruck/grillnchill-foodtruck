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
 *       als Zahl, Aktionscode nur mit Shop-Zeichen und 2 bis 20 Stellen
 *       (WM aus speisekarte.js bleibt). Gilt auch für die
 *       gespeicherte Bestellung, die bei Online-Zahlung an ihre Stelle tritt.
 *   D3  „Online bezahlt“ von außen nur mit Kassen-Datensatz und einer bei
 *       SumUp bestätigten Zahlung. Dann zählt die gespeicherte Bestellung,
 *       nicht die aus dem Browser. Interne Aufrufe (Webhook, Abgleich) und
 *       Testbestellungen mit gültigem Code fragen SumUp nicht. Speicher-
 *       fehler, fehlender Schlüssel, Netzfehler und Zeitüberschreitung: 503.
 *       Felder, die nur der Server setzt (paidWith, paymentPending, card,
 *       zahlart, bezahlt, preisUngeprueft), werden von außen verworfen.
 *       Die SumUp-Abfrage bricht nach 4 s ab.
 *   I1  Preis nicht nachrechenbar (z. B. ohne cartSnapshot): gelber Hinweis
 *       in der Inhabermail, Zeile im Telegram. Testbestellung im Telegram
 *       markiert.
 *   I2  sumup-checkout: fehlt der Kassen-Datensatz (Speicherfehler, zu groß,
 *       ohne Bestellung), geht ein Telegram-Alarm raus; die Kasse antwortet
 *       wie sonst.
 *
 * Alle Werte sind erfunden. Echte Mails und Zahlungen gibt es nicht.
 * ----------------------------------------------------------------------------
 */
const Module = require('module');
const path = require('path');
const F = path.join(__dirname, '..', 'netlify', 'functions');

/* ---- Speicher ------------------------------------------------------------- */
const daten = new Map();
let lesefehler = null;   // 'store|key': genau dieser Lesezugriff scheitert
let schreibfehler = null;   // 'store|key': genau dieser Schreibzugriff scheitert
const ablage = (name) => ({
  async get(k, o) { if (lesefehler === name + '|' + k) throw new Error('Speicher gestört'); const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async getWithMetadata(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : { data: o && o.type === 'json' ? JSON.parse(v) : v, etag: '"e"', metadata: {} }; },
  async setJSON(k, v, o) { const id = name + '|' + k; if (schreibfehler === id) throw new Error('Speicher gestört'); if (o && o.onlyIfNew && daten.has(id)) return { modified: false }; daten.set(id, JSON.stringify(v)); return { modified: true, etag: '"e"' }; },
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
  SUMUP_API_KEY: 'sup_sk_test_erfunden', SUMUP_MERCHANT_CODE: 'MERFUNDEN1',
  TELEGRAM_BOT_TOKEN: 'test-bot', TELEGRAM_CHAT_ID: '42',
  TEST_ORDER_CODE: TESTCODE,
  SITE_URL: 'https://example.org', URL: 'https://example.org',
});
delete process.env.ZWEI_FAKTOR;
delete process.env.NETLIFY_BLOBS_SITE_ID;
delete process.env.LOYALTY_TRUST_CASH;

/* ---- Netz: Brevo, Telegram, SumUp ---------------------------------------- */
const netz = [];
const SUMUP = new Map();   // checkoutId -> { status, ref } | 'netzfehler' | 'haengt' | { http }
const sumupAufrufe = [];
let telegramStoerung = null;   // null | 'wirft' | 'haengt'
global.fetch = async (url, opts) => {
  const u = String(url);
  const body = (opts && opts.body) || '';
  netz.push({ url: u, body });
  if (u.includes('api.telegram.org') && telegramStoerung === 'wirft') throw new TypeError('fetch failed');
  if (u.includes('api.telegram.org') && telegramStoerung === 'haengt') return new Promise(() => {});
  // Kasse anlegen (sumup-checkout.js)
  if (u === 'https://api.sumup.com/v0.1/checkouts' && opts && opts.method === 'POST') {
    const b = JSON.parse(body);
    return { ok: true, status: 200, json: async () => ({ id: 'ck-' + b.checkout_reference, hosted_checkout_url: 'https://pay.example.org/' + b.checkout_reference }), text: async () => '' };
  }
  if (u.startsWith('https://api.sumup.com/v0.1/checkouts/')) {
    sumupAufrufe.push({ url: u, opts: opts || {} });
    const id = decodeURIComponent(u.split('/checkouts/')[1] || '');
    const c = SUMUP.get(id);
    if (!c) throw new Error('SumUp-Attrappe: Checkout ' + id + ' nicht vorgesehen');
    if (c === 'netzfehler') throw new TypeError('fetch failed');
    if (c === 'haengt') {
      // Antwortet erst nach 3 s mit PAID. Bricht die Funktion vorher über das
      // Signal ab, endet der Aufruf wie fetch mit einem AbortError.
      return new Promise((gut, schlecht) => {
        const t = setTimeout(() => gut({ ok: true, status: 200, json: async () => ({ id, status: 'PAID', checkout_reference: id.slice(3), transactions: [] }) }), 3000);
        const sig = opts && opts.signal;
        if (sig) sig.addEventListener('abort', () => { clearTimeout(t); const e = new Error('This operation was aborted'); e.name = 'AbortError'; schlecht(e); });
      });
    }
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
const kasseFn = require(F + '/sumup-checkout.js');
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

  // 3d. Aktionscodes aus speisekarte.js können zweistellig sein (WM)
  const ref3d = neueRef();
  await post({ type: 'order_confirmation', order: bestellung(ref3d, 24, { promo: { code: 'WM', pct: 10 } }) });
  const a3d = lies('orders', 'o:' + ref3d);
  ok('3d. promo { code: WM, pct: 10 } bleibt erhalten', a3d && a3d.order.promo && a3d.order.promo.code === 'WM' && a3d.order.promo.pct === 10, a3d && JSON.stringify(a3d.order.promo));
  for (const [promo, was] of [[{ code: 'W', pct: 10 }, 'W (1 Zeichen)'], [{ code: '<b>WM</b>', pct: 10 }, 'HTML'], [{ code: 'wm', pct: 10 }, 'Kleinbuchstaben']]) {
    const rr = neueRef();
    await post({ type: 'order_confirmation', order: bestellung(rr, 24, { promo }) });
    ok('3d. promo ' + was + ' wird null', lies('orders', 'o:' + rr).order.promo === null);
  }

  // Statuslink in der Kundenmail
  ok('Statuslink: href ohne rohe Zeichen, Referenz im Pfad', km2 && km2.htmlContent.includes('href="https://example.org/s/' + ref2 + '?k='));

  // 11. paidWith, paymentPending von außen
  netz.length = 0;
  const ref11 = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref11, 8, {
    paidWith: 'Bereits online bezahlt', paymentPending: true, card: { type: 'VISA', last4: '4242' },
    company: 'Testfirma GmbH', invoiceAddress: { street: 'Teststraße 1', zip: '33602', city: 'Bielefeld' },
  }) });
  ok('11. Barzahlung mit paidWith und paymentPending von außen: 200', r.s === 200, r.raw);
  ok('11. „Bereits online bezahlt“ in keiner Mail und nicht im Telegram', brevo().length === 2 && !alles().includes('Bereits online bezahlt'));
  ok('11. Kein Hinweis „Online-Zahlung wird gerade abgeschlossen“, kein „(Online)“ im Betreff',
    !alles().includes('Online-Zahlung wird gerade abgeschlossen') && !alles().includes('Online-Zahlung wird noch abgeschlossen') && !inhaberMail().subject.includes('(Online)'));
  ok('11. Rechnung zeigt „Vor Ort (bar oder Karte)“', kundenMail('kunde8@example.org').htmlContent.includes('Vor Ort (bar oder Karte)'));
  const a11 = lies('orders', 'o:' + ref11);
  ok('11. Archiv ohne paidWith, paymentPending, card', a11 && !('paidWith' in a11.order) && !('paymentPending' in a11.order) && !('card' in a11.order));

  /* ======================= D3: Online bezahlt ========================== */
  console.log('\n[D3 Online-Zahlung]');

  // 4. Ohne Kassen-Datensatz
  netz.length = 0; sumupAufrufe.length = 0;
  const ref4 = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref4, 10, { payment: 'sumup' }) });
  ok('4. payment sumup von außen ohne o:<ref>: 402 not_paid', r.s === 402 && r.d.error === 'not_paid', r.raw);
  ok('4. … kein Brevo, kein Telegram, kein Archiv, keine Abholnummer, keine SumUp-Abfrage',
    brevo().length === 0 && telegramme().length === 0 && lies('orders', 'o:' + ref4) === null && !abholnrVergeben(ref4) && sumupAufrufe.length === 0);

  // 4b. Datensatz ohne checkoutId
  const ref4b = neueRef();
  kasse(ref4b, bestellung(ref4b, 11, { payment: 'sumup' }), { checkoutId: null });
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref4b, 11, { payment: 'sumup' }) });
  ok('4b. o:<ref> ohne checkoutId: 402, keine Mail, Datensatz bleibt pending',
    r.s === 402 && r.d.error === 'not_paid' && brevo().length === 0 && lies('orders', 'o:' + ref4b).status === 'pending');

  // 5. SumUp meldet PENDING
  const ref5 = neueRef();
  kasse(ref5, bestellung(ref5, 12, { payment: 'sumup' }));
  SUMUP.set('ck-' + ref5, { status: 'PENDING', ref: ref5 });
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref5, 12, { payment: 'sumup' }) });
  ok('5. SumUp PENDING: 402 not_paid, keine Mail, kein Telegram', r.s === 402 && r.d.error === 'not_paid' && brevo().length === 0 && telegramme().length === 0, r.raw);
  ok('5. … genau eine SumUp-Abfrage mit Bearer-Schlüssel und Abbruchsignal',
    sumupAufrufe.length === 1 && sumupAufrufe[0].url === 'https://api.sumup.com/v0.1/checkouts/' + encodeURIComponent('ck-' + ref5)
    && /^Bearer /.test(((sumupAufrufe[0].opts.headers) || {}).Authorization || '') && !!sumupAufrufe[0].opts.signal
    && typeof sumupAufrufe[0].opts.signal.aborted === 'boolean');
  ok('5. … Datensatz bleibt pending, keine Abholnummer', lies('orders', 'o:' + ref5).status === 'pending' && !abholnrVergeben(ref5));

  // 6. PAID: gespeicherte Bestellung statt Browser
  const ref6 = neueRef();
  kasse(ref6, bestellung(ref6, 13, { payment: 'sumup', customerOrderNo: '<b>9</b>', items: [{ name: 'Classic Burger', qty: '1', price: W1, total: W1 }] }));
  SUMUP.set('ck-' + ref6, { status: 'PAID', ref: ref6 });
  netz.length = 0;
  const browser6 = bestellung(ref6, 13, {
    payment: 'sumup', email: 'fremd@example.net', cartSnapshot: korb(10),
    items: [{ name: 'Classic Burger', qty: 10, price: W1, total: 10 * W1 }], subtotal: 10 * W1, total: 10 * W1,
  });
  r = await post({ type: 'order_confirmation', order: browser6 });
  ok('6. SumUp PAID mit passender Referenz: 200', r.s === 200 && r.d.sent === 2, r.raw);
  const im6 = inhaberMail();
  ok('6. Inhabermail zeigt die gespeicherte Bestellung (Menge 1, ' + W1 + ' €), nicht 10 Burger',
    im6 && im6.htmlContent.includes('Classic Burger × 1<') && !im6.htmlContent.includes('× 10') && im6.subject.includes('– ' + W1.toFixed(2).replace('.', ',') + ' €'),
    im6 && im6.subject);
  ok('6. Kundenmail an die gespeicherte Adresse, nicht an die aus dem Browser',
    !!kundenMail('kunde13@example.org') && !kundenMail('fremd@example.net'));
  const a6 = lies('orders', 'o:' + ref6);
  ok('6. Archiv completed, Menge 1, Betrag aus dem Speicher, checkoutId bleibt',
    a6 && a6.status === 'completed' && a6.order.items[0].qty === 1 && a6.order.total === W1 && a6.checkoutId === 'ck-' + ref6 && a6.order.reference === ref6,
    a6 && JSON.stringify({ st: a6.status, q: a6.order.items[0].qty, t: a6.order.total, ck: a6.checkoutId }));
  ok('6. A3 gilt auch für die gespeicherte Bestellung: kein <b>9, Zähler null', !alles().includes('<b>9') && a6.order.customerOrderNo === null);
  ok('6. Telegram „Online bezahlt“ mit der gespeicherten Menge', telegramme().some((t) => t.includes('Online bezahlt') && t.includes('• 1× Classic Burger')));
  ok('6. Treue: bei SumUp bestätigte Zahlung zählt wie der Webhook (accrued)', a6.accrued === true, JSON.stringify({ accrued: a6.accrued }));
  const ref6t = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref6t, 13, { payment: 'cash' }) });
  ok('6. Treue: Barbestellung von außen bleibt ohne Gutschrift', r.s === 200 && lies('orders', 'o:' + ref6t).accrued === false,
    JSON.stringify({ s: r.s, accrued: (lies('orders', 'o:' + ref6t) || {}).accrued }));
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: browser6 });
  ok('6. Zweiter Aufruf nach Abschluss: duplicate, keine Mail, keine SumUp-Abfrage',
    r.s === 200 && r.d.duplicate === true && brevo().length === 0 && sumupAufrufe.length === 0 && r.d.abholnr === a6.abholnr, r.raw);

  // 7. Netzfehler und HTTP-Fehler bei SumUp
  const ref7 = neueRef();
  kasse(ref7, bestellung(ref7, 14, { payment: 'sumup' }));
  SUMUP.set('ck-' + ref7, 'netzfehler');
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref7, 14, { payment: 'sumup' }) });
  ok('7. SumUp-Abfrage wirft Netzfehler: 503 pruefung, keine Mail, kein Telegram', r.s === 503 && r.d.error === 'pruefung' && brevo().length === 0 && telegramme().length === 0, r.raw);
  ok('7. … Datensatz bleibt pending, keine Abholnummer', lies('orders', 'o:' + ref7).status === 'pending' && !abholnrVergeben(ref7));
  SUMUP.set('ck-' + ref7, { http: 500 });
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref7, 14, { payment: 'sumup' }) });
  ok('7b. SumUp antwortet 500: 503 pruefung, keine Mail', r.s === 503 && r.d.error === 'pruefung' && brevo().length === 0, r.raw);

  // 8. checkout_reference einer anderen Bestellung
  const ref8 = neueRef();
  kasse(ref8, bestellung(ref8, 15, { payment: 'sumup' }));
  SUMUP.set('ck-' + ref8, { status: 'PAID', ref: 'GNC-1700000000999' });
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref8, 15, { payment: 'sumup' }) });
  ok('8. PAID, aber checkout_reference fremd: 402, keine Mail', r.s === 402 && r.d.error === 'not_paid' && brevo().length === 0 && lies('orders', 'o:' + ref8).status === 'pending', r.raw);

  // 8b. Storniert, aber bei SumUp bezahlt: echte Zahlung schlägt Storno
  const ref8b = neueRef();
  kasse(ref8b, bestellung(ref8b, 16, { payment: 'sumup' }), { status: 'cancelled', cancelledAt: new Date().toISOString() });
  SUMUP.set('ck-' + ref8b, { status: 'PAID', ref: ref8b });
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref8b, 16, { payment: 'sumup' }) });
  ok('8b. Datensatz cancelled, SumUp PAID: 200, Mails, Archiv completed', r.s === 200 && brevo().length === 2 && lies('orders', 'o:' + ref8b).status === 'completed', r.raw);

  // 8c. Erstatteter Datensatz: kein zweites Mal bestätigen
  const ref8c = neueRef();
  kasse(ref8c, bestellung(ref8c, 17, { payment: 'sumup' }), { status: 'refunded', refundedAt: new Date().toISOString() });
  SUMUP.set('ck-' + ref8c, { status: 'PAID', ref: ref8c });
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref8c, 17, { payment: 'sumup' }) });
  ok('8c. Datensatz refunded: duplicate, keine Mail, bleibt refunded', r.s === 200 && r.d.duplicate === true && brevo().length === 0 && lies('orders', 'o:' + ref8c).status === 'refunded', r.raw);

  // 8d. Kassen-Datensatz eines Gutscheinkaufs (ohne Bestellung)
  const ref8d = neueRef();
  lege('orders', 'o:' + ref8d, { status: 'pending', kind: 'giftcard', checkoutId: 'ck-' + ref8d, gift: { amount: 50 } });
  SUMUP.set('ck-' + ref8d, { status: 'PAID', ref: ref8d });
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref8d, 18, { payment: 'sumup' }) });
  ok('8d. Datensatz ohne Bestellung (Gutscheinkauf): 402, keine Mail, Datensatz unverändert',
    r.s === 402 && brevo().length === 0 && lies('orders', 'o:' + ref8d).status === 'pending' && lies('orders', 'o:' + ref8d).kind === 'giftcard', r.raw);

  // 9. Interner Aufruf (Webhook-Weg)
  const ref9 = neueRef();
  kasse(ref9, bestellung(ref9, 19, { payment: 'sumup' }));
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref9, 19, { payment: 'sumup' }), internalSecret: process.env.INTERNAL_HOOK_SECRET }, internHeader());
  ok('9. Intern mit payment sumup ohne SumUp-Attrappe: 200, Mails, keine SumUp-Abfrage',
    r.s === 200 && r.d.sent === 2 && brevo().length === 2 && sumupAufrufe.length === 0 && lies('orders', 'o:' + ref9).status === 'completed', r.raw);
  ok('9. Inhabermail „Online bezahlt (SumUp)“', inhaberMail().htmlContent.includes('Online bezahlt (SumUp)'));

  // 10. Testbestellung
  const ref10 = neueRef();
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref10, 20, { payment: 'sumup', isTest: true, testCode: TESTCODE.toLowerCase(), total: SK.TEST_TOTAL }) });
  ok('10. Testbestellung mit gültigem Code, payment sumup, von außen: 200 ohne SumUp-Abfrage',
    r.s === 200 && sumupAufrufe.length === 0 && brevo().length === 2, r.raw);
  const a10 = lies('orders', 'o:' + ref10);
  ok('10. … als Test markiert, Testbetrag, Code nicht im Archiv',
    a10 && a10.order.isTest === true && a10.order.total === SK.TEST_TOTAL && !('testCode' in a10.order) && inhaberMail().subject.includes('[TEST]'));
  const tg10 = telegramme().find((t) => t.includes('NEUE BESTELLUNG')) || '';
  ok('10. Telegram: erste Zeile „🔧 TEST, kein echter Auftrag“', tg10.split('\n')[0] === '🔧 TEST, kein echter Auftrag', tg10.split('\n').slice(0, 2).join(' | '));
  ok('10. Gültige Testbestellung: kein Hinweis „Preis nicht geprüft“', !alles().includes('Preis nicht geprüft'));
  const ref10b = neueRef();
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref10b, 21, { payment: 'sumup', isTest: true, testCode: 'FALSCHERCODE' }) });
  ok('10b. Falscher Testcode: 402, keine Mail', r.s === 402 && r.d.error === 'not_paid' && brevo().length === 0 && sumupAufrufe.length === 0, r.raw);
  r = await post({ type: 'order_confirmation', order: bestellung(neueRef(), 22, { payment: 'sumup', isTest: true }) });
  ok('10c. isTest ohne Code: 402', r.s === 402, r.raw);

  // 7c. Lesefehler im Speicher beim Laden von o:<ref>
  const ref7c = neueRef();
  kasse(ref7c, bestellung(ref7c, 25, { payment: 'sumup' }));
  SUMUP.set('ck-' + ref7c, { status: 'PAID', ref: ref7c });
  lesefehler = 'orders|o:' + ref7c;
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref7c, 25, { payment: 'sumup' }) });
  lesefehler = null;
  ok('7c. Lesefehler beim Laden von o:<ref>: 503 pruefung, keine Mail, kein Telegram, keine SumUp-Abfrage',
    r.s === 503 && r.d.error === 'pruefung' && brevo().length === 0 && telegramme().length === 0 && sumupAufrufe.length === 0 && !abholnrVergeben(ref7c), r.raw);

  // 7d. SUMUP_API_KEY fehlt
  const ref7d = neueRef();
  kasse(ref7d, bestellung(ref7d, 26, { payment: 'sumup' }));
  SUMUP.set('ck-' + ref7d, { status: 'PAID', ref: ref7d });
  const schluessel = process.env.SUMUP_API_KEY;
  delete process.env.SUMUP_API_KEY;
  netz.length = 0; sumupAufrufe.length = 0;
  r = await post({ type: 'order_confirmation', order: bestellung(ref7d, 26, { payment: 'sumup' }) });
  process.env.SUMUP_API_KEY = schluessel;
  ok('7d. Ohne SUMUP_API_KEY: 503 pruefung, keine Mail, Datensatz bleibt pending',
    r.s === 503 && r.d.error === 'pruefung' && brevo().length === 0 && telegramme().length === 0 && lies('orders', 'o:' + ref7d).status === 'pending', r.raw);

  // 7e. Zeitüberschreitung: der 4-s-Zeitgeber der Funktion läuft im Test nach 5 ms ab
  // (die Function hat 10 s; 4 s lassen Zeit für Mails und Telegram)
  const ref7e = neueRef();
  kasse(ref7e, bestellung(ref7e, 27, { payment: 'sumup' }));
  SUMUP.set('ck-' + ref7e, 'haengt');
  const echterTimer = global.setTimeout;
  global.setTimeout = (fn, ms, ...rest) => echterTimer(fn, ms === 4000 ? 5 : ms, ...rest);
  netz.length = 0; sumupAufrufe.length = 0;
  const start7e = Date.now();
  r = await post({ type: 'order_confirmation', order: bestellung(ref7e, 27, { payment: 'sumup' }) });
  const dauer7e = Date.now() - start7e;
  global.setTimeout = echterTimer;
  ok('7e. SumUp hängt, Abbruch über das Signal nach 4 s: 503 pruefung, keine Mail',
    r.s === 503 && r.d.error === 'pruefung' && brevo().length === 0 && telegramme().length === 0 && sumupAufrufe.length === 1 && dauer7e < 2000,
    r.raw + ' (' + dauer7e + ' ms)');
  ok('7e. … Datensatz bleibt pending, keine Abholnummer', lies('orders', 'o:' + ref7e).status === 'pending' && !abholnrVergeben(ref7e));

  // 12. payment in Großbuchstaben bei Barbestellung
  netz.length = 0; sumupAufrufe.length = 0;
  const ref12 = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref12, 28, { payment: 'SUMUP' }) });
  ok('12. payment SUMUP von außen: kein „Online bezahlt“ in Mails und Telegram, keine SumUp-Abfrage',
    r.s === 200 && brevo().length === 2 && !alles().includes('Online bezahlt') && sumupAufrufe.length === 0
    && kundenMail('kunde28@example.org').htmlContent.includes('<strong>Zahlung:</strong> Vor Ort'), r.raw);

  // Barzahlung bleibt von außen möglich
  netz.length = 0; sumupAufrufe.length = 0;
  const refBar = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(refBar, 23) });
  ok('Barzahlung von außen: 200, zwei Mails, keine SumUp-Abfrage', r.s === 200 && brevo().length === 2 && sumupAufrufe.length === 0, r.raw);

  /* ============ I1: ungeprüfter Preis, Minor 2 und 3 =================== */
  console.log('\n[I1 Preis nicht geprüft, zahlart/bezahlt, Testbestellung]');
  const HINWEIS = 'Preis nicht geprüft: Positionen mit dem bezahlten Betrag vergleichen.';

  // 14a. Bestellung ohne cartSnapshot: Hinweis in Inhabermail und Telegram
  netz.length = 0;
  const ref14 = neueRef();
  const ohneKorb = bestellung(ref14, 50, { items: [{ name: 'Classic Burger', qty: 9, price: 1, total: 9 }], subtotal: 9, total: 9 });
  delete ohneKorb.cartSnapshot;
  r = await post({ type: 'order_confirmation', order: ohneKorb });
  const im14 = inhaberMail(), tg14 = telegramme().find((t) => t.includes('NEUE BESTELLUNG')) || '';
  ok('14a. Ohne cartSnapshot: 200, Inhabermail mit gelbem Hinweis oben',
    r.s === 200 && !!im14 && im14.htmlContent.includes(HINWEIS) && im14.htmlContent.indexOf(HINWEIS) < im14.htmlContent.indexOf('#' + ref14)
    && /background:#FFC93C[^>]*>[^<]*<strong[^>]*>⚠️ Preis nicht geprüft/.test(im14.htmlContent), r.raw);
  ok('14a. … Telegram mit Zeile „⚠️ Preis nicht geprüft“', tg14.split('\n').includes('⚠️ Preis nicht geprüft'), tg14);
  ok('14a. … Kundenmail ohne Hinweis', !kundenMail('kunde50@example.org').htmlContent.includes('Preis nicht geprüft'));
  ok('14a. … Hinweise ohne Gedankenstrich', !/[–—]/.test(HINWEIS) && !/[–—]/.test('⚠️ Preis nicht geprüft'));
  ok('14a. … Archiv merkt preisUngeprueft', lies('orders', 'o:' + ref14).order.preisUngeprueft === true);

  // 14b. Normale Bestellung: kein Hinweis, auch wenn der Browser ihn mitschickt
  netz.length = 0;
  const ref14b = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref14b, 51) });
  ok('14b. Normale Bestellung: kein Hinweis in Inhabermail und Telegram',
    r.s === 200 && brevo().length === 2 && !alles().includes('Preis nicht geprüft'), r.raw);
  netz.length = 0;
  const ref14c = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref14c, 52, { preisUngeprueft: true }) });
  ok('14c. preisUngeprueft vom Browser bei geprüftem Preis: verworfen, kein Hinweis',
    r.s === 200 && !alles().includes('Preis nicht geprüft') && !('preisUngeprueft' in lies('orders', 'o:' + ref14c).order), r.raw);
  netz.length = 0;
  const ref14d = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref14d, 53, { preisUngeprueft: false, cartSnapshot: undefined }) });
  ok('14d. preisUngeprueft: false vom Browser ohne cartSnapshot: Server setzt den Hinweis trotzdem',
    r.s === 200 && inhaberMail().htmlContent.includes(HINWEIS) && lies('orders', 'o:' + ref14d).order.preisUngeprueft === true, r.raw);

  // 14e. Online bezahlt (intern, Webhook-Weg) ohne cartSnapshot: Hinweis neben „Online bezahlt“
  const ref14e = neueRef();
  const online14e = bestellung(ref14e, 54, { payment: 'sumup' });
  delete online14e.cartSnapshot;
  kasse(ref14e, online14e);
  netz.length = 0;
  r = await post({ type: 'order_confirmation', order: online14e, internalSecret: process.env.INTERNAL_HOOK_SECRET }, internHeader());
  ok('14e. Intern, online bezahlt, ohne cartSnapshot: Hinweis in Inhabermail und Telegram',
    r.s === 200 && inhaberMail().htmlContent.includes('Online bezahlt (SumUp)') && inhaberMail().htmlContent.includes(HINWEIS)
    && telegramme().some((t) => t.includes('Online bezahlt') && t.includes('⚠️ Preis nicht geprüft')), r.raw);

  // 15. zahlart und bezahlt setzt nur der Server
  netz.length = 0;
  const ref15 = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref15, 55, { zahlart: 'karte', bezahlt: true }) });
  const a15 = lies('orders', 'o:' + ref15);
  ok('15a. zahlart und bezahlt von außen: 200, im Archiv verworfen',
    r.s === 200 && a15 && !('zahlart' in a15.order) && !('bezahlt' in a15.order), a15 && JSON.stringify({ z: a15.order.zahlart, b: a15.order.bezahlt }));
  netz.length = 0;
  const ref15b = neueRef();
  r = await post({ type: 'order_confirmation', order: bestellung(ref15b, 56, { zahlart: 'offen', bezahlt: false }), internalSecret: process.env.INTERNAL_HOOK_SECRET }, internHeader());
  const a15b = lies('orders', 'o:' + ref15b);
  ok('15b. Intern bleiben zahlart und bezahlt erhalten', r.s === 200 && a15b && a15b.order.zahlart === 'offen' && a15b.order.bezahlt === false, r.raw);

  // 16. Normale Bestellung: Telegram beginnt mit NEUE BESTELLUNG, ohne Test-Zeile
  ok('16. Echte Bestellung: Telegram ohne Test-Zeile, erste Zeile NEUE BESTELLUNG',
    (() => { const t = telegramme().find((x) => x.includes('NEUE BESTELLUNG')) || ''; return t.startsWith('<b>NEUE BESTELLUNG</b>') && !t.includes('TEST, kein echter Auftrag'); })());

  /* =============== I2: Kasse ohne Bestelldatensatz ===================== */
  console.log('\n[I2 Kasse ohne Bestelldatensatz]');
  const kasseAnlegen = async (anfrage) => {
    const rr = await kasseFn.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.11.' + Math.floor(ipZ / 250) + '.' + (ipZ++ % 250) }, body: JSON.stringify(anfrage) });
    let d = {}; try { d = JSON.parse(rr.body); } catch (e) {}
    return { s: rr.statusCode, d, raw: rr.body };
  };
  const alarme = () => telegramme().filter((t) => t.includes('ohne Bestelldatensatz'));
  const kAnfrage = (ref, nr, extra) => Object.assign({
    reference: ref, amount: W1, description: 'Test', order: bestellung(ref, nr, { payment: 'sumup' }),
  }, extra || {});

  // 13a. Normalfall: Datensatz geschrieben, kein Alarm
  netz.length = 0;
  const ref13 = neueRef();
  let k = await kasseAnlegen(kAnfrage(ref13, 40));
  ok('13a. Kasse mit Bestellung: 200, Datensatz pending, kein Alarm',
    k.s === 200 && k.d.id === 'ck-' + ref13 && lies('orders', 'o:' + ref13) && lies('orders', 'o:' + ref13).status === 'pending' && alarme().length === 0, k.raw);

  // 13b. Schreiben scheitert: Kasse antwortet wie sonst, Alarm im Telegram
  netz.length = 0;
  const ref13b = neueRef();
  schreibfehler = 'orders|o:' + ref13b;
  k = await kasseAnlegen(kAnfrage(ref13b, 41));
  schreibfehler = null;
  ok('13b. Speicher wirft beim Schreiben: 200 mit id und Zahlungs-URL wie sonst',
    k.s === 200 && k.d.id === 'ck-' + ref13b && k.d.hosted_checkout_url === 'https://pay.example.org/' + ref13b && k.d.reference === ref13b && lies('orders', 'o:' + ref13b) === null, k.raw);
  ok('13b. … genau ein Alarm mit Referenz, Hinweis aufs SumUp-Konto, ohne Gedankenstrich',
    alarme().length === 1 && alarme()[0].includes(ref13b) && alarme()[0].includes('Wird sie bezahlt, kommt keine Bestellung an') && alarme()[0].includes('Im SumUp-Konto prüfen') && !/[–—]/.test(alarme()[0]),
    JSON.stringify(alarme()));

  // 13c. Bestellung zu groß: Datensatz übersprungen, Alarm
  netz.length = 0;
  const ref13c = neueRef();
  const gross = bestellung(ref13c, 42, { payment: 'sumup', items: Array.from({ length: 25 }, (_, i) => ({ name: 'Langer Name ' + i + ' ' + 'x'.repeat(3000), qty: 1, total: 1 })) });
  k = await kasseAnlegen(Object.assign(kAnfrage(ref13c, 42), { order: gross }));
  ok('13c. Bestellung über 60.000 Zeichen: 200, kein Datensatz, ein Alarm',
    k.s === 200 && k.d.id === 'ck-' + ref13c && lies('orders', 'o:' + ref13c) === null && alarme().length === 1 && alarme()[0].includes(ref13c), k.raw.slice(0, 200));

  // 13d. Ohne Bestellung (nur Betrag): Alarm
  netz.length = 0;
  const ref13d = neueRef();
  k = await kasseAnlegen({ reference: ref13d, amount: 12.5, description: 'Test' });
  ok('13d. Kasse ohne order: 200, ein Alarm', k.s === 200 && k.d.id === 'ck-' + ref13d && alarme().length === 1 && alarme()[0].includes(ref13d), k.raw);

  // 13e. Telegram wirft oder hängt: Kasse antwortet trotzdem, ohne lange zu warten
  netz.length = 0;
  const ref13e = neueRef();
  schreibfehler = 'orders|o:' + ref13e; telegramStoerung = 'wirft';
  k = await kasseAnlegen(kAnfrage(ref13e, 43));
  schreibfehler = null; telegramStoerung = null;
  ok('13e. Telegram wirft: Kasse 200 mit id', k.s === 200 && k.d.id === 'ck-' + ref13e, k.raw);
  netz.length = 0;
  const ref13f = neueRef();
  schreibfehler = 'orders|o:' + ref13f; telegramStoerung = 'haengt';
  const start13f = Date.now();
  k = await kasseAnlegen(kAnfrage(ref13f, 44));
  const dauer13f = Date.now() - start13f;
  schreibfehler = null; telegramStoerung = null;
  ok('13f. Telegram hängt: Kasse 200 mit id nach höchstens 2,5 s', k.s === 200 && k.d.id === 'ck-' + ref13f && dauer13f < 2500, k.raw + ' (' + dauer13f + ' ms)');

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('❌ Abbruch: ' + (e && e.stack || e)); process.exit(1); });
