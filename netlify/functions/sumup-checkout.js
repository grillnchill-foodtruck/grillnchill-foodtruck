/**
 * ============================================================
 *  GRILL'N CHILL – SumUp Hosted Checkout (Netlify Function)
 * ============================================================
 *
 *  Diese Datei läuft als serverlose Funktion auf Netlify.
 *  Sie ersetzt die PHP-Datei – Netlify unterstützt kein PHP.
 *
 *
 *  SETUP IN 3 SCHRITTEN:
 *  ====================
 *
 *  1. SUMUP-DATEN HOLEN
 *     - Login auf https://developer.sumup.com
 *     - Sandbox-Account anlegen unter "Developer Settings" → "Sandboxes"
 *     - Oben rechts zum Sandbox-Account wechseln
 *     - API-Key erstellen unter "Developer Settings" → "API Keys"
 *     - Merchant Code aus "Profile/Settings" notieren
 *
 *  2. ENVIRONMENT VARIABLES BEI NETLIFY EINTRAGEN
 *     - Netlify-Dashboard öffnen → Site Settings → Environment Variables
 *     - Folgende Variablen anlegen:
 *
 *       SUMUP_API_KEY        = sup_sk_xxx... (dein API-Key)
 *       SUMUP_MERCHANT_CODE  = MXXXXXX (dein Merchant-Code)
 *       SUMUP_SANDBOX        = true (für Tests) oder false (Live)
 *
 *     - Site neu deployen, damit die Variablen aktiv werden
 *
 *  3. TEST IM BROWSER
 *     - Gehe zu: https://deine-domain.netlify.app/.netlify/functions/sumup-checkout
 *     - Du siehst eine Status-Seite mit ✓ / ✗ Checks
 *
 *
 *  TESTKARTEN (Sandbox-Modus, Stand 2026):
 *  - Erfolgreich (Visa):    4200 0000 0000 0091
 *  - Erfolgreich (Mastercard): 5200 0000 0000 0007
 *  - Fehlgeschlagen:        Bestellbetrag auf 11.00 €, 42.01 €, 42.76 € oder 42.91 €
 *  - CVV:                   beliebige 3 Ziffern (z.B. 123)
 *  - Ablauf:                beliebiges zukünftiges Datum (z.B. 12/30)
 *
 * ============================================================
 */

const SUMUP_API_BASE = 'https://api.sumup.com/v0.1';

// Helper: JSON response
// Bestell-Archiv: eingehende Online-Zahlungen als "pending" sichern, damit eine
// bezahlte Bestellung auch dann nachverfolgbar ist, wenn der Kunde nach der
// Zahlung nicht zur Website zurückkehrt (Abgleich: orders-reconcile.js).
const { getStore } = require('@netlify/blobs');
const { pruefeUndKorrigiere } = require('./lib/preisberechnung');
const { schutz, saeubern, grenzen } = require('./lib/bremse');
const { telegram } = require('./lib/telegram');
const { kasseAbloesen, anlegeFrist, abrufMitFrist } = require('./lib/kasse-abloesen');
function ordersStore() {
  const opts = { name: 'orders', consistency: 'strong' };
  if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opts.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
    opts.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opts);
}

const json = (statusCode, body, extraHeaders = {}) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key',
    ...extraHeaders,
  },
  body: JSON.stringify(body),
});

// Helper: HTML response
const html = (statusCode, htmlBody) => ({
  statusCode,
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
  body: htmlBody,
});

