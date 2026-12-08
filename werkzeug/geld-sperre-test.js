#!/usr/bin/env node
/**
 * werkzeug/geld-sperre-test.js
 * ----------------------------------------------------------------------------
 * Eine Bestellung wird genau einmal bestätigt (Befund D4), und die
 * Idempotenz-Hülle setzt ihre Laufmarke bedingt (Befund D6). Die echten
 * Handler laufen dafür gleichzeitig:
 *
 *   node werkzeug/geld-sperre-test.js
 *
 * Speicher im Arbeitsspeicher mit ETag, onlyIfNew und onlyIfMatch wie
 * @netlify/blobs v10 und 10 bis 20 ms Latenz je Zugriff (fester Startwert,
 * jeder Lauf gleich). Brevo, Telegram und SumUp sind abgefangen und zählen mit.
 *
 * Geprüft:
 *   1  Zwei interne Bestätigungen gleichzeitig: ein Mailsatz, ein Telegramm,
 *      die zweite Antwort ist duplicate, beide tragen dieselbe Abholnummer.
 *   2  Dasselbe mit Firmenrechnung: eine Rechnungsnummer, ein inv:-Eintrag.
 *      2b Sperre nicht setzbar (Speicher gestört): Bestellung geht trotzdem
 *      durch, und beide Läufe nutzen dieselbe Rechnungsnummer (ref: onlyIfNew).
 *   3  Webhook intern und Rückkehr extern (SumUp meldet PAID): ein Mailsatz.
 *   4  Sperre älter als 30 s (bis zur Gesamtprüfung 120 s): genau ein Aufruf
 *      übernimmt und bestätigt, auch ohne getWithMetadata. Eine frische
 *      Sperre (jünger als 30 s) hält den Aufruf an.
 *   5  Halter scheitert (Brevo 500, send-email >= 500): Sperre ist danach weg,
 *      der nächste Aufruf bestätigt.
 *   6  Barbestellung zweimal gleichzeitig ohne Idempotency-Key: ein Mailsatz.
 *   7  mitIdempotenz: gleicher Schlüssel und Inhalt gleichzeitig, der Handler
 *      läuft genau einmal.
 *   8  F2: Der Zwischenstand „läuft“ kommt als 202 und wird von der
 *      Idempotenz-Hülle nicht gemerkt; nach dem Abschluss bekommt dieselbe
 *      Anfrage die Doppelt-Antwort.
 *   9  F3: Admin „Abschließen“ und „Zahlung prüfen“ melden bei laufender
 *      Bestätigung nicht completed.
 *  10  Aufgabe 4, I2: Die Wiederholung einer Firmenbestellung, die schon
 *      steht (o:<ref> completed) oder gerade bestätigt wird (frische Sperre
 *      ol:<ref>), scheitert nicht am Firmencheck (403 firma/limit), auch wenn
 *      die Idempotenz-Hülle keine Antwort gemerkt hat. Gegenproben: neue
 *      Bestellung, alte Sperre ohne Datensatz und offener SumUp-Datensatz
 *      bekommen den Firmencheck wie bisher.
 *  11  Gesamtprüfung Minor 3: Brevo oder Telegram hängen. Je Aufruf gilt
 *      eine Frist aus der Restzeit (Maßstab 1:4); Zeitablauf wirkt wie ein
 *      Fehler des Dienstes (Brevo: 502, Sperre weg, Bestellung offen;
 *      Telegram: still, 200).
 *  12  Zweite Nachbesserung W1: Frist je Versandaufruf aus der Restzeit bis
 *      8 s nach dem Start des exportierten Handlers (mindestens 1,5 s), bzw.
 *      aus context.getRemainingTimeInMillis, wenn knapper. Brevo braucht 5 s
 *      und liefert 201 → 200, genau ein Mailsatz. Später Start → kürzere
 *      Frist, Ende vor dem Limit. Promise.allSettled: Scheitert ein Kanal,
 *      laufen die anderen zu Ende, die Antwort bleibt ein Fehler.
 *
 * Alle Werte sind erfunden. Echte Mails und Zahlungen gibt es nicht.
 * ----------------------------------------------------------------------------
 */
const Module = require('module');
const path = require('path');
const F = path.join(__dirname, '..', 'netlify', 'functions');

/* ---- Speicher mit ETag und Latenz ---------------------------------------- */
const daten = new Map();   // 'store|key' -> { v, etag }
let etagZ = 0;
let zufall = 20261207;     // fester Startwert für die Latenz
const latenz = () => { zufall = (zufall * 1103515245 + 12345) % 2147483648; return 10 + (zufall % 11); };
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
let schreibStoerung = null;   // (store, key) => true: dieser Schreibzugriff wirft
let ohneMetadaten = false;    // true: Speicher ohne getWithMetadata
let speicherWarten = null;    // (store, key) => ms: dieser Lesezugriff dauert zusätzlich so lange (später Start, W1)

function bedingtSchreiben(id, wert, o) {
  const e = daten.get(id);
  if (o && o.onlyIfNew && e) return { modified: false };
  if (o && o.onlyIfMatch && (!e || e.etag !== o.onlyIfMatch)) return { modified: false };
  const etag = '"e' + (++etagZ) + '"';
  daten.set(id, { v: wert, etag });
  return { modified: true, etag };
}
const ablage = (name) => {
  const s = {
    async get(k, o) {
      await warte(latenz() + ((speicherWarten && speicherWarten(name, k)) || 0));
      const e = daten.get(name + '|' + k);
      if (!e) return null;
      return o && o.type === 'json' ? JSON.parse(e.v) : e.v;
    },
    async setJSON(k, v, o) {
      await warte(latenz());
      if (schreibStoerung && schreibStoerung(name, k)) throw new Error('Speicher gestört');
      return bedingtSchreiben(name + '|' + k, JSON.stringify(v), o);
    },
    async set(k, v, o) {
      await warte(latenz());
      if (schreibStoerung && schreibStoerung(name, k)) throw new Error('Speicher gestört');
      return bedingtSchreiben(name + '|' + k, String(v), o);
    },
    async delete(k) { await warte(latenz()); daten.delete(name + '|' + k); },
    async list({ prefix } = {}) {
      await warte(latenz());
      return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) };
    },
  };
  if (!ohneMetadaten) {
    s.getWithMetadata = async (k, o) => {
      await warte(latenz() + ((speicherWarten && speicherWarten(name, k)) || 0));
      const e = daten.get(name + '|' + k);
      if (!e) return null;
      return { data: o && o.type === 'json' ? JSON.parse(e.v) : e.v, etag: e.etag, metadata: {} };
    };
  }
  return s;
};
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
delete process.env.LOYALTY_TRUST_CASH;

/* ---- Netz: Brevo, Telegram, SumUp ---------------------------------------- */
const netz = [];
const SUMUP = new Map();      // checkoutId -> { status, ref }
let brevoStoerung = false;    // true: Brevo antwortet 500
let brevoLangsam = 0;         // ms zusätzlich je Brevo-Aufruf (Halter hält die Sperre länger)
let haengt = null;            // (url, body) => true: der Dienst antwortet nie, nur der Abbruch (Frist) beendet den Aufruf
// (url, body) => { ms, status } oder null: der Dienst antwortet nach ms (abbrechbar
// wie echtes fetch), mit status >= 400 als Fehler, sonst Erfolg (W1)
let netzRegel = null;
const fertig = [];            // abgeschlossene Aufrufe nach netzRegel: { url, body, t }
const warteAbbrechbar = (ms, sig) => new Promise((ja, nein) => {
  const t = setTimeout(ja, ms);
  if (sig) sig.addEventListener('abort', () => { clearTimeout(t); nein(new Error('abgebrochen')); });
});
global.fetch = async (url, opts) => {
  const u = String(url);
  netz.push({ url: u, body: (opts && opts.body) || '' });
  if (haengt && haengt(u, String((opts && opts.body) || ''))) {
    return new Promise((_, nein) => {
      const sig = opts && opts.signal;
      if (sig) sig.addEventListener('abort', () => nein(new Error('abgebrochen')));
    });
  }
  const regel = netzRegel && netzRegel(u, String((opts && opts.body) || ''));
  if (regel) {
    await warteAbbrechbar(regel.ms || 0, opts && opts.signal);
    fertig.push({ url: u, body: String((opts && opts.body) || ''), t: Date.now() });
    if (regel.status >= 400) return { ok: false, status: regel.status, json: async () => ({ message: 'Attrappe' }), text: async () => '' };
    if (u.includes('api.brevo.com')) return { ok: true, status: 201, json: async () => ({ messageId: 'm' }), text: async () => '' };
    return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' };
  }
  await warte(40);            // Brevo, Telegram und SumUp brauchen in echt länger als der Speicher
  if (u.includes('api.brevo.com')) {
    if (brevoLangsam) await warte(brevoLangsam);
    if (brevoStoerung) return { ok: false, status: 500, json: async () => ({ message: 'Attrappe gestört' }), text: async () => '' };
    return { ok: true, status: 201, json: async () => ({ messageId: 'm' }), text: async () => '' };
  }
  if (u.startsWith('https://api.sumup.com/v0.1/checkouts/')) {
    const id = decodeURIComponent(u.split('/checkouts/')[1] || '');
    const c = SUMUP.get(id);
    if (!c) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    return { ok: true, status: 200, json: async () => ({ id, status: c.status, checkout_reference: c.ref, transactions: [] }), text: async () => '' };
  }
  // orders-action ruft send-email intern auf: hier den echten Handler fahren
  if (u.endsWith('/.netlify/functions/send-email')) {
    const r = await mail.handler({ httpMethod: 'POST', headers: (opts && opts.headers) || {}, body: (opts && opts.body) || '' });
    return { ok: r.statusCode >= 200 && r.statusCode < 300, status: r.statusCode, json: async () => JSON.parse(r.body || '{}'), text: async () => r.body || '' };
  }
  return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
};
const brevo = () => netz.filter((x) => x.url.includes('api.brevo.com')).map((x) => JSON.parse(x.body));
const telegramme = () => netz.filter((x) => x.url.includes('api.telegram.org'));
console.error = () => {}; console.warn = () => {};

const mail = require(F + '/send-email.js');
const { mitIdempotenz } = require(F + '/lib/idempotenz.js');
const { internHeader } = require(F + '/lib/bremse.js');

/* ---- Hilfen --------------------------------------------------------------- */
let fehler = 0, n = 0;
const ok = (name, b, info) => {
  n++;
  console.log((b ? '✅ ' : '❌ ') + name + (!b && info ? '\n     ' + info : ''));
  if (!b) fehler++;
};
const body = (r) => { try { return JSON.parse(r.body); } catch (e) { return {}; } };

let ipZ = 1, refZ = 0, kundeZ = 0;
const neueRef = () => 'GNC-' + (1765100000000 + (++refZ) * 1000);
const bestellung = (ref, extra) => {
  const k = ++kundeZ;
  return {
    reference: ref, name: 'Lena Test', email: 'lena' + k + '@example.org', phone: '0170 55' + String(k).padStart(5, '0'),
    mode: 'pickup', payment: 'sumup', items: [{ name: 'Classic Burger', qty: 2, price: 8, total: 16 }],
    cartSnapshot: { classic: { menuId: 'classic', qty: 2, double: false } }, subtotal: 16, total: 16, ...(extra || {}),
  };
};
// Kassen-Datensatz wie aus sumup-checkout.js
const offen = (ref, order) => lege('orders', 'o:' + ref, {
  status: 'pending', createdAt: new Date().toISOString(), checkoutId: 'ck-' + ref, zahlweg: 'weiterleitung', order,
});
const ev = (b, headers) => ({
  httpMethod: 'POST',
  headers: { 'x-nf-client-connection-ip': '10.30.0.' + (ipZ++ % 250), ...(headers || {}) },
  body: JSON.stringify(b),
});
// SumUp-Webhook und Abgleich rufen so auf
const intern = (order) => ev({ type: 'order_confirmation', order, internalSecret: process.env.INTERNAL_HOOK_SECRET }, internHeader());
// Browser (Rückkehr von SumUp, Bar- und Firmenbestellung)
const extern = (order, key) => ev({ type: 'order_confirmation', order }, key ? { 'Idempotency-Key': key } : {});
const status = (ref) => (lies('orders', 'o:' + ref) || {}).status;
const firma = { company: 'Muster GmbH', invoiceAddress: { street: 'Weg 1', zip: '33602', city: 'Bielefeld' } };
const invSchluessel = () => [...daten.keys()].filter((k) => k.startsWith('invoices|inv:'));
const rechnungenFuer = (ref) => invSchluessel().map((k) => JSON.parse(daten.get(k).v)).filter((r) => !r.platzhalter && r.reference === ref);