// Idempotenz-Hülle siehe Dateiende (lib/idempotenz.js)
const kasseHandler = async (event) => {
  const start = Date.now();   // Frist für das Anlegen bei SumUp (anlegeFrist, unter dem Netlify-Limit)
  // Grundschutz: Anfragen je Absender und Größe begrenzen (lib/bremse.js)
  const bremseHalt = await schutz(event, { name: 'kasse', max: 20, maxKB: 96 });
  if (bremseHalt) return bremseHalt;
  const apiKey       = process.env.SUMUP_API_KEY || '';
  const merchantCode = process.env.SUMUP_MERCHANT_CODE || '';
  const sandboxMode  = (process.env.SUMUP_SANDBOX || 'true').toLowerCase() === 'true';
  const returnUrl    = process.env.URL || 'https://grillnchill-foodtruck.de'; // Netlify setzt URL automatisch

  // ============================================================
  //  CORS Preflight
  // ============================================================
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key',
    }, body: '' };
  }

  // ============================================================
  //  GET: früher eine öffentliche Statusseite zur SumUp-Einrichtung.
  //  Die Einstellungen stehen in Netlify, nicht im offenen Netz.
  if (event.httpMethod === 'GET') {
    return json(200, { ok: true });
  }

  // ============================================================
  //  POST: Checkout erstellen
  // ============================================================
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  // Konfig-Check
  if (!apiKey || apiKey.startsWith('HIER_') || !merchantCode || merchantCode.startsWith('HIER_')) {
    return json(500, {
      error: 'SumUp-Backend nicht konfiguriert',
      hint:  'Bitte SUMUP_API_KEY und SUMUP_MERCHANT_CODE in Netlify Environment Variables eintragen.'
    });
  }

  let input;
  try {
    input = saeubern(JSON.parse(event.body || '{}'), { maxText: 4000 });

  // Stiller Rückzieher: Kunde ist aus dem SumUp-Fenster zurückgekehrt, ohne zu zahlen.
  // Der Vorgang wird storniert, als hätte es ihn nie gegeben (kein Phantom im Admin).
  // Sicherheit: Referenz + geheime Checkout-ID müssen passen; nur Status 'pending'.
  // Vorher fragt lib/kasse-abloesen.js SumUp: bezahlt bleibt bezahlt, offen wird
  // bei SumUp deaktiviert. Geht danach doch eine Zahlung ein, belebt der Webhook
  // den Vorgang wieder (und orders-reconcile prüft 48 h nach).
  if (input.cancelOnly === true) {
    let ergebnis = 'unklar';
    try {
      ({ ergebnis } = await kasseAbloesen(ordersStore(), input.supersedes, { apiKey, muster: /^GNC-/, grund: 'user_back' }));
    } catch (e) { ergebnis = 'unklar'; }
    return json(200, { ok: true, cancelled: ergebnis === 'storniert', bezahlt: ergebnis === 'bezahlt', unklar: ergebnis === 'unklar' });
  }
  } catch (e) {
    return json(400, { error: 'Invalid JSON body' });
  }

  // Apple Pay in der iOS-App (ab Build 8) und Google Pay: Token verarbeiten
  if (input.aktion === 'applepay') return walletVerarbeiten(event, input, apiKey, 'apple_pay');
  if (input.aktion === 'googlepay') return walletVerarbeiten(event, input, apiKey, 'google_pay');

  // Je E-Mail, je Telefon und Notbremse über alle Absender (lib/bremse.js,
  // GRENZEN.kasse). Erst hier, damit der Rückzieher (cancelOnly) nicht zählt.
  {
    const o = (input.order && typeof input.order === 'object') ? input.order : {};
    const k = (input.customer && typeof input.customer === 'object') ? input.customer : {};
    const kassenHalt = await grenzen(event, 'kasse', { mail: o.email || k.email, tel: o.phone || k.phone });
    if (kassenHalt) return kassenHalt;
  }

  // Der belastete Betrag wird SERVERSEITIG aus dem Warenkorb nachgerechnet.
  //
  // Vorher wurde order.total übernommen (mit input.amount als Gegenprobe).
  // Beide Zahlen kamen aus dem Browser des Kunden und liessen sich in der
  // Anfrage frei setzen – eine veränderte Anfrage konnte 1 € für einen
  // 50-€-Warenkorb zahlen. Die Gegenprobe half nicht, weil sie zwei Werte
  // derselben, nicht vertrauenswürdigen Seite verglich.
  //
  // lib/preisberechnung.js baut den Preis aus cartSnapshot und speisekarte.js
  // neu auf – derselben Datei, die auch der Browser lädt. Kann sie nicht
  // sicher rechnen, bleibt es beim gemeldeten Betrag: ein Bestellabbruch ist
  // teurer als ein Betrugsversuch. Details im Kopf jener Datei.
  const hasOrderTotal = input.order && typeof input.order === 'object'
    && typeof input.order.total === 'number' && isFinite(input.order.total);
  if (!input.amount && !hasOrderTotal) {
    return json(400, { error: 'Missing amount' });
  }
  let amount = Math.round(parseFloat(input.amount) * 100) / 100;
  if (hasOrderTotal) {
    const orderTotal = Math.round(input.order.total * 100) / 100;
    if (isNaN(amount) || Math.abs(amount - orderTotal) > 0.01) {
      amount = orderTotal;
    }
  }
  let treueFreigabe = null;   // geprüfte Treue-Art, kommt ins Archiv (siehe preisberechnung.js)
  if (input.order && typeof input.order === 'object') {
    // Schreibt den geprüften Betrag in input.order zurück, damit Archiv,
    // Ticket und Mail dieselbe Zahl zeigen wie die Belastung.
    const preis = await pruefeUndKorrigiere(input.order);
    if (preis && preis.sicher) amount = preis.betrag;
    if (preis && preis.treueFreigabe) treueFreigabe = preis.treueFreigabe;
  }
  if (isNaN(amount) || amount < 1.0 || amount > 500.0) {
    return json(400, { error: 'Amount out of bounds', hint: 'Betrag muss zwischen 1 und 500 € liegen' });
  }

  const reference = (input.reference || `GNC-${Date.now()}`)
    .replace(/[^A-Za-z0-9-]/g, '')
    .substring(0, 90);
  const description = (input.description || 'Grilln Chill Bestellung')
    .replace(/<[^>]*>/g, '')
    .substring(0, 100);
  const customer = input.customer || {};

  /* „Bezahlen ohne Umweg“: Der Browser möchte das SumUp-Widget direkt in der
     Kasse zeigen. Ob das erlaubt ist, entscheidet der Admin-Schalter hier im
     Server, nicht der Browser. Steht er aus (Werkszustand) oder ist er nicht
     lesbar, bekommt der Browser wie bisher die gehostete SumUp-Seite. */
  let zahlweg = 'weiterleitung';
  if (input.zahlweg === 'widget' || input.zahlweg === 'applepay' || input.zahlweg === 'googlepay') {
    try {
      const e = await require('./lib/zahl-einstellungen').lesen();
      if (input.zahlweg === 'widget' && e.direktZahlung) zahlweg = 'widget';
      // Apple Pay in der App: eigener Schalter, sieht nur die App ab Build 8
      if (input.zahlweg === 'applepay' && e.applePayApp) zahlweg = 'applepay';
      // Google Pay: nur im Modus „an“ (im Testmodus wird nie bezahlt)
      if (input.zahlweg === 'googlepay' && e.googlePay === 'an') zahlweg = 'googlepay';
    } catch (e) { zahlweg = 'weiterleitung'; }
  }

  const payload = {
    checkout_reference: reference,
    amount: Math.round(amount * 100) / 100,
    currency: 'EUR',
    merchant_code: merchantCode,
    description,
    // return_url = Server-Callback von SumUp (Realtime-Statusmeldung → Webhook),
    // redirect_url = Browser-Rückkehr des Kunden nach der Zahlung.
    return_url:   `${returnUrl}/.netlify/functions/sumup-webhook`,
    redirect_url: `${returnUrl}/index.html?payment=return&ref=${encodeURIComponent(reference)}`
      + (input.appMode ? '&app=1' : ''),   // App-Ansicht nach der Rueckkehr behalten
    hosted_checkout: { enabled: true },
  };
  if (zahlweg === 'widget' || zahlweg === 'applepay' || zahlweg === 'googlepay') {
    /* Widget, Apple Pay und Google Pay: keine gehostete Seite. Ohne redirect_url zeigt das Widget eine
       3-D-Secure-Abfrage der Bank im Rahmen auf unserer Seite, statt die ganze
       Seite zur Bank zu schicken (SumUp-Doku: Checkouts erstellen). Der Abschluss
       läuft wie bisher über return_url (Webhook) und sumup-status. */
    delete payload.hosted_checkout;
    delete payload.redirect_url;
  }

  // SumUp's `customer_id` Feld erwartet eine vorher angelegte SumUp-Customer-ID,
  // nicht eine beliebige E-Mail. Daher senden wir es nicht mit.
  // Die Liefer-/Abholdaten (Name, Adresse, Telefon, Artikel, Notiz) stehen
  // im `description`-Feld und erscheinen so in der SumUp-Transaktion/im Dashboard.

  // Ersetzt dieser Checkout einen vorherigen Versuch? (Kunde ist aus dem SumUp-
  // Fenster zurück, Widget-Rückfall, Apple/Google Pay.) Das klärt sich VOR dem
  // Anlegen: Hat SumUp die alte Kasse schon bezahlt oder ist ihr Stand unklar,
  // entsteht keine zweite Kasse, sonst würde der Kunde doppelt zahlen.
  // Sicherheit: Referenz UND geheime Checkout-ID müssen übereinstimmen.
  if (input.supersedes) {
    let abl = { ergebnis: 'unklar' };
    try { abl = await kasseAbloesen(ordersStore(), input.supersedes, { apiKey, muster: /^GNC-/, grund: 'superseded' }); } catch (e) {}
    if (abl.ergebnis === 'bezahlt') return json(409, { error: 'vorheriger_bezahlt', reference: abl.reference });
    if (abl.ergebnis === 'unklar') return json(503, { error: 'vorheriger_unklar' });
  }

  // SumUp API aufrufen. Mit Frist (bis 9 s nach Beginn, mindestens 3 s): Läuft
  // sie ab, antwortet die Kasse mit 502 wie bei anderen SumUp-Fehlern, die
  // Idempotenz-Marke wird gelöscht und der Browser darf es erneut versuchen.
  try {
    const { res: response, daten: data } = await abrufMitFrist(`${SUMUP_API_BASE}/checkouts`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type':  'application/json',
        'Accept':        'application/json',
      },
      body: JSON.stringify(payload),
    }, anlegeFrist(start));

    if (!response.ok) {
      // SumUp liefert Validierungsfehler oft als Array: [{ message, error_code, param }]
      // oder als Objekt { message } / { error_message }. Beides auswerten, damit das
      // konkrete Feld sichtbar wird statt "Unknown".
      let detail = '';
      if (Array.isArray(data)) {
        detail = data
          .map(e => [e.param, e.message || e.error_code].filter(Boolean).join(': '))
          .filter(Boolean)
          .join(' · ');
      } else if (data && typeof data === 'object') {
        detail = data.message || data.error_message || data.error || data.detail || '';
        if (data.param) detail = `${data.param}: ${detail}`;
      }

      return json(response.status, {
        error: 'SumUp returned error',
        status: response.status,
        body: data,
        hint: response.status === 401
          ? 'Ungültiger API-Key. Bitte SUMUP_API_KEY prüfen (Tippfehler/Leerzeichen, und Sandbox- vs. Live-Key).'
          : response.status === 403
            ? 'Merchant-Code stimmt nicht oder Payments-Scope nicht aktiviert (bei SumUp anfragen).'
            : `Fehler ${response.status}${detail ? ' – ' + detail : ' (keine Detailangabe von SumUp)'}`,
      });
    }

    // Bestellung als "pending" archivieren (best effort – Zahlung geht immer vor).
    // Ohne diesen Datensatz bekommt eine bezahlte Bestellung nie eine
    // Bestätigung (send-email.js verlangt ihn). Fehlt er, geht ein Alarm an
    // Kubi; die Kasse antwortet trotzdem wie sonst.
    let ohneDatensatz = 'keine Bestelldaten';
    try {
      if (input.order && typeof input.order === 'object') {
        const raw = JSON.stringify(input.order);
        if (raw.length < 60000) {
          const order = JSON.parse(raw);
          order.reference = reference; // finale, bereinigte Referenz
          await ordersStore().setJSON('o:' + reference, {
            status: 'pending',
            createdAt: new Date().toISOString(),
            checkoutId: (data && data.id) || null,
            zahlweg,
            treueFreigabe,
            quelle: 'online',   // Abholnummer vergibt erst send-email nach der Zahlung
            order,
          });
          ohneDatensatz = null;
        } else {
          ohneDatensatz = 'Bestelldaten zu groß';
        }
      }
    } catch (e) {
      ohneDatensatz = 'Speicherfehler';
      console.error('Kassen-Datensatz:', e && e.message);
    }
    if (ohneDatensatz) await kassenAlarm(reference, ohneDatensatz);

    // Google Pay im Widget: Händler-ID von Google (öffentlich, kein Geheimnis).
    // Ohne sie nutzt das Widget die Voreinstellung von SumUp.
    const gpId = String(process.env.GOOGLE_PAY_MERCHANT_ID || '').trim();
    return json(200, {
      id: data?.id || null,
      hosted_checkout_url: data?.hosted_checkout_url || null,
      reference,
      zahlweg,
      betrag: payload.amount,   // nachgerechnet; Apple-Pay-Blatt und Google-Pay-Abgleich nutzen genau diesen Betrag
      ...(zahlweg === 'widget' && gpId ? { googlePay: { merchantId: gpId, merchantName: "Grill'n Chill" } } : {}),
    });
  } catch (err) {
    { console.error('SumUp:', err.message); return json(502, { error: 'SumUp request failed' }); }
  }
};

/* Apple Pay in der iOS-App (ab Build 8) und Google Pay
   Apple Pay: Die App zeigt das Apple-Pay-Blatt mit der Merchant ID
   merchant.de.grillnchillfoodtruck.app. Entschlüsseln kann nur SumUp, das Zahlungszertifikat
   der Merchant ID entstand aus SumUps CSR.
   Google Pay: Die Seite holt die Zahlungsdaten über pay.js (Gateway sumup, gatewayMerchantId =
   SumUp-Händlercode); auch sie kann nur SumUp entschlüsseln.
   In beiden Fällen geben wir das Token unverändert an SumUp weiter (Checkout verarbeiten,
   payment_type apple_pay bzw. google_pay). Nur für einen offenen Vorgang aus dieser Kasse:
   Referenz und geheime Checkout-ID passen, passender Zahlweg, Schalter an. Betrag und Währung
   kommen von SumUp, nicht aus dem Browser. Das Token wird nie protokolliert. Den Abschluss
   (Archiv, Mail) machen wie bei Widget und Weiterleitung der Webhook und die Rückkehr-Prüfung
   der Seite. */
async function walletVerarbeiten(event, input, apiKey, art) {
  const apple = art === 'apple_pay';
  const ref = typeof input.reference === 'string' ? input.reference.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) : '';
  const checkoutId = typeof input.checkoutId === 'string' ? input.checkoutId : '';
  if (!/^GNC-/.test(ref) || !/^[A-Za-z0-9-]{8,80}$/.test(checkoutId)) return json(400, { error: 'bad_request', status: 'FAILED' });

  // Token roh aus dem Body: saeubern() kürzt lange Texte, das zerstört die Signatur
  let token = null;
  try { token = (JSON.parse(event.body || '{}') || {}).token; } catch (e) {}
  let gueltig = false;
  if (token && typeof token === 'object' && JSON.stringify(token).length <= 20000) {
    if (apple) {
      const pd = token.paymentData;
      gueltig = !!pd && typeof pd === 'object' && typeof pd.data === 'string' && typeof pd.signature === 'string'
        && !!pd.header && typeof pd.header === 'object' && typeof pd.version === 'string';
    } else {
      const td = token.paymentMethodData && token.paymentMethodData.tokenizationData;
      gueltig = token.apiVersion === 2 && !!td && typeof td === 'object' && typeof td.token === 'string' && td.token.length > 0;
    }
  }
  if (!gueltig) return json(400, { error: 'bad_token', status: 'FAILED' });

  let e = {};
  try { e = await require('./lib/zahl-einstellungen').lesen(); } catch (x) {}
  if (apple ? !e.applePayApp : e.googlePay !== 'an') return json(403, { error: art + '_off', status: 'FAILED' });

  const rec = await ordersStore().get('o:' + ref, { type: 'json' }).catch(() => null);
  if (!rec || rec.checkoutId !== checkoutId || rec.zahlweg !== (apple ? 'applepay' : 'googlepay')) return json(404, { error: 'not_found', status: 'FAILED' });
  if (rec.status === 'completed') return json(200, { ok: true, status: 'PAID' });
  if (rec.status !== 'pending') return json(409, { error: 'not_pending', status: 'FAILED' });

  const kopf = { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Accept': 'application/json' };
  const url = `${SUMUP_API_BASE}/checkouts/${encodeURIComponent(checkoutId)}`;
  let co = null;
  try {
    const r = await fetch(url, { headers: kopf });
    co = await r.json().catch(() => null);
    if (!r.ok || !co || !(Number(co.amount) > 0)) return json(502, { error: 'sumup_get', status: 'FAILED' });
  } catch (x) {
    return json(502, { error: 'sumup_get', status: 'FAILED' });
  }
  if (String(co.status).toUpperCase() === 'PAID') return json(200, { ok: true, status: 'PAID' });

  try {
    const r = await fetch(url, {
      method: 'PUT', headers: kopf,
      body: JSON.stringify({
        payment_type: art, id: checkoutId, amount: co.amount, currency: co.currency || 'EUR',
        ...(apple ? { apple_pay: { token } } : { google_pay: token }),   // so verlangt es SumUp
      }),
    });
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      // Nur Status, Feld und Fehlercode protokollieren, nie das Token
      const info = Array.isArray(d)
        ? d.map((x) => [x && x.param, x && (x.error_code || x.message)].filter(Boolean).join(': ')).join(' · ')
        : (d && (d.error_code || d.message || d.error_message)) || '';
      console.error((apple ? 'Apple Pay' : 'Google Pay') + ' bei SumUp:', r.status, String(info).slice(0, 200));
      return json(200, { ok: false, status: 'FAILED', code: r.status });
    }
    // Eine Bank-Abfrage (next_step) kann hier niemand zeigen
    if (d && d.next_step) return json(200, { ok: false, status: 'FAILED', grund: 'next_step' });
    const st = String((d && d.status) || 'PENDING').toUpperCase();
    return json(200, { ok: st === 'PAID', status: st });
  } catch (x) {
    console.error((apple ? 'Apple Pay' : 'Google Pay') + ' bei SumUp:', x.message);
    return json(502, { error: 'sumup_put', status: 'UNKNOWN' });
  }
}