// 200 für fertige Antworten, 202 nur für den Zwischenstand „läuft“ (F2)
const fertigOderLaeuft = (r) => (r.statusCode === 200 && body(r).laeuft !== true) || (r.statusCode === 202 && body(r).laeuft === true);

// Zwei gleichzeitige Aufrufe: genau ein Mailsatz, genau ein Telegramm, eine
// Antwort bestätigt, die andere ist duplicate, beide mit derselben Abholnummer
function einmalBestaetigt(was, rs, ref) {
  const a = rs.map(body);
  ok(was + ': beide Antworten 2xx (200 fertig, 202 nur bei laeuft)', rs.every(fertigOderLaeuft), 'Status: ' + rs.map((r) => r.statusCode + ' ' + r.body).join(' | '));
  ok(was + ': genau ein Mailsatz (Kunde und Inhaber)', brevo().length === 2, 'Brevo-Aufrufe: ' + brevo().length);
  ok(was + ': genau ein Telegramm', telegramme().length === 1, 'Telegramme: ' + telegramme().length);
  ok(was + ': eine Antwort bestätigt, die andere ist duplicate',
    a.filter((x) => x.sent === 2).length === 1 && a.filter((x) => x.duplicate === true && x.sent === 0).length === 1,
    JSON.stringify(a));
  ok(was + ': beide Antworten tragen dieselbe Abholnummer',
    Number.isInteger(a[0].abholnr) && a[0].abholnr === a[1].abholnr, 'abholnr: ' + a.map((x) => x.abholnr).join('/'));
  ok(was + ': Bestellung steht auf completed', status(ref) === 'completed', 'Status: ' + status(ref));
}

(async () => {
  /* 1) Zwei interne Bestätigungen gleichzeitig ---------------------------- */
  console.log('\n[1] Webhook und Abgleich bestätigen gleichzeitig');
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    netz.length = 0;
    const rs = await Promise.all([mail.handler(intern(o)), mail.handler(intern(o))]);
    einmalBestaetigt('[1]', rs, ref);
  }

  /* 2) Firmenrechnung: eine Nummer ---------------------------------------- */
  console.log('\n[2] Firmenkunde: zwei interne Bestätigungen gleichzeitig');
  {
    const ref = neueRef(); const o = bestellung(ref, firma); offen(ref, o);
    const vorher = invSchluessel().length;
    netz.length = 0;
    const rs = await Promise.all([mail.handler(intern(o)), mail.handler(intern(o))]);
    einmalBestaetigt('[2]', rs, ref);
    const neu = invSchluessel().length - vorher;
    const r = rechnungenFuer(ref);
    ok('[2] genau eine Rechnungsnummer vergeben (ein neuer inv:-Eintrag)', neu === 1, 'neue inv:-Einträge: ' + neu);
    ok('[2] genau ein inv:-Eintrag für die Bestellung, Zuordnung ref: zeigt darauf',
      r.length === 1 && (lies('invoices', 'ref:' + ref) || {}).invoiceNo === r[0].invoiceNo,
      'Rechnungen: ' + r.map((x) => x.invoiceNo).join('+') + ', ref: ' + JSON.stringify(lies('invoices', 'ref:' + ref)));
  }

  console.log('\n[2b] Sperre nicht setzbar: zweite Schranke für die Rechnungsnummer');
  {
    const ref = neueRef(); const o = bestellung(ref, firma); offen(ref, o);
    schreibStoerung = (name, k) => name === 'orders' && k.startsWith('ol:');
    netz.length = 0;
    const rs = await Promise.all([mail.handler(intern(o)), mail.handler(intern(o))]);
    schreibStoerung = null;
    ok('[2b] Speicherfehler an der Sperre blockiert die Bestellung nicht',
      rs.some((r) => r.statusCode === 200 && body(r).sent === 2) && status(ref) === 'completed',
      'Status: ' + rs.map((r) => r.statusCode + ' ' + r.body).join(' | ') + ', o: ' + status(ref));
    const r = rechnungenFuer(ref);
    const nummern = new Set(brevo().filter((m) => m.to[0].email === o.email)
      .map((m) => ((m.htmlContent || '').match(/GNC-\d{4}-\d{4}/) || [''])[0]));
    ok('[2b] beide Läufe nutzen dieselbe Rechnungsnummer, ein inv:-Eintrag',
      r.length === 1 && nummern.size === 1 && nummern.has(r[0].invoiceNo),
      'inv:-Einträge: ' + r.map((x) => x.invoiceNo).join('+') + ', Nummern in Kundenmails: ' + [...nummern].join('+'));
  }

  /* 3) Webhook intern + Rückkehr extern ------------------------------------ */
  // Die Rückkehr fragt erst SumUp (D3-Block) und ist damit langsamer. Der
  // Webhook startet deshalb um 0 bis 200 ms versetzt, damit sich beide Läufe
  // an jeder Stelle des Zweigs treffen können.
  console.log('\n[3] Webhook (intern, versetzt) und Rückkehr des Kunden (extern, SumUp PAID)');
  {
    const stand = [];
    let alle200 = true, gleicheNr = true, erledigt = true, mailsOk = true;
    for (const versatz of [0, 25, 50, 75, 100, 125, 150, 175, 200]) {
      const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
      SUMUP.set('ck-' + ref, { status: 'PAID', ref });
      netz.length = 0;
      const rs = await Promise.all([
        mail.handler(extern(o, 'bestaetigung-' + ref)),
        warte(versatz).then(() => mail.handler(intern(o))),
      ]);
      const a = rs.map(body);
      alle200 = alle200 && rs.every(fertigOderLaeuft);
      gleicheNr = gleicheNr && Number.isInteger(a[0].abholnr) && a[0].abholnr === a[1].abholnr;
      erledigt = erledigt && status(ref) === 'completed';
      mailsOk = mailsOk && brevo().length === 2 && telegramme().length === 1;
      stand.push(versatz + ' ms: ' + brevo().length + ' Mails/' + telegramme().length + ' Tg');
    }
    ok('[3] beide Antworten 2xx bei jedem Versatz (200 fertig, 202 nur bei laeuft)', alle200);
    ok('[3] bei jedem Versatz genau ein Mailsatz und ein Telegramm', mailsOk, stand.join(' | '));
    ok('[3] beide Antworten tragen dieselbe Abholnummer', gleicheNr);
    ok('[3] Bestellung steht jeweils auf completed', erledigt);
  }

  /* 4) Hängengebliebene Sperre --------------------------------------------- */
  console.log('\n[4] Sperre älter als 30 s');
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 130000 });
    netz.length = 0;
    const r = await mail.handler(intern(o));
    ok('[4] nächster Aufruf übernimmt die alte Sperre und bestätigt',
      r.statusCode === 200 && body(r).sent === 2 && brevo().length === 2 && status(ref) === 'completed',
      'Antwort: ' + r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length + ', o: ' + status(ref));
  }
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 130000 });
    netz.length = 0;
    const rs = await Promise.all([mail.handler(intern(o)), mail.handler(intern(o))]);
    einmalBestaetigt('[4] zwei Aufrufe gegen eine alte Sperre (nur einer übernimmt)', rs, ref);
  }
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 130000 });
    ohneMetadaten = true;
    netz.length = 0;
    const r = await mail.handler(intern(o));
    ohneMetadaten = false;
    ok('[4] Speicher ohne getWithMetadata: alte Sperre wird trotzdem übernommen',
      r.statusCode === 200 && body(r).sent === 2 && brevo().length === 2 && status(ref) === 'completed',
      'Antwort: ' + r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length);
  }
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 5000 });
    netz.length = 0;
    const r = await mail.handler(intern(o));
    const a = body(r);
    ok('[4] frische Sperre: kein Versand, Antwort 202 duplicate und laeuft mit Abholnummer',
      r.statusCode === 202 && a.duplicate === true && a.laeuft === true && a.sent === 0 && Number.isInteger(a.abholnr)
        && brevo().length === 0 && telegramme().length === 0 && status(ref) === 'pending',
      'Antwort: ' + r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length + ', o: ' + status(ref));
  }

  // Gesamtprüfung I1: Grenze 30 s statt 120 s
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 40000 });
    netz.length = 0;
    const r = await mail.handler(intern(o));
    ok('[4] Sperre 40 s alt (über 30 s): nächster Aufruf übernimmt und bestätigt',
      r.statusCode === 200 && body(r).sent === 2 && brevo().length === 2 && status(ref) === 'completed',
      'Antwort: ' + r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length + ', o: ' + status(ref));
  }
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 25000 });
    netz.length = 0;
    const r = await mail.handler(intern(o));
    ok('[4] Sperre 25 s alt (unter 30 s): weiter 202 laeuft, kein Versand',
      r.statusCode === 202 && body(r).laeuft === true && brevo().length === 0 && status(ref) === 'pending',
      'Antwort: ' + r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length);
  }

  /* 5) Halter scheitert ---------------------------------------------------- */
  console.log('\n[5] Halter scheitert am Mailversand');
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    brevoStoerung = true;
    netz.length = 0;
    const r1 = await mail.handler(intern(o));
    brevoStoerung = false;
    ok('[5] Brevo 500: send-email antwortet mit >= 500', r1.statusCode >= 500, 'Status: ' + r1.statusCode);
    ok('[5] danach ist die Sperre weg und die Bestellung offen',
      lies('orders', 'ol:' + ref) === null && status(ref) === 'pending',
      'ol: ' + JSON.stringify(lies('orders', 'ol:' + ref)) + ', o: ' + status(ref));
    netz.length = 0;
    const r2 = await mail.handler(intern(o));
    ok('[5] zweiter Aufruf läuft durch und bestätigt',
      r2.statusCode === 200 && body(r2).sent === 2 && brevo().length === 2 && status(ref) === 'completed',
      'Antwort: ' + r2.statusCode + ' ' + r2.body + ', Brevo: ' + brevo().length);
  }

  /* 6) Barbestellung zweimal gleichzeitig ---------------------------------- */
  console.log('\n[6] Barbestellung zweimal gleichzeitig, ohne Idempotency-Key');
  {
    const ref = neueRef(); const o = bestellung(ref, { payment: 'cash' });
    netz.length = 0;
    const rs = await Promise.all([mail.handler(extern(o)), mail.handler(extern(o))]);
    einmalBestaetigt('[6]', rs, ref);
  }

  /* 7) Idempotenz-Hülle ---------------------------------------------------- */
  console.log('\n[7] mitIdempotenz: gleicher Schlüssel, gleicher Inhalt, gleichzeitig');
  {
    let laeufe = 0;
    const h = mitIdempotenz(async () => {
      laeufe++;
      await warte(50);
      return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lauf: laeufe }) };
    }, { bereich: 'geld-test' });
    const KEY = 'geld-11111111-2222-4333-8444-555555555555';
    const anfrage = () => ({ httpMethod: 'POST', headers: { 'idempotency-key': KEY }, body: '{"betrag":20}' });
    const rs = await Promise.all([h(anfrage()), h(anfrage())]);
    ok('[7] Handler läuft genau einmal', laeufe === 1, 'Läufe: ' + laeufe);
    const echt = rs.filter((r) => r.statusCode === 200 && !(r.headers || {})['Idempotent-Replayed']);
    const zweite = rs.filter((r) => r !== echt[0]);
    ok('[7] zweite Antwort ist 409 mit Retry-After oder die wiedergegebene Antwort',
      echt.length === 1 && zweite.length === 1 && (
        (zweite[0].statusCode === 409 && (zweite[0].headers || {})['Retry-After'] === '1')
        || ((zweite[0].headers || {})['Idempotent-Replayed'] === 'true' && zweite[0].body === echt[0].body)),
      rs.map((r) => r.statusCode + ' ' + r.body).join(' | '));
    const spaeter = await h(anfrage());
    ok('[7] späterer Versuch bekommt die gespeicherte Antwort', laeufe === 1 && spaeter.headers['Idempotent-Replayed'] === 'true',
      spaeter.statusCode + ' ' + spaeter.body);
  }

  /* 8) F2: Zwischenstand „läuft“ als 202, nicht 24 h gemerkt -------------- */
  console.log('\n[8] Zwischenstand „läuft“ ist 202 und wird nicht gemerkt (F2)');
  {
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    SUMUP.set('ck-' + ref, { status: 'PAID', ref });
    const KEY = 'bestaetigung-' + ref;
    netz.length = 0;
    // Der Webhook hält die Sperre (Brevo langsam), die Rückkehr des Kunden mit
    // Schlüssel kommt, während er noch Mails verschickt
    brevoLangsam = 300;
    const [w, k] = await Promise.all([mail.handler(intern(o)), warte(5).then(() => mail.handler(extern(o, KEY)))]);
    brevoLangsam = 0;
    ok('[8] Webhook bestätigt (200, sent 2)', w.statusCode === 200 && body(w).sent === 2, w.statusCode + ' ' + w.body);
    ok('[8] gleichzeitige Rückkehr bekommt 202 mit duplicate und laeuft',
      k.statusCode === 202 && body(k).laeuft === true && body(k).duplicate === true && body(k).sent === 0 && body(k).abholnr === body(w).abholnr,
      k.statusCode + ' ' + k.body);
    ok('[8] Bestellung completed, genau ein Mailsatz', status(ref) === 'completed' && brevo().length === 2, 'o: ' + status(ref) + ', Brevo: ' + brevo().length);
    netz.length = 0;
    const k2 = await mail.handler(extern(o, KEY));
    const d2 = body(k2);
    ok('[8] dieselbe Anfrage mit demselben Schlüssel danach: Doppelt-Antwort statt des alten Zwischenstands',
      k2.statusCode === 200 && d2.duplicate === true && d2.laeuft !== true && !(k2.headers || {})['Idempotent-Replayed']
        && d2.abholnr === body(w).abholnr && brevo().length === 0,
      k2.statusCode + ' ' + k2.body + ' ' + JSON.stringify(k2.headers || {}));
  }
  {
    let laeufe = 0;
    const h = mitIdempotenz(async () => {
      laeufe++;
      return { statusCode: laeufe === 1 ? 202 : 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lauf: laeufe }) };
    }, { bereich: 'geld-test-202' });
    const KEY = 'geld-22222222-3333-4444-8555-666666666666';
    const anfrage = () => ({ httpMethod: 'POST', headers: { 'idempotency-key': KEY }, body: '{"betrag":21}' });
    const r1 = await h(anfrage());
    const r2 = await h(anfrage());
    ok('[8] mitIdempotenz merkt 202 nicht: der nächste Versuch läuft echt',
      r1.statusCode === 202 && r2.statusCode === 200 && laeufe === 2 && !(r2.headers || {})['Idempotent-Replayed'],
      r1.statusCode + '/' + r2.statusCode + ', Läufe: ' + laeufe);
  }

  /* 9) F3: Admin „Abschließen“ meldet nicht zu früh fertig ----------------- */
  console.log('\n[9] Admin „Abschließen“ und „Zahlung prüfen“ bei laufender Bestätigung (F3)');
  {
    process.env.ZWEI_FAKTOR = 'aus';
    process.env.ADMIN_PASSWORD = 'admin-test-erfunden';
    const aktion = require(F + '/orders-action.js');
    const admin = (reference, action) => aktion.handler({
      httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.31.0.' + (ipZ++ % 250) },
      body: JSON.stringify({ password: 'admin-test-erfunden', reference, action }),
    });
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    lege('orders', 'ol:' + ref, { at: Date.now() - 5000 });   // ein anderer Lauf bestätigt gerade
    netz.length = 0;
    let r = await admin(ref, 'complete');
    ok('[9] Abschließen, Bestätigung läuft: nicht completed, sondern tatsächlicher Stand (pending) mit laeuft',
      r.statusCode === 200 && body(r).status === 'pending' && body(r).laeuft === true && brevo().length === 0,
      r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length);
    daten.delete('orders|ol:' + ref);
    netz.length = 0;
    r = await admin(ref, 'complete');
    ok('[9] Abschließen ohne laufende Bestätigung: completed wie bisher, ein Mailsatz',
      r.statusCode === 200 && body(r).status === 'completed' && !body(r).laeuft && status(ref) === 'completed' && brevo().length === 2,
      r.statusCode + ' ' + r.body + ', Brevo: ' + brevo().length);

    const ref2 = neueRef(); const o2 = bestellung(ref2); offen(ref2, o2);
    SUMUP.set('ck-' + ref2, { status: 'PAID', ref: ref2 });
    lege('orders', 'ol:' + ref2, { at: Date.now() - 5000 });
    r = await admin(ref2, 'check');
    ok('[9] Zahlung prüfen, SumUp PAID, Bestätigung läuft: nicht completed, payStatus PAID, laeuft',
      r.statusCode === 200 && body(r).status === 'pending' && body(r).payStatus === 'PAID' && body(r).laeuft === true,
      r.statusCode + ' ' + r.body);
    delete process.env.ADMIN_PASSWORD;
    delete process.env.ZWEI_FAKTOR;
  }

  /* 10) I2: Wiederholung einer Firmenbestellung ohne Firmencheck ---------- */
  console.log('\n[10] Firmenbestellung: Wiederholung scheitert nicht am Firmencheck (Aufgabe 4, I2)');
  {
    const fs = require('fs');
    const crypto = require('crypto');
    const W = path.join(__dirname, '..');
    const FL = require(F + '/lib/firmen.js');
    const SK = require(path.join(W, 'speisekarte.js'));
    // Echte Steuerfunktionen aus index.html, wie in werkzeug/firmen-test.js
    const html = fs.readFileSync(path.join(W, 'index.html'), 'utf8');
    const sv = html.indexOf('const VAT_FOOD = 7;');
    const sb = html.indexOf('/* ====', html.indexOf('function buildVatSummary'));
    const STEUER = new Function('MENU', 'entryUnitPrice', html.slice(sv, sb) + '\nreturn { splitVat, buildVatSummary };')(SK.MENU, SK.einzelpreis);
    // Firma mit Monatslimit 40 € (erfundene Werte)
    const FID = 'gelditest', FCODE = 'FIRMA-GELDQZ';
    lege('firmen', 'code:' + FCODE, { id: FID });
    lege('firmen', 'firma:' + FID, { id: FID, code: FCODE, aktiv: true, name: 'Geld Test GmbH', domains: [], limit: 40 });
    const KORB = { classic: { menuId: 'classic', qty: 2, double: false } };
    let fZ = 0;
    // Referenz mit aktuellem Zeitstempel (bestellungFreigeben prüft ± 2 Tage)
    const firmaRef = () => 'GNC-' + (Date.now() + (++fZ) * 7);
    const firmaBestellung = (ref) => {
      const k = ++kundeZ;
      const sub = SK.warenwert(KORB);
      const items = Object.values(KORB).map((e) => {
        const it = SK.MENU.find((m) => m.id === e.menuId);
        const up = SK.einzelpreis(e);
        return { name: it.name, qty: e.qty, price: up, total: up * e.qty, double: !!e.double, isMenu: false, vatSplit: STEUER.splitVat(e, up * e.qty) };
      });
      return {
        reference: ref, name: 'Mara Test', email: 'mara' + k + '@example.org', phone: '0170 66' + String(k).padStart(5, '0'), note: '',
        mode: 'pickup', payment: 'firma', items, subtotal: sub, discount: 0, loyaltyDiscount: 0, loyaltyApplied: false, deliveryFee: 0, tip: 0,
        total: SK.gesamtbetrag({ warenwert: sub, liefergebuehr: 0 }), cartSnapshot: KORB, firmaCode: FCODE,
        vat: STEUER.buildVatSummary(KORB, 0, 0, 0), deliveryAddress: null,
      };
    };
    // Andere Bestellungen der Firma in diesem Monat: bringen sie über das Limit
    let andereZ = 0;
    const ueberLimit = async (betrag) => FL.bestellungVermerken({ firma: FID, reference: 'GNC-' + (1765200000000 + (++andereZ)), total: betrag, name: 'Kollegin' });
    const nutzungHat = async (ref) => !!(await FL.nutzungLesen(FID, FL.monatVon(Date.now()))).eintraege[ref];
    const idemId = (key) => 'mail/' + crypto.createHash('sha256').update(key, 'utf8').digest('hex');
    const ist403 = (r) => r.statusCode === 403 && body(r).error === 'firma';

    // a) Erster Versuch steht (o: completed), zählt aber nicht im Monat (Vermerk
    //    gescheitert), die Firma ist inzwischen über dem Limit. Die Idempotenz-
    //    Hülle hat keine Antwort: ihr Läuft-Merker ist älter als 60 s.
    {
      const ref = firmaRef(); const o = firmaBestellung(ref); const KEY = 'bestaetigung-' + ref;
      schreibStoerung = (name, k) => name === 'firmen' && k.startsWith('nutzung:');
      netz.length = 0;
      const r1 = await mail.handler(extern(o, KEY));
      schreibStoerung = null;
      ok('[10a] erster Versuch bestätigt (200, sent 2), Bestellung completed', r1.statusCode === 200 && body(r1).sent === 2 && status(ref) === 'completed',
        r1.statusCode + ' ' + r1.body + ', o: ' + status(ref));
      ok('[10a] Vermerk im Monat fehlt (Voraussetzung des Falls)', !(await nutzungHat(ref)));
      await ueberLimit(30);
      const e = lies('idempotenz', idemId(KEY));
      lege('idempotenz', idemId(KEY), { status: 'laeuft', t: Date.now() - 61000, inhalt: e && e.inhalt });
      netz.length = 0;
      const r2 = await mail.handler(extern(o, KEY));
      const d2 = body(r2);
      ok('[10a] Wiederholung: kein 403 firma, sondern 200 duplicate mit derselben Abholnummer',
        r2.statusCode === 200 && d2.duplicate === true && d2.sent === 0 && d2.abholnr === body(r1).abholnr && !ist403(r2),
        r2.statusCode + ' ' + r2.body);
      ok('[10a] keine zweite Mail, kein zweites Telegramm', brevo().length === 0 && telegramme().length === 0, 'Brevo: ' + brevo().length + ', Tg: ' + telegramme().length);
    }
    // b) Erster Versuch läuft noch (frische Sperre ol:, noch kein Datensatz),
    //    Firma über dem Limit: 202 „läuft“ statt 403
    {
      const ref = firmaRef(); const o = firmaBestellung(ref);
      await ueberLimit(30);
      lege('orders', 'ol:' + ref, { at: Date.now() - 5000 });
      netz.length = 0;
      const r = await mail.handler(extern(o, 'bestaetigung-' + ref));
      const d = body(r);
      ok('[10b] frische Sperre, Firma über dem Limit: 202 duplicate und laeuft statt 403',
        r.statusCode === 202 && d.duplicate === true && d.laeuft === true && d.sent === 0 && Number.isInteger(d.abholnr) && !ist403(r),
        r.statusCode + ' ' + r.body);
      ok('[10b] nichts verschickt, nichts im Monat vermerkt', brevo().length === 0 && telegramme().length === 0 && !(await nutzungHat(ref)) && status(ref) === undefined,
        'Brevo: ' + brevo().length + ', o: ' + status(ref));
    }
    // Gegenproben: der Firmencheck greift wie bisher
    {
      const ref = firmaRef(); const o = firmaBestellung(ref);
      netz.length = 0;
      const r = await mail.handler(extern(o, 'bestaetigung-' + ref));
      ok('[10c] neue Firmenbestellung über dem Limit: 403 firma limit wie bisher, nichts verschickt',
        ist403(r) && body(r).grund === 'limit' && brevo().length === 0 && status(ref) === undefined, r.statusCode + ' ' + r.body);
    }
    {
      const ref = firmaRef(); const o = firmaBestellung(ref);
      lege('orders', 'ol:' + ref, { at: Date.now() - 130000 });
      netz.length = 0;
      const r = await mail.handler(extern(o, 'bestaetigung-' + ref));
      ok('[10d] alte Sperre (abgebrochener Lauf) ohne Datensatz: Firmencheck wie bisher (403), keine Bestellung ohne Prüfung',
        ist403(r) && brevo().length === 0 && status(ref) === undefined, r.statusCode + ' ' + r.body);
    }
    {
      const ref = firmaRef(); const o = firmaBestellung(ref);
      offen(ref, Object.assign({}, o, { payment: 'sumup' }));
      netz.length = 0;
      const r = await mail.handler(extern(o, 'bestaetigung-' + ref));
      ok('[10e] offener SumUp-Datensatz (pending) mit derselben Referenz: Firmencheck wie bisher (403)',
        ist403(r) && brevo().length === 0 && status(ref) === 'pending', r.statusCode + ' ' + r.body);
    }
  }

  /* 11) Brevo oder Telegram hängen: Frist aus der Restzeit ----------------- */
  // Gesamtprüfung Minor 3, seit der zweiten Nachbesserung (W1) nicht mehr fest
  // 4 s, sondern aus der verbleibenden Laufzeit. Die Zeiten laufen hier im
  // Maßstab 1:4 (Limit 2,5 s statt 10 s), damit der Test nicht 8 s wartet.
  console.log('\n[11] Brevo oder Telegram hängen: Frist aus der Restzeit (Maßstab 1:4, Gesamtprüfung Minor 3, W1)');
  const VZ = mail.VERSAND_ZEIT || null;
  ok('[11] Versandzeiten einstellbar wie ZEIT in lib/kasse-abloesen.js (Limit 10 s, Rest 2 s, mindestens 1,5 s)',
    !!VZ && VZ.limitMs === 10000 && VZ.reserveMs === 2000 && VZ.minMs === 1500, JSON.stringify(VZ));
  const VZ_ECHT = VZ ? Object.assign({}, VZ) : null;
  const klein = () => { if (VZ) Object.assign(VZ, { limitMs: 2500, reserveMs: 500, minMs: 375 }); };
  const echt = () => { if (VZ) Object.assign(VZ, VZ_ECHT); };
  const mitDeckel = (p, ms) => Promise.race([p, warte(ms || 7000).then(() => 'haengt')]);
  {
    klein();
    const refB = neueRef(); const oB = bestellung(refB); offen(refB, oB);
    const refT = neueRef(); const oT = bestellung(refT); offen(refT, oT);
    // Bestellung B: beide Brevo-Mails hängen. Bestellung T: nur das Telegramm hängt.
    haengt = (u, b) => (u.includes('api.brevo.com') && b.includes(refB)) || (u.includes('api.telegram.org') && b.includes(refT));
    netz.length = 0;
    const t0 = Date.now();
    const [rB, rT] = await Promise.all([
      mitDeckel(mail.handler(intern(oB))).then((r) => ({ r, ms: Date.now() - t0 })),
      mitDeckel(mail.handler(intern(oT))).then((r) => ({ r, ms: Date.now() - t0 })),
    ]);
    haengt = null;
    echt();
    ok('[11] Brevo hängt: Antwort >= 500 vor dem Limit (2,5 s im Maßstab), nicht erst beim Abbruch',
      rB.r !== 'haengt' && rB.r.statusCode >= 500 && rB.ms >= 1000 && rB.ms < 2500,
      (rB.r === 'haengt' ? 'hängt nach 7 s noch' : rB.r.statusCode + ' ' + rB.r.body) + ', ' + rB.ms + ' ms');
    ok('[11] … Sperre gelöst, Bestellung offen (Abgleich oder Webhook versuchen neu)',
      lies('orders', 'ol:' + refB) === null && status(refB) === 'pending',
      'ol: ' + JSON.stringify(lies('orders', 'ol:' + refB)) + ', o: ' + status(refB));
    ok('[11] Telegram hängt: vor dem Limit 200 mit beiden Mails, Bestellung completed',
      rT.r !== 'haengt' && rT.r.statusCode === 200 && body(rT.r).sent === 2 && status(refT) === 'completed' && rT.ms >= 1000 && rT.ms < 2500,
      (rT.r === 'haengt' ? 'hängt nach 7 s noch' : rT.r.statusCode + ' ' + rT.r.body) + ', ' + rT.ms + ' ms');
  }

  /* 12) Zweite Nachbesserung W1: Frist aus der Restzeit, allSettled -------- */
  // Mit der festen Frist von 4 s brach ein langsames, aber erfolgreiches Brevo
  // ab: 502, die Hülle merkt sich nichts, finally löst die Sperre, und die
  // Wiederholung schickte Mails und Telegramm noch einmal. Jetzt gilt je
  // Versandaufruf die Restzeit bis 8 s nach dem Start des Handlers (mindestens
  // 1,5 s), so bleiben etwa 2 s für afterOrderHooks.
  console.log('\n[12] Versandfrist aus der verbleibenden Laufzeit, alle Kanäle laufen zu Ende (zweite Nachbesserung W1)');
  {
    // a) echte Zeiten: Brevo braucht 5 s und liefert dann 201
    echt();
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    netzRegel = (u, b) => (u.includes('api.brevo.com') && b.includes(ref) ? { ms: 5000 } : null);
    netz.length = 0;
    const t0 = Date.now();
    const r1 = await mitDeckel(mail.handler(intern(o)), 9500);
    const ms = Date.now() - t0;
    netzRegel = null;
    await warte(100);
    const r2 = await mail.handler(intern(o));   // Wiederholung durch Webhook oder Abgleich
    ok('[12a] Brevo antwortet nach 5 s mit 201: 200 mit beiden Mails, Bestellung completed',
      r1 !== 'haengt' && r1.statusCode === 200 && body(r1).sent === 2 && status(ref) === 'completed' && ms >= 4900 && ms < 9500,
      (r1 === 'haengt' ? 'hängt' : r1.statusCode + ' ' + r1.body) + ', ' + ms + ' ms, o: ' + status(ref));
    ok('[12a] … Wiederholung ist duplicate: genau ein Mailsatz und ein Telegramm',
      r2.statusCode === 200 && body(r2).duplicate === true && brevo().length === 2 && telegramme().length === 1,
      r2.statusCode + ' ' + r2.body + ', Brevo: ' + brevo().length + ', Tg: ' + telegramme().length);
  }
  {
    // b) später Start: Vor dem Handler hängt die Idempotenz-Hülle 1,2 s am
    //    Speicher (Maßstab 1:4, Limit 2,5 s). Die Frist zählt ab dem Start des
    //    exportierten Handlers, wird also kürzer, und die Function endet vor dem Limit.
    klein();
    const ref = neueRef(); const o = bestellung(ref, { payment: 'cash' });
    let einmal = 1200;
    speicherWarten = (name) => { if (name !== 'idempotenz' || !einmal) return 0; const w = einmal; einmal = 0; return w; };
    haengt = (u, b) => u.includes('api.brevo.com') && b.includes(ref);
    netz.length = 0;
    const t0 = Date.now();
    const r = await mitDeckel(mail.handler(extern(o, 'bestaetigung-' + ref)), 6000);
    const ms = Date.now() - t0;
    haengt = null; speicherWarten = null;
    echt();
    ok('[12b] später Start (1,2 s vor dem Handler): kürzere Frist, Antwort >= 500 vor dem Limit (2,5 s im Maßstab)',
      r !== 'haengt' && r.statusCode >= 500 && ms >= 1200 && ms < 2500,
      (r === 'haengt' ? 'hängt' : r.statusCode + ' ' + r.body) + ', ' + ms + ' ms');
    ok('[12b] … Sperre gelöst, nichts als fertig gemerkt (Wiederholung darf neu laufen)',
      lies('orders', 'ol:' + ref) === null && status(ref) !== 'completed',
      'ol: ' + JSON.stringify(lies('orders', 'ol:' + ref)) + ', o: ' + status(ref));
  }
  {
    // c) Netlify meldet die Restzeit (context.getRemainingTimeInMillis): sie gilt,
    //    wenn sie knapper ist als die Rechnung ab dem Start
    klein();
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    haengt = (u, b) => u.includes('api.brevo.com') && b.includes(ref);
    netz.length = 0;
    const t0 = Date.now();
    const kontext = { getRemainingTimeInMillis: () => 900 - (Date.now() - t0) };
    const r = await mitDeckel(mail.handler(intern(o), kontext), 6000);
    const ms = Date.now() - t0;
    haengt = null;
    echt();
    ok('[12c] Restzeit laut Netlify 0,9 s: Frist daraus, Antwort >= 500 vor Ablauf der Restzeit',
      r !== 'haengt' && r.statusCode >= 500 && ms < 900,
      (r === 'haengt' ? 'hängt' : r.statusCode + ' ' + r.body) + ', ' + ms + ' ms');
  }
  {
    // d) allSettled: Die Kundenmail scheitert sofort (Brevo 500). Inhaber-Mail
    //    und Telegramm brauchen 400 ms. Die Antwort kommt erst, wenn beide fertig
    //    sind, statt die Function mit offenen Aufrufen zu beenden.
    const ref = neueRef(); const o = bestellung(ref); offen(ref, o);
    const anKunde = (b) => { try { return JSON.parse(b).to[0].email === o.email; } catch (e) { return false; } };
    netzRegel = (u, b) => {
      if (!b.includes(ref)) return null;
      if (u.includes('api.brevo.com') && anKunde(b)) return { ms: 0, status: 500 };
      return { ms: 400 };
    };
    fertig.length = 0;
    netz.length = 0;
    const r = await mail.handler(intern(o));
    const fertigBeiAntwort = fertig.filter((x) => x.body.includes(ref)).length;
    await warte(500);
    netzRegel = null;
    ok('[12d] Kundenmail scheitert sofort: 502 erst, wenn Inhaber-Mail und Telegramm fertig sind (allSettled)',
      r.statusCode >= 500 && fertigBeiAntwort === 3,
      r.statusCode + ' ' + r.body + ', fertig bei der Antwort: ' + fertigBeiAntwort + ' von 3');
    ok('[12d] … Antwort wie bisher: Fehler, Sperre gelöst, Bestellung offen',
      lies('orders', 'ol:' + ref) === null && status(ref) === 'pending',
      'ol: ' + JSON.stringify(lies('orders', 'ol:' + ref)) + ', o: ' + status(ref));
  }

  console.log(`\n${n - fehler} von ${n} grün`);
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Abbruch:', e && e.stack); process.exit(1); });