/* Telegram-Alarm, wenn der Kassen-Datensatz fehlt. Wartet höchstens 1,5 s,
   damit der Checkout nicht hängt (Netlify friert die Funktion nach der
   Antwort ein, ganz ohne Warten käme die Nachricht oft nicht an).
   lib/telegram.js wirft nie; zur Sicherheit trotzdem in try/catch. */
async function kassenAlarm(reference, grund) {
  let uhr = null;
  try {
    const text = '⚠️ Kasse ' + reference + ' ohne Bestelldatensatz angelegt (' + grund + '). '
      + 'Wird sie bezahlt, kommt keine Bestellung an. Im SumUp-Konto prüfen.';
    await Promise.race([
      telegram(text),
      new Promise((fertig) => { uhr = setTimeout(fertig, 1500); }),
    ]);
  } catch (e) { /* Alarm darf den Checkout nie blockieren */ }
  clearTimeout(uhr);
}

// HTML-escape helper für die Status-Seite
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Doppelte Anfrage mit demselben Idempotency-Key (Doppeltipp, zweiter Versuch
// nach Netzfehler) legt keinen zweiten Bezahlvorgang an, sondern bekommt die
// Antwort des ersten zurück.
const { mitIdempotenz } = require('./lib/idempotenz');
exports.handler = mitIdempotenz(kasseHandler, { bereich: 'kasse' });
