/**
 * ============================================================
 *  GRILL'N CHILL – E-Mail-Versand via Brevo (Netlify Function)
 * ============================================================
 *
 *  Sendet 3 Arten von E-Mails:
 *  1. order_confirmation     → Kunde: "Vielen Dank für deine Bestellung"
 *  2. status_update          → Kunde: "Deine Bestellung wird zubereitet / ist unterwegs / wurde geliefert"
 *  3. owner_notification     → Pasquale: "Neue Bestellung eingegangen"
 *  4. intern_bestaetigung    → Kunde einer Telefon-/Truck-Bestellung mit Mail-
 *                              adresse (nur intern, bestellung-intern.js)
 *
 *  Abholnummer: order_confirmation vergibt je Bestellung die Nummer des Tages
 *  („Nr. 47", lib/abholnummer.js) und schreibt sie in Mails, Telegram, Archiv
 *  (abholnr, abholTag, quelle 'online') und in die Antwort an den Browser.
 *
 *  Genau einmal: order_confirmation hält je Bestellung die Sperre
 *  ol:<referenz> im Store "orders" (bestaetigungSperren). Ein gleichzeitiger
 *  zweiter Aufruf verschickt nichts und antwortet mit 202, duplicate und
 *  laeuft (ein Zwischenstand, den lib/idempotenz.js nicht merkt). Die Sperren
 *  räumt orders-reconcile.js zusammen mit o:<referenz> auf.
 *
 *
 *  SETUP IN 5 SCHRITTEN
 *  ====================
 *
 *  1. BREVO-ACCOUNT ERSTELLEN
 *     - Gehe zu https://www.brevo.com (kostenlos, ohne Kreditkarte)
 *     - Mit Outlook-Adresse registrieren
 *     - E-Mail bestätigen
 *
 *  2. ABSENDER VERIFIZIEREN
 *     Du hast bereits eine eigene Geschäfts-E-Mail mit Domain
 *     (z.B. bestellungen@grillnchill-foodtruck.de oder info@...).
 *     Diese als Absender einrichten – am besten gleich die ganze Domain:
 *       - Brevo → Settings → Senders & IPs → Domains → "Add a domain"
 *       - grillnchill-foodtruck.de eintragen
 *       - Die angezeigten DNS-Einträge (SPF, DKIM, DMARC) bei deinem
 *         Domain-Anbieter (wo grillnchill-foodtruck.de registriert ist) eintragen
 *       - Nach Verifizierung: bestellungen@grillnchill-foodtruck.de als Absender nutzen
 *
 *     Schneller Zwischenschritt (ohne DNS): einzelne Adresse verifizieren
 *       - Brevo → Settings → Senders & IPs → "Add a Sender"
 *       - bestellungen@grillnchill-foodtruck.de eintragen
 *       - Bestätigungs-Mail bestätigen (musst Zugriff auf das Postfach haben)
 *     Hinweis: Domain-Verifizierung (SPF/DKIM) sorgt dafür, dass E-Mails
 *     NICHT im Spam landen – daher dringend empfohlen!
 *
 *  3. API-KEY GENERIEREN
 *     - Brevo → Settings → SMTP & API
 *     - Tab "API Keys" → "Generate a new API key"
 *     - Name: "Grillnchill Website"
 *     - API-Key kopieren (beginnt mit xkeysib-...)
 *
 *  4. ENVIRONMENT VARIABLES IN NETLIFY EINTRAGEN
 *     BREVO_API_KEY        = xkeysib-... (dein API-Key)
 *     BREVO_SENDER_EMAIL   = kubig38@outlook.de (oder eigene Domain-Adresse)
 *     BREVO_SENDER_NAME    = Grilln Chill
 *     OWNER_EMAIL          = kubig38@outlook.de (wo du Benachrichtigungen bekommst)
 *     STATUS_UPDATE_SECRET = irgendein-zufaelliger-string-1234 (sichert die Status-URLs)
 *
 *  5. NEU DEPLOYEN
 *     - Drag-and-Drop der ZIP nach Netlify
 *     - Status-Seite checken: /send-email/status
 *
 * ============================================================
 */

const BREVO_API_URL = 'https://api.brevo.com/v3/smtp/email';

// --- Retargeting/Gutschein (Netlify Blobs, best effort – stört den Mailfluss nie) ---
const crypto = require('crypto');
const { getStore } = require('@netlify/blobs');
const { buildInvoicePdf, buildInvoiceXml, trinkgeldImVat } = require('./lib/invoice');
const { pruefeUndKorrigiere, istTestCode } = require('./lib/preisberechnung');
const { codeSchluessel, codeNormalisieren } = require('./lib/gutschein-code');
const gutscheinNutzung = require('./lib/gutschein-nutzung');
const { schutz, saeubern, istIntern, grenzen } = require('./lib/bremse');
const { statusLink: statusLinkBauen } = require('./lib/statuslink');
const { vergebeAbholnr, abholTagFuer, nrText } = require('./lib/abholnummer');
const firmen = require('./lib/firmen');   // Firmen-Mittag auf Monatsrechnung (Paket firmen)
const { abrufMitFrist } = require('./lib/kasse-abloesen');   // Aufruf mit Frist (AbortController)
const { telegram, esc: telegramEsc, TELEGRAM_MAX } = require('./lib/telegram');

/* Frist je Aufruf an Brevo und Telegram bei der Bestellbestätigung
   (Gesamtprüfung Minor 3). Hängt ein Dienst, bricht Netlify die Function
   sonst nach 10 s ab, ohne dass finally die Sperre löst. Zeitablauf zählt
   wie ein Fehler des Dienstes: Brevo → 502, Telegram → still weiter.
   Seit der zweiten Nachbesserung (W1) aus der Restzeit statt fest 4 s: Ein
   abgebrochener POST ist bei Brevo meist schon angekommen, und nach einem
   502 schickt die Wiederholung alles noch einmal. Deshalb darf der Versand
   bis 8 s nach dem Start des Handlers dauern (mindestens 1,5 s); etwa 2 s
   bleiben für afterOrderHooks und die Antwort. Ein 502 entsteht so nur dort,
   wo die Function sonst ohnehin gestorben wäre.
   Nur Tests verkleinern diese Werte (werkzeug/geld-sperre-test.js). */
const VERSAND_ZEIT = {
  limitMs: 10000,    // Netlify bricht synchrone Functions nach 10 s ab
  reserveMs: 2000,   // bleibt für afterOrderHooks, den Firmenvermerk und die Antwort
  minMs: 1500,       // jeder Versandaufruf bekommt mindestens so viel
};
/* Frist für einen Versandaufruf. t0: Start des exportierten Handlers (vor der
   Idempotenz-Hülle). Meldet Netlify die Restzeit (context.getRemainingTimeInMillis),
   gilt die knappere der beiden Rechnungen; fehlt sie, zählt nur t0. */
function versandFrist(t0, context, jetzt = Date.now()) {
  let rest = VERSAND_ZEIT.limitMs - (jetzt - t0);
  try {
    if (context && typeof context.getRemainingTimeInMillis === 'function') {
      const r = Number(context.getRemainingTimeInMillis());
      if (Number.isFinite(r)) rest = Math.min(rest, Math.max(0, r));
    }
  } catch (e) { /* ohne Angabe von Netlify: nur t0 */ }
  return Math.max(VERSAND_ZEIT.minMs, rest - VERSAND_ZEIT.reserveMs);
}
// Startzeit je Anfrage, gesetzt im exportierten Handler (Dateiende)
const HANDLER_START = new WeakMap();

/* Speisekarte: nur für die Anzeige, welches Menü aufs Haus geht. Fehlt sie,
   steht im Ticket eben nur „Menü aufs Haus“ ohne Namen. */
let SK = null;
try { SK = require('../../speisekarte.js'); } catch (e) { SK = null; }

// Volle Stempelkarte = Menü aufs Haus (loyaltyType 'menu'), sonst 5-€-Bonus.
function gratisMenuName(order) {
  try {
    const korb = order && order.cartSnapshot;
    const z = SK && SK.gratisMenuZeile(korb);
    if (!z) return '';
    const item = SK.MENU.find(m => m.id === korb[z.key].menuId);
    return item ? item.name + '-Menü' : '';
  } catch (e) { return ''; }
}
function treueLabel(order) {
  if (!order || order.loyaltyType !== 'menu') return 'Treuebonus';
  const n = gratisMenuName(order);
  // Burger-Pass-Menü (Feld pass, gesetzt von lib/preisberechnung.js)
  const was = (order.pass && order.pass.id) ? String(order.pass.name || 'Burger-Pass') + '-Menü' : 'Menü aufs Haus';
  return was + (n ? ' (' + n + ')' : '');
}

/* Fortlaufende Rechnungsnummer. § 14 Abs. 4 Nr. 4 UStG verlangt eine
   einmalig vergebene, fortlaufende Nummer. Wir zaehlen je Jahr hoch:
   GNC-2026-0001. Der Zaehler liegt im Blob-Store, damit er auch ueber
   Neustarts hinweg eindeutig bleibt. */
function deDate(d) {
  return new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin',
    day: '2-digit', month: '2-digit', year: 'numeric' }).format(d || new Date());
}

/* Naechste Rechnungsnummer.
   § 14 Abs. 4 Nr. 4 UStG verlangt eine EINMALIGE, fortlaufende Nummer.
   Lesen-Erhoehen-Schreiben allein reicht dafuer nicht: treffen zwei
   Firmenbestellungen zeitgleich ein, lesen beide denselben Stand, vergeben
   dieselbe Nummer – und der zweite Rechnungssatz ueberschreibt den ersten
   restlos. Deshalb wird die Nummer hier zuerst RESERVIERT: das Anlegen des
   Rechnungsschluessels gelingt dank onlyIfNew nur einmal. Wer unterliegt,
   nimmt die naechste. */
async function nextInvoiceNo() {
  // Ein Nummernkreis für Einzel- und Firmen-Sammelrechnungen (Paket firmen)
  return require('./lib/rechnungsnummer').naechsteRechnungsnummer(blobStore('invoices'));
}

/* Rechnungsblock fuer Firmenkunden. Erscheint nur, wenn eine Firma
   angegeben wurde – Privatkunden bekommen die Bestaetigung wie bisher.

   Eine Rechnung muss die Positionen und jeden Abzug ZEIGEN, auch wenn am
   Ende 0,00 EUR stehen (z. B. bei einem Gutschein ueber den vollen Betrag).
   Vorher wurden nur die Steuerzeilen ausgegeben – bei voller Ermaessigung
   blieb die Rechnung dadurch leer. */
function zahlungsText(order) {
  if (order.payment !== 'sumup') {
    // Bar oder Karte am Truck entscheidet sich vor Ort; die Website erfaehrt
    // es nur, wenn es jemand nachtraegt.
    return order.paidWith ? esc(order.paidWith) : 'Vor Ort (bar oder Karte)';
  }
  const c = order.card || {};
  const marke = c.type ? String(c.type).charAt(0) + String(c.type).slice(1).toLowerCase() : null;
  if (marke && c.last4) return `Online mit ${esc(marke)} \u2022\u2022\u2022\u2022&nbsp;${esc(c.last4)}`;
  if (marke) return `Online mit ${esc(marke)}`;
  return 'Online bezahlt (SumUp)';
}

function buildInvoiceBlock(order) {
  if (!order.company || !order.invoiceNo) return '';
  const a = order.invoiceAddress || {};
  const z = (n) => Number(n) || 0;

  // --- Positionen -------------------------------------------------------
  const posZeilen = (order.items || []).map(i => `
    <tr>
      <td style="padding:7px 14px;border-bottom:1px solid #eee;color:#333;font-size:13px;">
        ${esc(i.name)}<br><span style="color:#999;font-size:12px;">${esc(i.qty)} &times; ${formatPrice(z(i.price) || z(i.total) / Math.max(1, i.qty))}</span>
      </td>
      <td style="padding:7px 14px;border-bottom:1px solid #eee;text-align:right;color:#333;font-size:13px;white-space:nowrap;">
        ${formatPrice(z(i.total))}
      </td>
    </tr>`).join('');

  // --- Abzuege ----------------------------------------------------------
  const abzug = (label, betrag) => `
    <tr>
      <td style="padding:6px 14px;color:#3D6B34;font-size:13px;">${label}</td>
      <td style="padding:6px 14px;text-align:right;color:#3D6B34;font-size:13px;white-space:nowrap;">&minus;&nbsp;${formatPrice(betrag)}</td>
    </tr>`;
  let abzuege = '';
  // order.discount enthält den Geburtstags-Deal; der steht als eigene Zeile da
  const dealBetrag = Math.min(z(order.dealDiscount), z(order.discount));
  if (dealBetrag > 0) abzuege += abzug('Geburtstags-Deal', dealBetrag);
  if (z(order.discount) - dealBetrag > 0.004) {
    const code = (order.promo && order.promo.code) || order.voucherCode;
    abzuege += abzug(code ? `Rabatt (Code ${esc(code)})` : 'Rabatt', z(order.discount) - dealBetrag);
  }
  if (z(order.loyaltyDiscount) > 0) abzuege += abzug(esc(treueLabel(order)), z(order.loyaltyDiscount));
  if (z(order.deliveryFee) > 0) {
    abzuege += `
    <tr>
      <td style="padding:6px 14px;color:#555;font-size:13px;">Liefergeb\u00fchr</td>
      <td style="padding:6px 14px;text-align:right;color:#555;font-size:13px;white-space:nowrap;">${formatPrice(z(order.deliveryFee))}</td>
    </tr>`;
  }

  // --- Steueraufstellung ------------------------------------------------
  const vat = Array.isArray(order.vat) ? order.vat : [];
  const steuerZeilen = vat.map(v => `
    <tr>
      <td style="padding:5px 14px;color:#666;font-size:12px;">Netto ${esc(String(v.satz).replace('.', ','))}&nbsp;%</td>
      <td style="padding:5px 14px;text-align:right;color:#666;font-size:12px;white-space:nowrap;">${formatPrice(z(v.netto))}</td>
    </tr>
    <tr>
      <td style="padding:5px 14px;color:#666;font-size:12px;">zzgl. ${esc(String(v.satz).replace('.', ','))}&nbsp;% USt.</td>
      <td style="padding:5px 14px;text-align:right;color:#666;font-size:12px;white-space:nowrap;">${formatPrice(z(v.steuer))}</td>
    </tr>`).join('');

  // Trinkgeld: seit 17.08.2026 auf Wunsch des Betreibers mit 19 % versteuert –
  // die Steuer steckt dann in der 19%-Zeile oben. Aeltere Bestellungen
  // behalten ihre damalige steuerfreie Ausweisung.
  const trinkgeld = z(order.tip) > 0 ? `
    <tr>
      <td style="padding:6px 14px;color:#555;font-size:13px;">Trinkgeld ${trinkgeldImVat(order) ? '(inkl. 19&nbsp;% USt.)' : '(freiwillig, 0&nbsp;% USt.)'}</td>
      <td style="padding:6px 14px;text-align:right;color:#555;font-size:13px;white-space:nowrap;">${formatPrice(z(order.tip))}</td>
    </tr>` : '';

  const gesamt = z(order.total);

  return `
  <tr><td style="padding:0 30px 26px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #ddd;border-radius:8px;">
      <tr><td style="padding:18px 20px 6px;">
        <div style="font-size:18px;font-weight:700;color:#1a1a1a;">Rechnung</div>
        <div style="font-size:12px;color:#888;margin-top:3px;line-height:1.6;">
          Rechnungsnummer ${esc(order.invoiceNo)}<br>
          Rechnungsdatum ${esc(order.invoiceDate || '')} &middot; Leistungsdatum ${esc(order.serviceDate || order.invoiceDate || '')}
        </div>
      </td></tr>

      <tr><td style="padding:12px 20px 4px;">
        <table width="100%" cellpadding="0" cellspacing="0"><tr>
          <td width="50%" valign="top" style="font-size:12.5px;line-height:1.6;color:#444;padding-right:10px;">
            <div style="color:#999;font-size:10px;letter-spacing:.08em;margin-bottom:3px;">RECHNUNGSEMPF&Auml;NGER</div>
            <strong>${esc(order.company)}</strong><br>
            ${a.street ? esc(a.street) + '<br>' : ''}${esc(a.zip || '')} ${esc(a.city || '')}
          </td>
          <td width="50%" valign="top" style="font-size:12.5px;line-height:1.6;color:#444;">
            <div style="color:#999;font-size:10px;letter-spacing:.08em;margin-bottom:3px;">LEISTENDER</div>
            Grill&rsquo;n Chill Yildiz und &Ouml;ztas GbR<br>
            Im Teich 9, 49152 Bad Essen<br>
            USt-IdNr. DE459954473
          </td>
        </tr></table>
      </td></tr>

      <tr><td style="padding:14px 6px 0;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #eee;">
          ${posZeilen}
          <tr>
            <td style="padding:8px 14px;color:#555;font-size:13px;">Zwischensumme</td>
            <td style="padding:8px 14px;text-align:right;color:#555;font-size:13px;white-space:nowrap;">${formatPrice(z(order.subtotal))}</td>
          </tr>
          ${abzuege}
          ${steuerZeilen ? `<tr><td colspan="2" style="padding:8px 14px 2px;color:#999;font-size:11px;letter-spacing:.06em;border-top:1px solid #eee;">UMSATZSTEUER</td></tr>` : ''}
          ${steuerZeilen}
          ${trinkgeld}
          <tr>
            <td style="padding:11px 14px;border-top:2px solid #ddd;color:#1a1a1a;font-weight:700;">Gesamtbetrag</td>
            <td style="padding:11px 14px;border-top:2px solid #ddd;text-align:right;color:#1a1a1a;font-weight:700;white-space:nowrap;">${formatPrice(gesamt)}</td>
          </tr>
        </table>
      </td></tr>

      <tr><td style="padding:12px 20px 18px;font-size:12px;color:#666;line-height:1.7;border-top:1px solid #eee;">
        <strong style="color:#444;">Zahlung:</strong> ${zahlungsText(order)}<br>
        <strong style="color:#444;">Bestellung:</strong> ${esc(order.reference || '')} &middot;
        ${order.mode === 'delivery' ? 'Lieferung' : 'Abholung'}
        ${gesamt <= 0 ? '<br><span style="color:#888;">Der Rechnungsbetrag ist durch die ausgewiesenen Abz&uuml;ge vollst&auml;ndig ausgeglichen.</span>' : ''}
      </td></tr>
    </table>
  </td></tr>`;
}

function statusPageUrl(ref) {
  const secret = process.env.STATUS_UPDATE_SECRET || '';
  const k = require('crypto').createHash('sha256').update(ref + '|' + secret).digest('hex').slice(0, 20);
  const siteUrl = (process.env.SITE_URL || 'https://grillnchill-foodtruck.de').replace(/\/$/, '');
  // Kodiert, damit eine Referenz nie aus dem Link (und dem href in der Mail) ausbricht
  return siteUrl + '/s/' + encodeURIComponent(ref) + '?k=' + k;
}
function blobStore(name) {
  const opts = { name, consistency: 'strong' };
  if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opts.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
    opts.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opts);
}
const RETARGET_DELAY_DAYS = 7;
const ORDER_RETENTION_DAYS = 90;

// Bestell-Alarm: Push an alle Team-Geräte (Kanal admin:, siehe push-subscribe.js).
// Die Abos liegen im Store "push-subs"; frueher las der Alarm nur "push" und kam
// deshalb nicht an. lib/team-push.js liest beide Stores und sendet je Geraet einmal.
async function sendOrderAlertPush(order) {
  try {
    const { sendeTeamPush } = require('./lib/team-push');
    const mode = order.mode === 'delivery' ? 'Lieferung' : 'Abholung';
    const pre = (order.isPreorder || order.scheduledFor) ? ' · VORBESTELLUNG' : '';
    const total = typeof order.total === 'number' ? order.total.toFixed(2).replace('.', ',') + ' €' : '';
    await sendeTeamPush({
      title: 'Neue Bestellung ' + (total ? '· ' + total : ''),
      body: (order.abholnr ? nrText(order.abholnr) + ' · ' : '') + '#' + (order.reference || '') + ' · ' + (order.name || '') + ' · ' + mode + pre,
      url: '/admin.html?tab=orders',
      ttl: 1800,
    });
  } catch (e) {}
}
async function afterOrderHooks(order, verified, treueFreigabe) {
  // verified === true  -> Aufruf ist an einen echten Zahlungseingang gebunden
  //   (SumUp-Webhook / Reconcile nach PAID) bzw. der interne Schutz ist nicht aktiv.
  //   Nur dann werden Treue-/Umsatz-/Referral-Gutschriften gebucht (Schutz gegen
  //   Farming über den offenen order_confirmation-Endpunkt, Befund S1/S4).
  // Bestell-Alarm an Team-Geräte (parallel, blockiert nichts)
  sendOrderAlertPush(order).catch(() => {});
  // 0) Bestell-Archiv: Bestellung als abgeschlossen sichern (90 Tage, Admin-Einsicht).
  //    Bei Online-Zahlung existiert bereits ein "pending"-Eintrag aus sumup-checkout,
  //    der hier auf "completed" gehoben wird (inkl. checkoutId).
  let alreadyAccrued = false; // S5: pro Bestellung nur EINMAL gutschreiben (gegen Doppelbuchung durch Webhook+Reconcile)
  // Treue einlösen ist vom Gutschreiben getrennt: Abziehen schadet nur dem
  // Kunden selbst und braucht deshalb keinen verifizierten Zahlungseingang.
  // Vorher hing es mit an „verified“; bei Bar-/EC-Bestellungen blieb ein
  // eingelöster Bonus dadurch stehen und ließ sich erneut nutzen. Diese
  // Funktion läuft erst nach abgeschlossener Bestellung (bei Online-Zahlung
  // nach der Zahlung). Pro Bestellung genau einmal (treueEingeloest).
  const treueArt = (typeof order.loyaltyDiscount === 'number' && order.loyaltyDiscount > 0)
    ? (order.loyaltyType === 'menu' ? 'menu' : 'bonus') : null;
  let einloesenJetzt = false;
  // Gutschein ebenso genau einmal zählen. Ohne Archiv (keine Bestellnummer
  // oder Speicherfehler) wird gezählt: lieber einmal zu oft als gar nicht.
  const gutscheinCode = order.voucherCode ? codeNormalisieren(order.voucherCode) : '';
  let gutscheinJetzt = !!gutscheinCode;
  try {
    if (order.reference) {
      const os = blobStore('orders');
      const key = 'o:' + String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
      const existing = await os.get(key, { type: 'json' });
      alreadyAccrued = !!(existing && existing.accrued);
      einloesenJetzt = !!(treueArt && order.email && !(existing && existing.treueEingeloest));
      gutscheinJetzt = !!gutscheinCode && !(existing && existing.gutscheinGezaehlt);
      const raw = JSON.stringify(order);
      await os.setJSON(key, {
        status: 'completed',
        // "accrued" wird sofort mitgesetzt (vor der eigentlichen Gutschrift weiter unten),
        // damit ein zweiter, gleichzeitiger Aufruf die Gutschrift überspringt.
        accrued: (existing && existing.accrued) || (!!verified && !!order.email) || !!order.firma,
        createdAt: (existing && existing.createdAt) || new Date().toISOString(),
        completedAt: new Date().toISOString(),
        checkoutId: (existing && existing.checkoutId) || null,
        treueFreigabe: (existing && existing.treueFreigabe) || treueFreigabe || null,
        treueEingeloest: (existing && existing.treueEingeloest) || (einloesenJetzt ? treueArt : null),
        // lib/preisberechnung.js liest das: diese Bestellung zählt nicht gegen ihr eigenes Limit
        gutscheinGezaehlt: (existing && existing.gutscheinGezaehlt) || (gutscheinJetzt ? gutscheinCode : null),
        order: raw.length < 60000 ? order : { reference: order.reference, name: order.name, total: order.total, note: 'Bestellung zu groß für Archiv-Detail' },
        // Paket bestellfluss: Nummer des Tages und Herkunft (Datenvertrag)
        abholnr: Number.isInteger(order.abholnr) ? order.abholnr : ((existing && existing.abholnr) || null),
        abholTag: order.abholTag || (existing && existing.abholTag) || null,
        quelle: 'online',
        fstate: 'confirmed',
        fstateAt: { confirmed: new Date().toISOString() },
      });
    }
  } catch (e) {}

  // Firmen-Mittag: Der Umsatz zählt, sobald die Bestellung steht (die Firma
  // zahlt per Monatsrechnung). Die Stempelkarte zählt in v1 nicht mit, und
  // Mitarbeitende bekommen keine Rückhol-Mails an die Firmenadresse.
  if (order.firma && !alreadyAccrued && !order.isTest) {
    try {
      const total0 = typeof order.total === 'number' ? order.total : 0;
      const isDel = order.mode === 'delivery';
      await addRevenue(blobStore('orders'), {
        oCount: 1, oTotal: total0,
        pickupCount: isDel ? 0 : 1, pickupTotal: isDel ? 0 : total0,
        deliveryCount: isDel ? 1 : 0, deliveryTotal: isDel ? total0 : 0,
      });
    } catch (e) {}
  }

  // 1) Retargeting-Warteschlange: fällig in 7 Tagen.
  //    Erneute Bestellung überschreibt den Eintrag → Fälligkeit verschiebt sich,
  //    es wird also nur an Kunden gesendet, die nicht von selbst zurückkamen.
  try {
    if (order.email && !order.isTest && !order.firma) {
      const hash = crypto.createHash('sha256').update(order.email.toLowerCase().trim()).digest('hex');
      await blobStore('retarget').setJSON('q:' + hash, {
        email: order.email.trim(),
        name: order.name || '',
        orderAt: new Date().toISOString(),
        dueAt: new Date(Date.now() + RETARGET_DELAY_DAYS * 86400000).toISOString(),
      });
    }
  } catch (e) {}
  // 2) Persönlichen Gutschein entwerten + Statistik
  try {
    // Kunden-Treue (Server-Stempelkarte): Umsatz gutschreiben, Einlösung abziehen.
    // Läuft NUR für verifizierte Bestellungen (echter Zahlungseingang) und pro
    // Bestellung nur einmal – sonst könnte der offene order_confirmation-Endpunkt
    // zum Farmen von Guthaben missbraucht werden (Befund S1). Idempotent über den
    // "accrued"-Marker (Befund S5).
    if (order.email && verified && !alreadyAccrued && !order.firma) {
      try {
        const crypto2 = require('crypto');
        const custS = blobStore('customers');
        const ckey2 = 'c:' + crypto2.createHash('sha256').update(String(order.email).trim().toLowerCase()).digest('hex');
        const cust = (await custS.get(ckey2, { type: 'json' })) || {
          email: String(order.email).trim().toLowerCase(),
          name: '', phone: '', addresses: [], spent: 0, rewards: 0,
          tokens: {}, createdAt: new Date().toISOString(),
        };
        const base = typeof order.subtotal === 'number' ? order.subtotal
                   : (typeof order.total === 'number' ? order.total : 0);
        const isFirstOrder = !cust.lastOrderAt;

        // Empfehlungsprogramm: Erstbestellung mit gültigem Empfehlungs-Code?
        // → Werber bekommt 5 € auf die Stempelkarte (max. 10 Prämien, kein Selbst-Werben).
        if (isFirstOrder && !cust.referredBy && order.voucherCode && /^GRILL[A-Z0-9]{5}$/.test(String(order.voucherCode))) {
          try {
            const refIdx = await custS.get('ref:' + order.voucherCode, { type: 'json' });
            if (refIdx && refIdx.key && refIdx.key !== ckey2) {
              const referrer = await custS.get(refIdx.key, { type: 'json' });
              if (referrer && (referrer.referrals || 0) < 10) {
                referrer.rewards = (referrer.rewards || 0) + 1;
                referrer.referrals = (referrer.referrals || 0) + 1;
                await custS.setJSON(refIdx.key, referrer);
                cust.referredBy = order.voucherCode;
              }
            }
          } catch (e) {}
        }

        // Black Friday 2026: jeder Euro zählt doppelt (speisekarte.js, stempelFaktor)
        const stempelFaktor = (SK && SK.stempelFaktor) ? SK.stempelFaktor(Date.now()) : 1;
        cust.spent = Math.round(((cust.spent || 0) + Math.max(0, base) * stempelFaktor) * 100) / 100;
        // (Einlösen eines Bonus/Menüs: eigener Block weiter unten)
        let levelUpTo = 0;
        while (cust.spent >= 100) {
          // Volle Karte = ein Menü aufs Haus (seit Oktober 2026; vorher 5 €,
          // ab Level 6 doppelt). Level und Abzeichen bleiben als Status.
          cust.menus = (cust.menus || 0) + 1;
          cust.cards = (cust.cards || 0) + 1;
          levelUpTo = Math.min(10, 1 + cust.cards);
          cust.spent = Math.round((cust.spent - 100) * 100) / 100;
        }
        // Kubi-Alarm ab Level 6 (Krönung bei 10 will inszeniert sein)
        if (levelUpTo >= 6) {
          try {
            const LN = ['Grill Rookie', 'Bun Boss', 'Patty Pro', 'Sauce Sensei', 'Cheese Melter', 'Flame Rider', 'Ember Elite', 'Grill Guru', 'Street Legende', 'King of Chill'];
            const tgToken = process.env.TELEGRAM_BOT_TOKEN, tgChat = process.env.TELEGRAM_CHAT_ID;
            if (tgToken && tgChat) {
              const crown = levelUpTo >= 10 ? '\u{1F451} ' : '\u{1F3C6} ';
              await fetch('https://api.telegram.org/bot' + tgToken + '/sendMessage', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: tgChat, text: crown + (cust.name || cust.email) + ' ist jetzt Level ' + levelUpTo + ' \u00b7 ' + LN[levelUpTo - 1] + '!' + (levelUpTo >= 10 ? ' Zeit f\u00fcr die Kr\u00f6nung!' : '') }),
              });
            }
          } catch (e) {}
        }
        cust.lastOrderAt = new Date().toISOString();
        // Umsatz-Aggregat (nur hier für normale Bestellungen – Giftcards zählen an ihren Abschluss-Stellen)
        try {
          const total0 = typeof order.total === 'number' ? order.total : 0;
          const isDel = order.mode === 'delivery';
          await addRevenue(blobStore('orders'), {
            oCount: 1, oTotal: total0,
            pickupCount: isDel ? 0 : 1, pickupTotal: isDel ? 0 : total0,
            deliveryCount: isDel ? 1 : 0, deliveryTotal: isDel ? total0 : 0,
          });
        } catch (e) {}
        // Bestellhistorie fürs Konto (letzte 5, mit Warenkorb-Schnappschuss für "Nochmal bestellen")
        try {
          const entry = {
            ref: order.reference || '',
            at: new Date().toISOString(),
            total: typeof order.total === 'number' ? order.total : null,
            mode: order.mode || 'pickup',
            snap: (order.cartSnapshot && typeof order.cartSnapshot === 'object'
                   && JSON.stringify(order.cartSnapshot).length < 6000) ? order.cartSnapshot : null,
          };
          cust.orders = [entry, ...(cust.orders || [])].slice(0, 5);
        } catch (e) {}
        // Jahres-Statistik und Abzeichen fuers "Burger-Jahr" (lib/abzeichen.js,
        // dieselbe Funktion nutzt stats-backfill.js). Eigener try-Block: ein
        // Fehler hier darf die Bestellung nie aufhalten. Testbestellungen zaehlen nicht.
        try {
          if (!order.isTest) require('./lib/abzeichen').addOrderToStats(cust, order, new Date());
        } catch (e) {}
        cust.walletStand = Date.now();   // Handy-Wallets: "es gibt was Neues"
        await custS.setJSON(ckey2, cust);
        // Kundenkarte in Apple/Google Wallet live nachziehen (wirft nie)
        try {
          const { aktualisiereWallets } = require('./lib/wallet-sync');
          await aktualisiereWallets(ckey2.slice(2), cust);
        } catch (e) {}
      } catch (e) {}
    }

    // Treue einlösen (siehe treueArt oben). Gäste ohne Konto haben keinen
    // Datensatz, ihr 5-€-Bonus lebt im Browser und wird dort abgezogen.
    if (einloesenJetzt) {
      try {
        const custS = blobStore('customers');
        const ck = 'c:' + crypto.createHash('sha256').update(String(order.email).trim().toLowerCase()).digest('hex');
        const cust = await custS.get(ck, { type: 'json' });
        if (cust) {
          // Menü: zuerst ein gültiges Burger-Pass-Menü (frühester Ablauf),
          // sonst die Stempelkarte (lib/burger-pass.js).
          let passBezug = null;
          if (treueArt === 'menu') {
            const bpLib = require('./lib/burger-pass');
            const ab = bpLib.menuAbziehen(cust, new Date());
            passBezug = ab.bezug;
            if (passBezug) {
              await bpLib.einloesungVermerken(passBezug, { wo: 'online', ref: order.reference || null });
              order.pass = bpLib.bestellBezug(passBezug);
            } else {
              delete order.pass;
            }
            try {   // Archiv: welcher Pass es wirklich war
              const os2 = blobStore('orders');
              const k2 = 'o:' + String(order.reference || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
              const a2 = order.reference ? await os2.get(k2, { type: 'json' }) : null;
              if (a2 && a2.order) { a2.order.pass = order.pass || null; await os2.setJSON(k2, a2); }
            } catch (e) {}
          }
          else cust.rewards = Math.max(0, (cust.rewards || 0) - 1);
          cust.walletStand = Date.now();
          await custS.setJSON(ck, cust);
          try {
            const { aktualisiereWallets } = require('./lib/wallet-sync');
            await aktualisiereWallets(ck.slice(2), cust);
          } catch (e) {}
        }
      } catch (e) {}
    }

    // Kampagnen-Gutschein (Admin, Prefix c:): Einlösung zählen, ggf. Kunde vermerken
    if (order.voucherCode && gutscheinJetzt) {
      try {
        const cs = blobStore('vouchers');
        // Schluessel ueber die gemeinsame Regel. Stand hier frueher als
        // eigene Fassung OHNE Umlaute – Codes wie "GRÜN10" wurden dadurch
        // nie gefunden: Zaehler blieb 0 und maxUses war nicht durchsetzbar.
        const ckey = codeSchluessel(order.voucherCode);
        if (!ckey) throw new Error('leerer Gutscheincode');
        const c = await cs.get(ckey, { type: 'json' });
        if (c) {
          // S3: Ob der Rabatt gilt, entscheidet lib/preisberechnung.js (vor Ticket und
          // Belastung). Hier wird nur gezählt und Auffälliges gemeldet.
          const h = order.email
            ? require('crypto').createHash('sha256').update(String(order.email).trim().toLowerCase()).digest('hex')
            : null;
          const overGlobal = c.maxUses > 0 && (c.uses || 0) >= c.maxUses;
          // Nur-App-Code ausserhalb der App: der Preis wurde bereits ohne Rabatt
          // nachgerechnet - hier nur nicht als Einloesung zaehlen.
          const falscherKanal = !!c.appOnly && !order.app;
          // Pro Kunde zählt der eigene Datensatz je Code und E-Mail bzw.
          // Telefonnummer (lib/gutschein-nutzung.js), nicht mehr usedBy.
          const perCust = gutscheinNutzung.limitProKunde(c);
          const kunde = { email: order.email || '', phone: order.phone || '' };
          let overPerCust = false;
          if (perCust > 0 && (kunde.email || kunde.phone)) {
            overPerCust = (await gutscheinNutzung.einloesungenLesen(cs, gutscheinCode, c, kunde)) >= perCust;
          }
          // Wegwerf-Adresse: die Preisberechnung hat den Rabatt gestrichen, nichts zählen
          const wegwerf = gutscheinNutzung.wegwerfGesperrt(c, order.email);
          if (overGlobal) {
            // Code ist ausgeschöpft: nicht weiter zählen, deaktivieren, Inhaber alarmieren.
            c.active = false;
            c.abuseFlaggedAt = new Date().toISOString();
            c.lastAbuseRef = order.reference || null;
            await cs.setJSON(ckey, c);
            try {
              const tgToken = process.env.TELEGRAM_BOT_TOKEN, tgChat = process.env.TELEGRAM_CHAT_ID;
              if (tgToken && tgChat) {
                await fetch('https://api.telegram.org/bot' + tgToken + '/sendMessage', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ chat_id: tgChat, text: '⚠️ Gutschein-Übernutzung: Code ' + (c.code || ckey.slice(2)) + ' war bereits ausgeschöpft (Bestellung ' + (order.reference || '?') + '). Code deaktiviert – bitte prüfen.' }),
                });
              }
            } catch (e3) {}
          } else if (falscherKanal || wegwerf) {
            // nichts zaehlen
          } else if (overPerCust && !((Number(order.discount) || 0) > 0)) {
            // Limit erreicht, die Preisberechnung hat den Rabatt schon gestrichen: nichts zählen.
          } else if (overPerCust) {
            // Limit erreicht und der Rabatt steht trotzdem in der Bestellung. Das geht nur,
            // wenn die Preisprüfung nicht rechnen konnte. Nicht zählen, Inhaber informieren.
            c.lastPerCustAbuseAt = new Date().toISOString();
            c.lastPerCustAbuseRef = order.reference || null;
            await cs.setJSON(ckey, c);
            try {
              const tgToken = process.env.TELEGRAM_BOT_TOKEN, tgChat = process.env.TELEGRAM_CHAT_ID;
              if (tgToken && tgChat) {
                await fetch('https://api.telegram.org/bot' + tgToken + '/sendMessage', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ chat_id: tgChat, text: '⚠️ Code ' + (c.code || gutscheinCode) + ' über dem Limit eingelöst (Bestellung ' + (order.reference || '?') + '): Der Kunde hatte ihn schon ' + perCust + '× genutzt. Rabatt bitte prüfen.' }),
                });
              }
            } catch (e3) {}
          } else {
            // Erst je Kunde zählen, DANN usedBy erhöhen. Andersherum las
            // einloesungZaehlen den gerade erhöhten usedBy-Wert als Altstand mit,
            // und die erste Einlösung eines neuen Kunden zählte doppelt
            // (GRILL5 ging dann nur zweimal statt dreimal).
            if (perCust > 0 && (kunde.email || kunde.phone)) {
              // zählt unter E-Mail UND Telefon, die Bestellung selbst nur einmal (gutscheinGezaehlt)
              try { await gutscheinNutzung.einloesungZaehlen(cs, gutscheinCode, c, kunde); } catch (e4) {}
            }
            c.uses = (c.uses || 0) + 1;
            c.lastRedeemedAt = new Date().toISOString();
            c.redeemedVia = 'checkout';
            if (perCust > 0 && h) {
              // usedBy bleibt nur für die Kundenzahl im Admin-Tool
              c.usedBy = c.usedBy || {};
              if (c.usedBy[h] !== undefined || Object.keys(c.usedBy).length < 5000) {
                const prev = c.usedBy[h];
                const count = typeof prev === 'number' ? prev : (prev ? 1 : 0);
                c.usedBy[h] = count + 1;
              }
            }
            // Gesamtlimit jetzt erreicht -> deaktivieren, damit voucher-check ihn künftig sperrt.
            if (c.maxUses > 0 && c.uses >= c.maxUses) c.active = false;
            await cs.setJSON(ckey, c);
            try {
              const ts = blobStore('track');
              const dayKey = 'd:' + new Date().toISOString().slice(0, 10);
              const data = (await ts.get(dayKey, { type: 'json' })) || {};
              data.voucher_redeemed = (data.voucher_redeemed || 0) + 1;
              await ts.setJSON(dayKey, data);
            } catch (e2) {}
          }
        }
      } catch (e) {}
    }
    if (order.voucherCode && /^[A-Z2-9]{8}$/.test(String(order.voucherCode))) {
      const vs = blobStore('vouchers');
      const key = 'v:' + String(order.voucherCode).toUpperCase();
      const v = await vs.get(key, { type: 'json' });
      if (v && !v.used) {
        v.used = true;
        v.usedAt = new Date().toISOString();
        v.orderRef = order.reference || null;
        await vs.setJSON(key, v);
        try {
          const a = blobStore('analytics');
          const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
          const data = (await a.get('day:' + day, { type: 'json' })) || {};
          data.voucher_redeemed = (data.voucher_redeemed || 0) + 1;
          await a.setJSON('day:' + day, data);
        } catch (e2) {}
      }
    }
  } catch (e) {}
}

// Helper: JSON response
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

const html = (statusCode, htmlBody) => ({
  statusCode,
  headers: { 'Content-Type': 'text/html; charset=utf-8' },
  body: htmlBody,
});

// HTML-escape für E-Mail-Inhalte
function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Wie esc(), Zeilenumbrüche bleiben sichtbar (Notizen, Nachrichten)
function escZeilen(str) {
  return esc(str).replace(/\r\n|\r|\n/g, '<br>');
}

// Kundenangabe im Betreff: einfacher Text, dort gibt es keine Entities
function betreffText(str) {
  return String(str || '').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function formatPrice(num) {
  return Number(num).toFixed(2).replace('.', ',') + ' €';
}

// ============================================================
//  E-Mail-Templates
// ============================================================

/* Abholnummer groß in der Mail. Leer, wenn es (noch) keine gibt. */
function abholnrBlock(order) {
  if (!Number.isInteger(order && order.abholnr)) return '';
  const abholung = order.mode !== 'delivery';
  return `<div style="background:#0A0A0A;border-radius:10px;padding:16px 18px;margin:18px 0;text-align:center;">
          <p style="color:#F5E9D0;margin:0;font-size:13px;letter-spacing:1px;">${abholung ? 'DEINE ABHOLNUMMER' : 'DEINE NUMMER FÜR HEUTE'}</p>
          <p style="color:#E85A24;margin:4px 0 0;font-size:34px;font-weight:800;line-height:1.1;">${esc(nrText(order.abholnr))}</p>
          ${abholung ? '<p style="color:#C9BCA4;margin:6px 0 0;font-size:12px;">Nenn sie am Truck, dann geht es schneller.</p>' : ''}
        </div>`;
}

function buildOrderConfirmationEmail(order) {
  const itemsHtml = (order.items || []).map(item => `
    <tr>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;color:#333;">
        ${esc(item.name)} <span style="color:#888;font-size:13px;">×&nbsp;${esc(item.qty)}</span>
      </td>
      <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:#333;font-weight:600;">
        ${formatPrice(item.total)}
      </td>
    </tr>
  `).join('');

  const addressBlock = order.mode === 'delivery' && order.deliveryAddress
    ? `<p style="margin:8px 0;color:#555;">
         <strong>Lieferadresse:</strong><br>
         ${esc(order.deliveryAddress.street)}<br>
         ${esc(order.deliveryAddress.zip)} ${esc(order.deliveryAddress.city)}
       </p>`
    : `<p style="margin:8px 0;color:#555;">
         <strong>Abholung:</strong> Gütersloher Straße 122, 33649 Bielefeld
       </p>`;

  const subtotalRow = `
    <tr><td style="padding:8px 14px;color:#666;">Zwischensumme</td>
        <td style="padding:8px 14px;text-align:right;color:#666;">${formatPrice(order.subtotal)}</td></tr>`;
  const promoLabel = order.promo && order.promo.code
    ? `Rabatt (${esc(order.promo.code)}${order.promo.pct ? ' \u2212' + esc(order.promo.pct) + '%' : ''})`
    : 'Rabatt';
  const dealAnteil = Math.min(Number(order.dealDiscount) || 0, Number(order.discount) || 0);
  const codeAnteil = (Number(order.discount) || 0) - dealAnteil;
  const discountRow = (dealAnteil > 0
    ? `<tr><td style="padding:8px 14px;color:#E85A24;">Geburtstags-Deal</td>
           <td style="padding:8px 14px;text-align:right;color:#E85A24;">−${formatPrice(dealAnteil)}</td></tr>`
    : '') + (codeAnteil > 0.004
    ? `<tr><td style="padding:8px 14px;color:#E85A24;">${promoLabel}</td>
           <td style="padding:8px 14px;text-align:right;color:#E85A24;">−${formatPrice(codeAnteil)}</td></tr>`
    : '');
  const loyaltyRow = order.loyaltyDiscount > 0
    ? `<tr><td style="padding:8px 14px;color:#E85A24;">${esc(treueLabel(order))}</td>
           <td style="padding:8px 14px;text-align:right;color:#E85A24;">−${formatPrice(order.loyaltyDiscount)}</td></tr>`
    : '';
  const feeRow = order.deliveryFee > 0
    ? `<tr><td style="padding:8px 14px;color:#666;">Lieferung</td>
           <td style="padding:8px 14px;text-align:right;color:#666;">${formatPrice(order.deliveryFee)}</td></tr>`
    : '';
  const tipRow = order.tip > 0
    ? `<tr><td style="padding:8px 14px;color:#666;">Trinkgeld</td>
           <td style="padding:8px 14px;text-align:right;color:#666;">${formatPrice(order.tip)}</td></tr>`
    : '';
  const totalRow = `
    <tr><td style="padding:12px 14px;color:#000;font-weight:700;font-size:18px;border-top:2px solid #0A0A0A;">Gesamt</td>
        <td style="padding:12px 14px;text-align:right;color:#E85A24;font-weight:700;font-size:18px;border-top:2px solid #0A0A0A;">${formatPrice(order.total)}</td></tr>`;

  const statusBtn = order.reference ? `
    <tr><td colspan="2" style="padding:18px 14px 4px;text-align:center;">
      <a href="${esc(statusPageUrl(order.reference))}" style="display:inline-block;background:#CC4715;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 26px;border-radius:10px;">Bestellstatus live verfolgen</a>
      <p style="margin:10px 0 0;font-size:11px;color:#8F8471;">Du siehst dort in Echtzeit, wann dein Essen fertig ist.</p>
    </td></tr>` : '';

  return {
    subject: `Deine Bestellung bei Grilln Chill (#${esc(order.reference)})`,
    html: `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:0;background:#F5E9D0;font-family:-apple-system,BlinkMacSystemFont,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5E9D0;padding:30px 10px;">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
      <tr><td style="background:#0A0A0A;padding:30px 30px 20px;text-align:center;">
        <h1 style="color:#F5E9D0;margin:0;font-size:28px;letter-spacing:1px;">GRILL'N CHILL</h1>
        <p style="color:#E85A24;margin:6px 0 0;font-size:14px;letter-spacing:2px;">STREETFOOD MIT CHARAKTER</p>
      </td></tr>

      <tr><td style="padding:30px;">
        <h2 style="color:#0A0A0A;margin:0 0 8px;">Hi${order.name ? ' ' + esc(order.name) : ''}!</h2>
        <p style="color:#444;line-height:1.6;margin:0 0 20px;">
          ${order.scheduledFor
            ? 'Danke für deine Bestellung! Wir haben sie als Vorbestellung notiert und bereiten sie pünktlich frisch für dich zu.'
            : 'Danke für deine Bestellung! Wir haben sie erhalten und beginnen gleich mit der Zubereitung.'}
        </p>

        ${abholnrBlock(order)}

        <div style="background:#FFF8E7;border-left:4px solid #6DBE45;padding:14px 18px;border-radius:6px;margin:20px 0;">
          <p style="margin:0;color:#444;font-size:14px;">
            <strong style="color:#6DBE45;">100 % Halal</strong> – Alle unsere Burger sind halal-zertifiziert.
          </p>
        </div>

        <h3 style="color:#0A0A0A;margin:24px 0 10px;border-bottom:2px solid #E85A24;padding-bottom:6px;">
          Deine Bestellung
        </h3>
        <p style="color:#888;font-size:13px;margin:0 0 10px;">
          Bestell-Nr.: <strong>#${esc(order.reference)}</strong>
        </p>

        <table width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0;border:1px solid #eee;border-radius:8px;overflow:hidden;">
          ${itemsHtml}
          ${subtotalRow}
          ${discountRow}
          ${loyaltyRow}
          ${feeRow}
          ${tipRow}
          ${totalRow}${statusBtn}
        </table>

        ${addressBlock}

        ${order.note ? `<p style="margin:14px 0;padding:12px 16px;background:#F8F5EE;border-radius:6px;color:#555;font-size:14px;">
          <strong>Deine Nachricht:</strong> ${escZeilen(order.note)}
        </p>` : ''}

        <p style="margin:22px 0 0;color:#888;font-size:13px;line-height:1.6;">
          Zufrieden mit Grilln Chill? Eine <a href="https://search.google.com/local/writereview?placeid=ChIJJ9h4Tk09ukcRAAFxrgGWsSc" style="color:#E85A24;font-weight:700;text-decoration:none;">Google-Bewertung</a> dauert 30 Sekunden und hilft uns riesig. Danke!
        </p>

        <p style="margin:14px 0;color:#555;">
          <strong>Zahlung:</strong> ${order.payment === 'firma' ? 'Auf Firmenrechnung (' + esc(order.firmaName || '') + ')' : (order.payment === 'sumup' ? 'Online bezahlt' : 'Vor Ort')}
        </p>

        ${order.scheduledFor
          ? `<div style="background:#0A0A0A;border-radius:8px;padding:18px;margin:24px 0;text-align:center;">
               <p style="color:#F5E9D0;margin:0;font-size:14px;">${order.mode === 'delivery' ? 'Lieferung' : 'Bereit zur Abholung'}</p>
               <p style="color:#E85A24;margin:6px 0 0;font-size:24px;font-weight:700;">${esc(order.scheduledFor)}</p>
             </div>`
          : (order.mode !== 'delivery' && order.pickupTime
            ? `<div style="background:#0A0A0A;border-radius:8px;padding:18px;margin:24px 0;text-align:center;">
                 <p style="color:#F5E9D0;margin:0;font-size:14px;">Abholung</p>
                 <p style="color:#E85A24;margin:6px 0 0;font-size:24px;font-weight:700;">${esc(order.pickupTime)}</p>
               </div>`
            : `<div style="background:#0A0A0A;border-radius:8px;padding:18px;margin:24px 0;text-align:center;">
                 <p style="color:#F5E9D0;margin:0;font-size:14px;">⏱ ${order.mode === 'delivery' ? 'Lieferzeit ca.' : 'Bereit zur Abholung in ca.'}</p>
                 <p style="color:#E85A24;margin:6px 0 0;font-size:24px;font-weight:700;">${order.mode === 'delivery' ? '30–45 Minuten' : '15–25 Minuten'}</p>
               </div>`)}

        <p style="color:#444;line-height:1.6;margin:18px 0;">
          Wir halten dich per E-Mail auf dem Laufenden, sobald sich der Status deiner Bestellung ändert.
        </p>

        <p style="color:#444;line-height:1.6;margin:18px 0;">
          Bei Fragen erreichst du uns unter
          <a href="tel:+4915118540604" style="color:#E85A24;text-decoration:none;font-weight:600;">+49&nbsp;151&nbsp;18&nbsp;54&nbsp;06&nbsp;04</a>
          oder per <a href="https://wa.me/4915118540604" style="color:#E85A24;text-decoration:none;font-weight:600;">WhatsApp</a>.
        </p>

        <p style="color:#444;line-height:1.6;margin:24px 0 0;">
          Bis gleich,<br>
          <strong>dein Grilln Chill Team</strong>
        </p>
      </td></tr>

      ${buildInvoiceBlock(order)}

      <tr><td style="background:#F8F5EE;padding:20px 30px;text-align:center;color:#888;font-size:12px;line-height:1.6;">
        Grilln Chill · Gütersloher Straße 122 · 33649 Bielefeld<br>
        <a href="https://grillnchill-foodtruck.de" style="color:#E85A24;text-decoration:none;">grillnchill-foodtruck.de</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`,
  };
}

function buildStatusUpdateEmail(order, status) {
  const statusInfo = {
    preparing: {
      emoji: '👨‍🍳',
      title: 'Wir bereiten deine Bestellung zu',
      message: 'Wir sind dran – deine Burger liegen frisch auf dem Grill.',
      eta: '15–20 Minuten',
      color: '#FFC93C',
    },
    on_the_way: {
      emoji: '🛵',
      title: 'Deine Bestellung ist unterwegs',
      message: 'Unser Bote ist mit deiner Bestellung losgefahren. In wenigen Minuten klingelt es bei dir!',
      eta: '5–15 Minuten',
      color: '#E85A24',
    },
    ready_for_pickup: {
      emoji: '✅',
      title: 'Deine Bestellung ist abholbereit',
      message: 'Komm vorbei und hol dir deine Burger – sie warten frisch und warm auf dich!',
      eta: 'Jetzt',
      color: '#6DBE45',
    },
    picked_up: {
      emoji: '',
      title: 'Guten Appetit',
      message: 'Danke für deine Bestellung. Lass es dir schmecken.',
      eta: null,
      color: '#6DBE45',
    },
    delivered: {
      emoji: '🎉',
      title: 'Guten Appetit!',
      message: 'Deine Bestellung ist angekommen – lass es dir schmecken! Eine Google-Bewertung dauert 30 Sekunden und hilft uns riesig.',
      eta: null,
      color: '#6DBE45',
    },
  };

  const info = statusInfo[status] || statusInfo.preparing;
  // Ankunftszeit aus der Fahrer-Ansicht (Paket lieferung): statt der groben
  // Spanne die Uhrzeit, dazu der Link zur Live-Karte auf der Statusseite
  const ankunft = status === 'on_the_way' && order.ankunft && !isNaN(Date.parse(order.ankunft))
    ? new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(order.ankunft))
    : '';
  const liveLink = status === 'on_the_way' && order.reference ? statusPageUrl(order.reference) : '';

  return {
    subject: `${info.title} (#${esc(order.reference)})`,
    html: `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:0;background:#F5E9D0;font-family:-apple-system,BlinkMacSystemFont,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5E9D0;padding:30px 10px;">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
      <tr><td style="background:#0A0A0A;padding:24px;text-align:center;">
        <h1 style="color:#F5E9D0;margin:0;font-size:22px;letter-spacing:1px;">GRILL'N CHILL</h1>
      </td></tr>

      <tr><td style="padding:40px 30px;text-align:center;">
        <h2 style="color:#0A0A0A;margin:0 0 14px;font-size:26px;">${info.title}</h2>
        <p style="color:#444;line-height:1.6;font-size:16px;margin:0 0 24px;">
          ${info.message}
        </p>

        ${info.eta ? `
        <div style="background:${info.color};border-radius:10px;padding:20px;margin:20px 0;color:#0A0A0A;">
          <p style="margin:0;font-size:14px;">${ankunft ? 'Ankunft gegen' : (status === 'ready_for_pickup' ? 'Bereit ab' : 'Voraussichtlich noch')}</p>
          <p style="margin:6px 0 0;font-size:22px;font-weight:700;">${ankunft ? esc(ankunft) + ' Uhr' : info.eta}</p>
        </div>
        ` : ''}

        ${liveLink ? `
        <a href="${esc(liveLink)}" style="display:inline-block;border:1px solid #E85A24;color:#CC4715;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:700;font-size:14px;margin:4px 0 8px;">
          Lieferung live verfolgen
        </a>
        ` : ''}

        ${(status === 'delivered' || status === 'ready_for_pickup') ? `
        ${status === 'ready_for_pickup' ? `<p style="color:#666;font-size:14px;margin:24px 0 4px;">Wenn es dir geschmeckt hat: Eine Google-Bewertung dauert 30 Sekunden und hilft uns riesig.</p>` : ''}
        <a href="https://search.google.com/local/writereview?placeid=ChIJJ9h4Tk09ukcRAAFxrgGWsSc" style="display:inline-block;background:#E85A24;color:#fff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:700;margin:12px 0 20px;">
          Bei Google bewerten
        </a>
        ` : ''}

        ${(status === 'delivered' || status === 'picked_up') && order.reference ? `
        <p style="margin:6px 0 0;">
          <a href="${esc(statusPageUrl(order.reference))}" style="display:inline-block;border:1px solid #E85A24;color:#E85A24;padding:8px 18px;border-radius:999px;text-decoration:none;font-weight:700;font-size:14px;">Wie war's?</a>
        </p>
        <p style="color:#888;font-size:12px;margin:6px 0 0;">Ein Tipp auf die Sterne genügt. Kubi liest jede Rückmeldung selbst.</p>
        ` : ''}

        <p style="color:#888;font-size:13px;margin:30px 0 0;">
          ${Number.isInteger(order.abholnr) ? `<strong style="color:#0A0A0A;font-size:16px;">${esc(nrText(order.abholnr))}</strong><br>` : ''}
          Bestell-Nr.: <strong>#${esc(order.reference)}</strong><br>
          ${esc(order.name)} · ${formatPrice(order.total)}
        </p>
      </td></tr>

      <tr><td style="background:#F8F5EE;padding:20px 30px;text-align:center;color:#888;font-size:12px;line-height:1.6;">
        Bei Fragen: <a href="tel:+4915118540604" style="color:#E85A24;text-decoration:none;">+49&nbsp;151&nbsp;18&nbsp;54&nbsp;06&nbsp;04</a><br>
        Grilln Chill · Gütersloher Straße 122 · 33649 Bielefeld
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`,
  };
}

function buildOwnerNotificationEmail(order, statusUpdateBaseUrl) {
  const itemsHtml = (order.items || []).map(item =>
    `<tr><td style="padding:6px 12px;border-bottom:1px solid #eee;">${esc(item.name)} × ${esc(item.qty)}</td>
         <td style="padding:6px 12px;border-bottom:1px solid #eee;text-align:right;">${formatPrice(item.total)}</td></tr>`
  ).join('');

  // Je Knopf ein eigener Token nur für diese Bestellung und diesen Status (lib/statuslink.js)
  const statusLink = (status) => statusLinkBauen(statusUpdateBaseUrl, order.reference, status);

  const buttons = order.mode === 'delivery'
    ? `
      <a href="${statusLink('preparing')}" style="display:inline-block;background:#FFC93C;color:#0A0A0A;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:700;margin:6px 4px;">👨‍🍳 Zubereitung</a>
      <a href="${statusLink('on_the_way')}" style="display:inline-block;background:#E85A24;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:700;margin:6px 4px;">🛵 Unterwegs</a>
      <a href="${statusLink('delivered')}" style="display:inline-block;background:#6DBE45;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:700;margin:6px 4px;">✅ Geliefert</a>
    `
    : `
      <a href="${statusLink('preparing')}" style="display:inline-block;background:#FFC93C;color:#0A0A0A;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:700;margin:6px 4px;">👨‍🍳 Zubereitung</a>
      <a href="${statusLink('ready_for_pickup')}" style="display:inline-block;background:#6DBE45;color:#fff;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:700;margin:6px 4px;">✅ Abholbereit</a>
    `;

  return {
    subject: `${order.isTest ? '🔧 [TEST] ' : '🔔 '}NEUE BESTELLUNG${order.paymentPending ? ' (Online)' : ''} #${esc(order.reference)} – ${formatPrice(order.total)}`,
    html: `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:20px;background:#0A0A0A;font-family:-apple-system,BlinkMacSystemFont,Arial,sans-serif;color:#F5E9D0;">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:700px;margin:0 auto;background:#141414;border-radius:12px;overflow:hidden;">
  ${order.isTest ? `<tr><td style="background:#FFC93C;padding:12px 24px;text-align:center;"><strong style="color:#0A0A0A;font-size:15px;">🔧 TESTBESTELLUNG – kein echter Auftrag (Gesamtbetrag auf Test-Wert reduziert)</strong></td></tr>` : ''}
  ${order.preisUngeprueft ? `<tr><td style="background:#FFC93C;padding:12px 24px;text-align:center;"><strong style="color:#0A0A0A;font-size:14px;line-height:1.5;display:block;">⚠️ Preis nicht geprüft: Positionen mit dem bezahlten Betrag vergleichen.</strong></td></tr>` : ''}
  ${order.paymentPending ? `<tr><td style="background:#FFC93C;padding:12px 24px;text-align:center;"><strong style="color:#0A0A0A;font-size:14px;line-height:1.5;display:block;">🟠 Online-Zahlung wird gerade abgeschlossen.<br>Warte auf die ✅-Bestätigungsmail (oder schau in deine SumUp-App), bevor du zubereitest.</strong></td></tr>` : ''}
  <tr><td style="background:linear-gradient(135deg,#E85A24,#FF7A3D);padding:20px 24px;">
    <h1 style="margin:0;font-size:22px;color:#fff;">${order.isTest ? '🔧 Test-Bestellung' : '🔔 Neue Bestellung'}</h1>
    <p style="margin:4px 0 0;color:#fff;opacity:0.9;font-size:14px;">${new Date().toLocaleString('de-DE',{timeZone:'Europe/Berlin'})}</p>
  </td></tr>

  <tr><td style="padding:24px;">
    ${Number.isInteger(order.abholnr) ? `<p style="margin:0 0 4px;font-size:30px;font-weight:800;color:#F5E9D0;line-height:1.1;">${esc(nrText(order.abholnr))}</p>` : ''}
    <h2 style="margin:0 0 6px;color:#E85A24;">#${esc(order.reference)}</h2>
    <p style="margin:0 0 4px;font-size:18px;font-weight:700;color:#F5E9D0;">${esc(order.name)}</p>
    <p style="margin:0 0 16px;color:#aaa;font-size:14px;">
      ${order.phone ? `📞 <a href="tel:${esc(order.phone)}" style="color:#FFC93C;text-decoration:none;">${esc(order.phone)}</a> · ` : ''}
      ✉️ <a href="mailto:${esc(order.email)}" style="color:#FFC93C;text-decoration:none;">${esc(order.email)}</a>
    </p>
    ${order.customerOrderNo ? `<p style="margin:0 0 16px;"><span style="display:inline-block;background:#0A0A0A;border:1px solid #2A2520;border-radius:6px;padding:6px 12px;color:#FFC93C;font-size:13px;font-weight:700;">Stammkunden-Zähler: ${esc(order.customerOrderNo)}. Bestellung <span style="color:#888;font-weight:400;">(geräte-lokal gezählt)</span></span></p>` : ''}
    ${order.loyaltyProgress ? `<p style="margin:0 0 16px;"><span style="display:inline-block;background:#0A0A0A;border:1px solid #2A2520;border-radius:6px;padding:6px 12px;color:#6DBE45;font-size:13px;font-weight:700;">Treuekarte: ${formatPrice(order.loyaltyProgress.spent)} / ${formatPrice(order.loyaltyProgress.goal)}${order.loyaltyProgress.doppelt ? ' &middot; <span style="color:#FFC93C;">Black Friday: doppelt gezählt</span>' : ''}${order.loyaltyProgress.earned > 0 ? ' &middot; <span style="color:#FFC93C;">★ Menü aufs Haus erreicht!</span>' : ''}${order.loyaltyProgress.applied && order.loyaltyDiscount ? ` &middot; <span style="color:#FFC93C;">${order.loyaltyType === 'menu' ? 'Menü aufs Haus eingelöst' : 'Bonus eingelöst'} (−${formatPrice(order.loyaltyDiscount)})</span>` : ''} <span style="color:#888;font-weight:400;">(geräte-lokal)</span></span></p>` : ''}

    <div style="background:#0A0A0A;padding:14px 16px;border-radius:8px;margin:16px 0;border-left:4px solid ${order.mode === 'delivery' ? '#E85A24' : '#6DBE45'};">
      <strong style="color:#F5E9D0;">${order.mode === 'delivery' ? '🛵 LIEFERUNG' : '🚶 ABHOLUNG'}</strong>
      ${order.mode === 'delivery' && order.deliveryAddress ? `
        <p style="margin:6px 0 0;color:#ccc;">
          ${esc(order.deliveryAddress.street)}<br>
          ${esc(order.deliveryAddress.zip)} ${esc(order.deliveryAddress.city)}
        </p>
      ` : ''}
    </div>

    ${order.scheduledFor
      ? `<div style="background:#FFC93C;color:#0A0A0A;padding:12px 16px;border-radius:8px;margin:12px 0;font-weight:700;">🕒 VORBESTELLUNG – bereitstellen für: ${esc(order.scheduledFor)}</div>`
      : (order.pickupTime ? `<p style="margin:8px 0;color:#ccc;font-size:14px;"><strong>🕒 Abholzeit:</strong> ${esc(order.pickupTime)}</p>` : '')}

    <table width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;background:#0A0A0A;border-radius:8px;color:#ccc;">
      ${itemsHtml.replace(/border-bottom:1px solid #eee/g, 'border-bottom:1px solid #2A2520')}
      ${order.dealDiscount > 0 ? `<tr><td style="padding:8px 12px;color:#6DBE45;">🎂 Geburtstags-Deal</td>
          <td style="padding:8px 12px;text-align:right;color:#6DBE45;">−${formatPrice(order.dealDiscount)}</td></tr>` : ''}
      ${order.loyaltyDiscount > 0 ? `<tr><td style="padding:8px 12px;color:#6DBE45;">${order.loyaltyType === 'menu' ? '🎁 ' : ''}${esc(treueLabel(order))}</td>
          <td style="padding:8px 12px;text-align:right;color:#6DBE45;">−${formatPrice(order.loyaltyDiscount)}</td></tr>` : ''}
      ${order.tip > 0 ? `<tr><td style="padding:8px 12px;color:#FFC93C;">Trinkgeld</td>
          <td style="padding:8px 12px;text-align:right;color:#FFC93C;">${formatPrice(order.tip)}</td></tr>` : ''}
      <tr><td style="padding:12px;font-weight:700;color:#F5E9D0;border-top:2px solid #E85A24;">GESAMT</td>
          <td style="padding:12px;text-align:right;font-weight:700;color:#E85A24;border-top:2px solid #E85A24;font-size:18px;">${formatPrice(order.total)}</td></tr>
    </table>

    <p style="margin:8px 0;color:#ccc;font-size:14px;">
      <strong>Zahlung:</strong> ${order.payment === 'firma' ? 'Firmenrechnung ' + esc(order.firmaName || '') + ', nicht kassieren' : (order.paymentPending ? '🟠 Online (SumUp) – Zahlung wird gerade abgeschlossen' : (order.payment === 'sumup' ? '✅ Online bezahlt (SumUp)' : '💶 Bei Lieferung/Abholung'))}
    </p>

    ${order.note ? `<div style="background:#FFC93C;color:#0A0A0A;padding:10px 14px;border-radius:6px;margin:12px 0;">
      <strong>📝 Notiz vom Kunden:</strong> ${escZeilen(order.note)}
    </div>` : ''}

    <div style="margin:24px 0 8px;text-align:center;">
      <p style="color:#888;font-size:13px;margin:0 0 14px;">Kunde benachrichtigen mit einem Klick:</p>
      ${buttons}
    </div>

    <p style="margin:20px 0 0;text-align:center;color:#666;font-size:12px;">
      Diese Buttons senden automatisch eine Status-E-Mail an den Kunden.
    </p>
  </td></tr>
  ${order.company ? `<tr><td style="padding:0 0 8px;">
    <p style="margin:0 0 6px;color:#888;font-size:12px;text-align:center;">
      Firmenkunde &ndash; diese Rechnung ging identisch an den Kunden:
    </p></td></tr>` : ''}
  ${buildInvoiceBlock(order)}
</table>
</body></html>`,
  };
}

// ============================================================
//  Catering-E-Mail-Templates
// ============================================================

function buildCateringEmail(c) {
  return {
    subject: `🚛 NEUE CATERING-ANFRAGE – ${betreffText(c.name)} (${betreffText(c.guests)} Gäste)`,
    html: `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:20px;background:#0A0A0A;font-family:-apple-system,BlinkMacSystemFont,Arial,sans-serif;color:#F5E9D0;">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#141414;border-radius:12px;overflow:hidden;">
  <tr><td style="background:linear-gradient(135deg,#E85A24,#FF7A3D);padding:20px 24px;">
    <h1 style="margin:0;font-size:22px;color:#fff;">🚛 Neue Catering-Anfrage</h1>
    <p style="margin:4px 0 0;color:#fff;opacity:0.9;font-size:14px;">${new Date().toLocaleString('de-DE',{timeZone:'Europe/Berlin'})}</p>
  </td></tr>
  <tr><td style="padding:24px;">
    <p style="margin:0 0 4px;font-size:18px;font-weight:700;color:#F5E9D0;">${esc(c.name)}</p>
    <p style="margin:0 0 16px;color:#aaa;font-size:14px;">
      ✉️ <a href="mailto:${esc(c.email)}" style="color:#FFC93C;text-decoration:none;">${esc(c.email)}</a>
      ${c.phone ? ` · 📞 <a href="tel:${esc(c.phone)}" style="color:#FFC93C;text-decoration:none;">${esc(c.phone)}</a>` : ''}
    </p>
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#0A0A0A;border-radius:8px;color:#ccc;">
      <tr><td style="padding:10px 14px;border-bottom:1px solid #2A2520;"><strong style="color:#F5E9D0;">📅 Datum</strong></td>
          <td style="padding:10px 14px;border-bottom:1px solid #2A2520;text-align:right;">${esc(c.date)}</td></tr>
      <tr><td style="padding:10px 14px;border-bottom:1px solid #2A2520;"><strong style="color:#F5E9D0;">👥 Gäste</strong></td>
          <td style="padding:10px 14px;border-bottom:1px solid #2A2520;text-align:right;">${esc(c.guests)}</td></tr>
        ${c.package ? `<tr><td style="padding:10px 14px;border-bottom:1px solid #2A2520;color:#9A8E7A;">Wunsch-Paket</td>
          <td style="padding:10px 14px;border-bottom:1px solid #2A2520;text-align:right;">${esc(c.package)}</td></tr>` : ''}
        ${c.contactPref ? `<tr><td style="padding:10px 14px;border-bottom:1px solid #2A2520;"><strong style="color:#F5E9D0;">📲 Bevorzugter Kontakt</strong></td>
          <td style="padding:10px 14px;border-bottom:1px solid #2A2520;text-align:right;">${esc(c.contactPref)}</td></tr>` : ''}
      <tr><td style="padding:10px 14px;"><strong style="color:#F5E9D0;">📍 Ort</strong></td>
          <td style="padding:10px 14px;text-align:right;">${esc(c.location)}</td></tr>
    </table>
    ${c.msg ? `<div style="background:#FFC93C;color:#0A0A0A;padding:12px 16px;border-radius:6px;margin:16px 0;">
      <strong>📝 Nachricht:</strong><br>${escZeilen(c.msg)}
    </div>` : ''}
    <p style="margin:20px 0 0;text-align:center;">
      <a href="mailto:${esc(c.email)}?subject=Dein%20Catering-Angebot%20von%20Grilln%20Chill" style="display:inline-block;background:#6DBE45;color:#fff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:700;">✉️ Direkt antworten</a>
    </p>
  </td></tr>
</table>
</body></html>`,
  };
}

function buildCateringConfirmationEmail(c) {
  return {
    subject: `Deine Catering-Anfrage bei Grilln Chill`,
    html: `<!DOCTYPE html><html lang="de"><body style="margin:0;padding:0;background:#F5E9D0;font-family:-apple-system,BlinkMacSystemFont,Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F5E9D0;padding:30px 10px;">
  <tr><td align="center">
    <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:14px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">
      <tr><td style="background:#0A0A0A;padding:30px;text-align:center;">
        <h1 style="color:#F5E9D0;margin:0;font-size:26px;letter-spacing:1px;">GRILL'N CHILL</h1>
        <p style="color:#E85A24;margin:6px 0 0;font-size:13px;letter-spacing:2px;">FOODTRUCK CATERING</p>
      </td></tr>
      <tr><td style="padding:30px;">
        <h2 style="color:#0A0A0A;margin:0 0 8px;">Hi ${esc(c.name.split(' ')[0])} 👋</h2>
        <p style="color:#444;line-height:1.6;margin:0 0 20px;">
          Vielen Dank für deine Catering-Anfrage! Wir haben sie erhalten und melden uns
          innerhalb von 24 Stunden mit einem unverbindlichen Angebot bei dir.
        </p>
        <h3 style="color:#0A0A0A;margin:24px 0 10px;border-bottom:2px solid #E85A24;padding-bottom:6px;">Deine Anfrage im Überblick</h3>
        <table width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0;border:1px solid #eee;border-radius:8px;overflow:hidden;">
          <tr><td style="padding:10px 14px;border-bottom:1px solid #eee;color:#888;">Datum</td>
              <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:#333;font-weight:600;">${esc(c.date)}</td></tr>
          <tr><td style="padding:10px 14px;border-bottom:1px solid #eee;color:#888;">Gäste</td>
              <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:#333;font-weight:600;">${esc(c.guests)}</td></tr>
            ${c.package ? `<tr><td style="padding:10px 14px;border-bottom:1px solid #eee;color:#888;">Wunsch-Paket</td>
              <td style="padding:10px 14px;border-bottom:1px solid #eee;text-align:right;color:#333;font-weight:600;">${esc(c.package)}</td></tr>` : ''}
          <tr><td style="padding:10px 14px;color:#888;">Ort</td>
              <td style="padding:10px 14px;text-align:right;color:#333;font-weight:600;">${esc(c.location)}</td></tr>
        </table>
        <p style="color:#444;line-height:1.6;margin:18px 0;">
          Bei dringenden Fragen erreichst du uns unter
          <a href="tel:+4915118540604" style="color:#E85A24;text-decoration:none;font-weight:600;">+49&nbsp;151&nbsp;18&nbsp;54&nbsp;06&nbsp;04</a>.
        </p>
        <p style="color:#444;line-height:1.6;margin:24px 0 0;">
          Bis bald,<br><strong>dein Grilln Chill Team</strong> 🍔
        </p>
      </td></tr>
      <tr><td style="background:#F8F5EE;padding:20px 30px;text-align:center;color:#888;font-size:12px;line-height:1.6;">
        Grilln Chill · Gütersloher Straße 122 · 33649 Bielefeld<br>
        <a href="https://grillnchill-foodtruck.de" style="color:#E85A24;text-decoration:none;">grillnchill-foodtruck.de</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body></html>`,
  };
}

// ============================================================
//  Brevo API-Aufruf
// ============================================================

// fristMs: optional, Frist in ms für diesen Aufruf (Zeitablauf wirft wie ein Fehler)
async function sendViaBreve(apiKey, senderEmail, senderName, recipient, subject, htmlBody, attachments, fristMs) {
  const optionen = {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'api-key': apiKey,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      sender: { email: senderEmail, name: senderName },
      to: [{ email: recipient.email, name: recipient.name || '' }],
      subject,
      htmlContent: htmlBody,
      // Anhaenge (Rechnung als PDF + XRechnung). Brevo erwartet Base64.
      ...(attachments && attachments.length ? { attachment: attachments } : {}),
    }),
  };

  let response, data;
  if (fristMs) {
    ({ res: response, daten: data } = await abrufMitFrist(BREVO_API_URL, optionen, fristMs));
  } else {
    response = await fetch(BREVO_API_URL, optionen);
    data = await response.json().catch(() => null);
  }
  if (!response.ok) {
    throw new Error(`Brevo error ${response.status}: ${data?.message || data?.code || 'Unknown'}`);
  }
  return data;
}

// ============================================================
//  Handler
// ============================================================

// --- Telegram-Bestellalarm (optional, via Env-Variablen TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID) ---
// fristMs: optional, Frist in ms. Fehler und Zeitablauf schluckt lib/telegram:
// Telegram darf eine Bestellung niemals blockieren.
async function sendTelegram(order, fristMs) {
  await telegram(telegramText(order), { html: true, fristMs });
}

/* Text des Alarms, höchstens TELEGRAM_MAX Zeichen. Zu lange Nachrichten lehnt
   Telegram ganz ab, dann käme gar kein Alarm. Gekürzt wird deshalb hier und
   gezielt: Kontaktfelder auf 200 Zeichen, lange Artikellisten mit „und N
   weitere Positionen“, zuletzt die Notiz (bei Gruppen steht dort, wer was
   bekommt). Betrag und Zahlart bleiben immer stehen, alles steht in der Mail.
   Gekürzt wird vor dem Maskieren, sonst zerschnitte es eine Entity. */
function telegramText(order) {
  const kurz = (s, max) => { const z = Array.from(String(s == null ? '' : s)); return z.length > max ? z.slice(0, max - 1).join('') + '…' : z.join(''); };
  const e = (s) => telegramEsc(kurz(s, 200));
  const L = [];
  if (order.isTest) L.push('🔧 TEST, kein echter Auftrag');
  L.push(`<b>NEUE BESTELLUNG</b>  #${e(order.reference)}`);
  if (Number.isInteger(order.abholnr)) L.push(`<b>${e(nrText(order.abholnr))}</b>`);
  if (order.paymentPending) L.push('[Online-Zahlung wird noch abgeschlossen]');
  if (order.preisUngeprueft) L.push('⚠️ Preis nicht geprüft');
  L.push('');
  L.push(`<b>${e(order.name)}</b>`);
  if (order.phone) L.push(`Tel: ${e(order.phone)}`);
  if (order.mode === 'delivery') {
    L.push('Lieferung');
    if (order.deliveryAddress) L.push(`${e(order.deliveryAddress.street)}, ${e(order.deliveryAddress.zip)} ${e(order.deliveryAddress.city)}`);
  } else {
    L.push('Abholung');
  }
  if (order.scheduledFor) L.push(`Vorbestellung: ${e(order.scheduledFor)}`);
  else if (order.pickupTime) L.push(`Zeit: ${e(order.pickupTime)}`);
  L.push('');
  const artikel = [];
  let artikelLang = 0;
  for (const it of order.items || []) {
    const zeile = `• ${e(it.qty)}× ${e(it.name)}`;
    if (artikelLang + zeile.length > 1800) break;
    artikelLang += zeile.length + 1;
    artikel.push(zeile);
  }
  L.push(...artikel);
  const fehlen = (order.items || []).length - artikel.length;
  if (fehlen > 0) L.push(`… und ${fehlen} weitere Positionen, alle in der Mail`);
  L.push('');
  const dealTg = Math.min(Number(order.dealDiscount) || 0, Number(order.discount) || 0);
  if (dealTg > 0) L.push(`🎂 Geburtstags-Deal: -${formatPrice(dealTg)}`);
  if ((Number(order.discount) || 0) - dealTg > 0.004) {
    const pl = order.promo && order.promo.code ? ` (${e(order.promo.code)}${order.promo.pct ? ' −' + e(order.promo.pct) + '%' : ''})` : '';
    L.push(`Rabatt${pl}: -${formatPrice(order.discount - dealTg)}`);
  }
  if (order.loyaltyDiscount > 0) L.push(`${order.loyaltyType === 'menu' ? '🎁 <b>' + e(treueLabel(order)) + '</b>' : 'Treuebonus'}: -${formatPrice(order.loyaltyDiscount)}`);
  if (order.tip > 0) L.push(`Trinkgeld: ${formatPrice(order.tip)}`);
  L.push(`<b>Gesamt: ${formatPrice(order.total)}</b>`);
  L.push(`Zahlung: ${order.payment === 'firma' ? 'Firmenrechnung ' + e(order.firmaName) + ', nicht kassieren' : (order.payment === 'sumup' ? (order.paymentPending ? 'Online (ausstehend)' : 'Online bezahlt') : 'Bar/EC vor Ort')}`);
  const notizStelle = L.length;
  if (order.customerOrderNo) L.push(`Stammkunden-Zähler: ${e(order.customerOrderNo)}. Bestellung`);
  if (order.loyaltyProgress) {
    let lp = `Treuekarte: ${formatPrice(order.loyaltyProgress.spent)} / ${formatPrice(order.loyaltyProgress.goal)}`;
    if (order.loyaltyProgress.doppelt) lp += ' · Black Friday: doppelt gezählt';
    if (order.loyaltyProgress.earned > 0) lp += ' · Menü aufs Haus erreicht!';
    if (order.loyaltyProgress.applied && order.loyaltyDiscount) lp += ` · ${order.loyaltyType === 'menu' ? 'Menü aufs Haus' : 'Bonus'} eingelöst (−${formatPrice(order.loyaltyDiscount)})`;
    L.push(lp);
  }
  if (order.note) {
    const kopf = 'Notiz: ', hinweis = '\n(Notiz gekürzt, ganz steht sie in der Mail)';
    const platz = TELEGRAM_MAX - L.join('\n').length - 1 - kopf.length;
    let notiz = telegramEsc(order.note);
    if (notiz.length > platz) {
      const zeichen = Array.from(String(order.note));
      let lang = 0, bis = 0;
      while (bis < zeichen.length && lang + telegramEsc(zeichen[bis]).length <= platz - hinweis.length - 1) lang += telegramEsc(zeichen[bis++]).length;
      notiz = telegramEsc(zeichen.slice(0, bis).join('')) + '…' + hinweis;
    }
    L.splice(notizStelle, 0, kopf + notiz);
  }
  return L.join('\n');
}


// Tages-Umsatz-Aggregat fortschreiben (Basis der Admin-Umsatzübersicht)
async function addRevenue(s, patch) {
  try {
    const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const key = 'rev:' + d;
    const agg = (await s.get(key, { type: 'json' })) || {
      oCount: 0, oTotal: 0, pickupCount: 0, pickupTotal: 0,
      deliveryCount: 0, deliveryTotal: 0, gcCount: 0, gcTotal: 0,
    };
    for (const [k, v] of Object.entries(patch)) {
      agg[k] = Math.round(((agg[k] || 0) + v) * 100) / 100;
    }
    await s.setJSON(key, agg);
  } catch (e) {}
}

/* Bestelldaten aus dem Netz auf erlaubte Werte bringen, bevor Mail, Telegram,
   Archiv oder Rechnung sie lesen. Der Handler ist von außen offen; ohne das
   landeten rohe Werte (Menge, Zähler, Aktionscode) in Mails vom echten
   Absender. Gibt false zurück, wenn die Referenz unbrauchbar ist. */
const REFERENZ_MUSTER = /^[A-Za-z0-9-]{1,60}$/;
// Zeichen wie im Shop (index.html), aber ab 2 Zeichen: Aktionscodes aus
// speisekarte.js (PROMO_CODE, z. B. 'WM') können zweistellig sein. Die
// Preisprüfung erkennt den Aktionsrabatt nur über promo.code.
const PROMO_MUSTER = /^[A-Z0-9ÄÖÜŞĞÇ]{2,20}$/;
function bestellungNormalisieren(order) {
  if (typeof order.reference !== 'string' || !REFERENZ_MUSTER.test(order.reference)) return false;
  order.items = Array.isArray(order.items)
    ? order.items
        .filter((i) => i && typeof i === 'object' && !Array.isArray(i))
        .map((i) => { i.qty = Math.min(99, Math.max(1, parseInt(i.qty, 10) || 1)); return i; })
    : [];
  order.customerOrderNo = Number.isSafeInteger(order.customerOrderNo) && order.customerOrderNo > 0
    ? order.customerOrderNo : null;
  const p = order.promo;
  if (p && typeof p === 'object' && typeof p.code === 'string' && PROMO_MUSTER.test(p.code)) {
    // Prozentsatz der Aktionsstaffel steht neben dem Code in Mail und Telegram
    order.promo = { code: p.code };
    if (Number.isInteger(p.pct) && p.pct > 0 && p.pct <= 100) order.promo.pct = p.pct;
  } else {
    order.promo = null;
  }
  return true;
}

/* Zahlung direkt bei SumUp nachsehen, wie sumup-webhook.js. Liefert Status und
   bereinigte Referenz, oder null bei Netzfehler, Zeitüberschreitung (4 s, die
   Function hat 10 s; der Rest bleibt für Mails und Telegram) oder einer
   Antwort, die nicht ok ist. */
async function sumupZahlung(checkoutId) {
  const apiKey = process.env.SUMUP_API_KEY || '';
  if (!apiKey) return null;
  const abbruch = new AbortController();
  const uhr = setTimeout(() => abbruch.abort(), 4000);
  try {
    const res = await fetch('https://api.sumup.com/v0.1/checkouts/' + encodeURIComponent(checkoutId), {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: abbruch.signal,
    });
    if (!res || !res.ok) return null;
    const d = await res.json().catch(() => null);
    if (!d || typeof d !== 'object') return null;
    return {
      status: String(d.status || '').toUpperCase(),
      referenz: String(d.checkout_reference || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 60),
    };
  } catch (e) {
    return null;
  } finally {
    clearTimeout(uhr);
  }
}

// Antwort für eine schon abgeschlossene Bestellung (Webhook, Rückkehr und Abgleich überlappen)
function doppeltAntwort(rec, type) {
  const nr = rec && Number.isInteger(rec.abholnr) ? rec.abholnr : null;
  return json(200, { sent: 0, duplicate: true, type, abholnr: nr });
}

/* Sperre je Bestellung für order_confirmation (Befund D4). Webhook, Rückkehr
   des Kunden und Abgleich können dieselbe Bestellung gleichzeitig bestätigen;
   die Prüfung auf "completed" allein hilft dann nicht, weil alle noch
   "pending" sehen. Die Sperre ol:<referenz> im Store "orders" legt nur einer
   an (onlyIfNew). Eine Sperre älter als 30 s stammt von einem
   abgebrochenen Lauf: dann darf der nächste sie übernehmen, bedingt per ETag,
   damit nicht zwei gleichzeitig übernehmen.
   30 s (bis zur Gesamtprüfung 120 s): Eine synchrone Function lebt höchstens
   10 s (mit Einstellung 26 s), ein lebender Halter ist also nie älter. Eine
   Barbestellung, deren erster Lauf am Limit abgebrochen ist, übernimmt so
   früher; ihre Wiederholung hält ohnehin der 60-s-Merker der Idempotenz-
   Hülle (lib/idempotenz.js) auf.
   Ergebnis: 'gehalten' (bestätigen, bei Misserfolg sperreLoesen), 'besetzt'
   (ein anderer Lauf bestätigt gerade) oder 'ohne' (Speicher gestört: weiter
   wie bisher, die completed-Prüfung bleibt die Schranke). */
const BESTAETIGUNG_SPERRE_MS = 30000;
async function bestaetigungSperren(key) {
  try {
    const os = blobStore('orders');
    const r = await os.setJSON(key, { at: Date.now() }, { onlyIfNew: true });
    if (!(r && r.modified === false)) return 'gehalten';
    let alt = null, etag = null;
    if (typeof os.getWithMetadata === 'function') {
      const g = await os.getWithMetadata(key, { type: 'json' });
      if (g) { alt = g.data; etag = g.etag || null; }
    } else {
      alt = await os.get(key, { type: 'json' });
    }
    if (alt && Date.now() - (Number(alt.at) || 0) < BESTAETIGUNG_SPERRE_MS) return 'besetzt';
    // Alt oder inzwischen gelöst: übernehmen. Ohne ETag unbedingt (wie sperren() in lib/geschenk.js).
    const bedingung = !alt ? { onlyIfNew: true } : (etag ? { onlyIfMatch: etag } : null);
    const neu = { at: Date.now() };
    const r2 = bedingung ? await os.setJSON(key, neu, bedingung) : await os.setJSON(key, neu);
    return r2 && r2.modified === false ? 'besetzt' : 'gehalten';
  } catch (e) {
    console.error('Bestätigungssperre:', e && e.message);
    return 'ohne';
  }
}
async function sperreLoesen(key) {
  try { await blobStore('orders').delete(key); } catch (e) { console.error('Bestätigungssperre lösen:', e && e.message); }
}

// Ein anderer Lauf bestätigt diese Bestellung gerade. Die Abholnummer ist je
// Referenz fest (lib/abholnummer.js), so zeigt auch dieser Aufrufer die
// richtige Nummer auf der Erfolgsseite. Status 202: ein Zwischenstand, kein
// Ergebnis. Die Idempotenz-Hülle merkt ihn nicht, ein späterer Versuch mit
// demselben Schlüssel bekommt den echten Stand (meist die Doppelt-Antwort).
async function laeuftSchonAntwort(order, type) {
  try {
    const k = 'o:' + String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
    const rec = await blobStore('orders').get(k, { type: 'json' });
    if (rec && rec.status === 'completed') return doppeltAntwort(rec, type);
  } catch (e) {}
  let abholnr = null;
  try {
    const vergabe = await vergebeAbholnr(order.reference, abholTagFuer(order));
    if (Number.isInteger(vergabe.nr)) abholnr = vergabe.nr;
  } catch (e) { console.error('Abholnummer:', e && e.message); }
  return json(202, { sent: 0, duplicate: true, laeuft: true, type, abholnr });
}

/* Wiederholung einer Firmenbestellung (Aufgabe 4, I2). Der Firmencheck steht
   vor der Sperre je Referenz. Hat die Idempotenz-Hülle für den Wiederholungs-
   versuch nichts gemerkt (erster Versuch 5xx, Läuft-Merker älter als 60 s),
   bekäme der Kunde sonst 403 firma/limit für eine Bestellung, die schon steht.
   Der Browser wertet 403 als endgültig, und der Kunde bezahlt anders: doppelt.
   Steht die Bestellung (o:<referenz> completed): Doppelt-Antwort. Bestätigt
   sie gerade ein anderer Lauf (Sperre ol:<referenz> jünger als 30 s):
   202 „läuft“. Sonst null, dann greift der Firmencheck wie bisher. Eine alte
   Sperre ohne fertigen Datensatz stammt von einem abgebrochenen Lauf; dort
   und bei einem offenen SumUp-Datensatz bleibt der Check, damit nie eine
   Bestellung ohne Prüfung auf die Firma geht. */
async function firmaSchonAngenommen(order, type) {
  const ref = String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
  try {
    const os = blobStore('orders');
    const rec = await os.get('o:' + ref, { type: 'json' });
    if (rec && rec.status === 'completed') return doppeltAntwort(rec, type);
    const sperre = await os.get('ol:' + ref, { type: 'json' });
    if (sperre && Date.now() - (Number(sperre.at) || 0) < BESTAETIGUNG_SPERRE_MS) return laeuftSchonAntwort(order, type);
  } catch (e) {
    console.error('Firmenbestellung schon angenommen?', e && e.message);
  }
  return null;
}

// Idempotenz-Hülle siehe Dateiende (lib/idempotenz.js)
const mailHandler = async (event, context) => {
  // Start des exportierten Handlers für die Versandfrist (W1); ohne Hülle jetzt
  const t0 = (event && typeof event === 'object' && HANDLER_START.get(event)) || Date.now();
  // Grundschutz: Anfragen je Absender und Größe begrenzen (lib/bremse.js)
  const bremseHalt = await schutz(event, { name: 'mail', max: 20, maxKB: 96 });
  if (bremseHalt) return bremseHalt;
  const apiKey      = process.env.BREVO_API_KEY || '';
  const senderEmail = process.env.BREVO_SENDER_EMAIL || '';
  const senderName  = process.env.BREVO_SENDER_NAME || 'Grilln Chill';
  const ownerEmail  = process.env.OWNER_EMAIL || '';
  const statusSecret = process.env.STATUS_UPDATE_SECRET || '';
  const siteUrl     = process.env.URL || 'https://grillnchill-foodtruck.de';

  // CORS Preflight
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key',
    }, body: '' };
  }

  // GET: Früher eine öffentliche Statusseite mit Inhaber- und Absenderadresse.
  // Die gehört nicht ins Netz; die Einstellungen stehen in Netlify.
  if (event.httpMethod === 'GET') {
    return json(200, { ok: true });
  }

  // POST: E-Mail versenden
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  if (!apiKey || !senderEmail || !ownerEmail || !statusSecret) {
    return json(500, {
      error: 'E-Mail-Backend nicht konfiguriert',
      hint: 'Bitte BREVO_API_KEY, BREVO_SENDER_EMAIL, OWNER_EMAIL und STATUS_UPDATE_SECRET in Netlify setzen.',
    });
  }

  let input;
  try {
    input = saeubern(JSON.parse(event.body || '{}'), { maxText: 4000 });
  } catch (e) {
    return json(400, { error: 'Invalid JSON' });
  }

  const { type } = input;
  if (!type) {
    return json(400, { error: 'Missing type' });
  }
  // Gutschein- und Status-Mails löst nur der eigene Server aus (SumUp-Webhook,
  // Admin-Aktionen, Statuslinks, Inhabermail mit Status-Knöpfen). Von außen ließen sich sonst echt aussehende
  // Grill'n-Chill-Mails mit erfundenem Inhalt an jede Adresse schicken.
  if ((type === 'giftcard' || type === 'status_update' || type === 'intern_bestaetigung' || type === 'owner_notification') && !istIntern(event)) {
    return json(403, { error: 'forbidden' });
  }

  // Catering-Anfrage hat andere Struktur als Bestellungen
  if (type === 'catering_request') {
    const c = input.catering;
    if (!c || !c.email || !c.name) {
      return json(400, { error: 'Missing catering fields', hint: 'catering.name und catering.email sind Pflicht' });
    }
    // Je E-Mail und Notbremse über alle Absender (lib/bremse.js, GRENZEN.catering)
    const cateringHalt = await grenzen(event, 'catering', { mail: c.email });
    if (cateringHalt) return cateringHalt;

    // Cloudflare Turnstile serverseitig verifizieren (nur wenn TURNSTILE_SECRET gesetzt)
    const turnstileSecret = process.env.TURNSTILE_SECRET || '';
    if (turnstileSecret) {
      const token = input.turnstileToken || '';
      if (!token) {
        return json(400, { error: 'Bot-Verifizierung fehlt', hint: 'Turnstile-Token nicht übermittelt' });
      }
      try {
        const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: turnstileSecret, response: token }),
        });
        const verifyData = await verifyRes.json().catch(() => null);
        if (!verifyData || !verifyData.success) {
          return json(403, { error: 'Bot-Verifizierung fehlgeschlagen', hint: 'Turnstile-Check nicht bestanden' });
        }
      } catch (err) {
        { console.error('Turnstile:', err.message); return json(502, { error: 'Turnstile-Verifizierung fehlgeschlagen' }); }
      }
    }

    // Sicherheitsnetz: Anfrage IMMER zuerst in Netlify Blobs ablegen (Store "catering"),
    // damit sie auch bei E-Mail-Problemen im Admin-Panel (Tab "Catering") auffindbar bleibt.
    let cateringKey = null;
    try {
      const cs = blobStore('catering');
      cateringKey = 'c:' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
      await cs.setJSON(cateringKey, {
        name: c.name, email: c.email, phone: c.phone || '', date: c.date || '',
        guests: c.guests || '', location: c.location || '', package: c.package || '',
        contactPref: c.contactPref || '', msg: c.msg || '',
        receivedAt: new Date().toISOString(), emailSent: false, done: false,
      });
    } catch (e) { cateringKey = null; /* Blob-Fehler blockiert die Anfrage nicht */ }

    let mailError = null;
    try {
      const ownerMail = buildCateringEmail(c);
      const customerMail = buildCateringConfirmationEmail(c);
      await Promise.all([
        sendViaBreve(apiKey, senderEmail, senderName,
          { email: ownerEmail, name: 'Grilln Chill' }, ownerMail.subject, ownerMail.html),
        sendViaBreve(apiKey, senderEmail, senderName,
          { email: c.email, name: c.name }, customerMail.subject, customerMail.html),
      ]);
    } catch (err) { mailError = err; }

    if (!mailError && cateringKey) {
      try {
        const cs = blobStore('catering');
        const rec = await cs.get(cateringKey, { type: 'json' });
        if (rec) { rec.emailSent = true; await cs.setJSON(cateringKey, rec); }
      } catch (e) { /* Statusflag ist nice-to-have */ }
    }

    if (!mailError) return json(200, { sent: 2, type, stored: !!cateringKey });
    // Mail fehlgeschlagen, aber gespeichert → Anfrage ist angekommen, Besucher bekommt Erfolg
    if (cateringKey) return json(200, { sent: 0, type, stored: true });
    { console.error('Catering-Mail:', mailError.message); return json(502, { error: 'Catering-Mail fehlgeschlagen' }); }
  }

    // Type: Geschenkgutschein nach Online-Kauf – Code an den Käufer + Telegram an den Betreiber
    if (type === 'giftcard') {
    try {
      const gift = input.gift || {};
      if (!gift.email || !gift.code) return json(400, { error: 'missing_gift_data' });
      const amountStr = formatPrice(gift.amount || 0);
      const validStr = gift.validUntil ? gift.validUntil.split('-').reverse().join('.') : '';
      const hello = gift.buyerName ? esc(gift.buyerName) : 'Burger-Fan';
      const forLine = gift.recipientName
        ? `<p style="margin:0 0 6px;color:#555;">Für: <strong>${esc(gift.recipientName)}</strong></p>`
        : '';
      const html = `
  <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;background:#0F0D0A;border-radius:14px;overflow:hidden;">
    <div style="background:#CC4715;padding:22px 28px;">
      <div style="font-size:20px;font-weight:800;color:#fff;">GRILL'N CHILL</div>
      <div style="font-size:12px;color:#FFD9C4;letter-spacing:1px;">DEIN GESCHENKGUTSCHEIN</div>
    </div>
    <div style="padding:28px;background:#fff;">
      <p style="margin:0 0 14px;color:#333;">Hey ${hello}, danke für deinen Kauf! Hier ist dein Gutschein:</p>
      <div style="border:2px dashed #CC4715;border-radius:12px;padding:22px;text-align:center;margin:0 0 16px;background:#FFF8F4;">
        <div style="font-size:13px;color:#996;letter-spacing:1px;margin-bottom:6px;">GUTSCHEIN-CODE</div>
        <div style="font-size:30px;font-weight:800;letter-spacing:3px;color:#CC4715;font-family:Consolas,Menlo,monospace;">${esc(gift.code)}</div>
        <div style="font-size:22px;font-weight:800;color:#333;margin-top:8px;">${amountStr}</div>
        ${forLine}
      </div>
      <p style="margin:0 0 8px;color:#333;font-weight:700;">So wird er eingelöst:</p>
      <ol style="margin:0 0 16px;padding-left:20px;color:#555;font-size:14px;line-height:1.7;">
        <li>Auf <a href="${siteUrl}" style="color:#CC4715;">grillnchill-foodtruck.de</a> Lieblingsburger in den Warenkorb legen</li>
        <li>Im Warenkorb den Code <strong>${esc(gift.code)}</strong> ins Gutschein-Feld eintippen</li>
        <li>Abholen oder liefern lassen – fertig!</li>
      </ol>
      <p style="margin:0;color:#888;font-size:12px;line-height:1.6;">
        Einlösbar online ab einem Bestellwert von ${amountStr} · einmalig gültig · keine Barauszahlung
        ${validStr ? `· gültig bis ${validStr}` : ''} · Kauf-Referenz: ${esc(gift.reference || '')}
      </p>
    </div>
    <div style="padding:14px 28px;background:#0F0D0A;color:#8F8471;font-size:11px;">
      Grill'n Chill Yildiz und Öztas GbR · Gütersloher Straße 122, 33649 Bielefeld
    </div>
  </div>`;
      await sendViaBreve(apiKey, senderEmail, senderName,
        { email: gift.email, name: gift.buyerName || '' },
        `Dein Grill'n Chill Geschenkgutschein über ${amountStr}`,
        html);
      // Betreiber-Info via Telegram (best effort)
      try {
        const token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID;
        if (token && chatId) {
          await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: chatId, parse_mode: 'HTML',
              text: `\u{1F381} <b>GUTSCHEIN VERKAUFT</b>\n${amountStr} \u00b7 Code ${gift.code}\nK\u00e4ufer: ${String(gift.buyerName || '').replace(/[<>]/g,'') || '-'} (${gift.email})${gift.recipientName ? '\nF\u00fcr: ' + String(gift.recipientName).replace(/[<>]/g,'') : ''}` }),
          });
        }
      } catch (e) {}
      return json(200, { sent: 1, type });
    } catch (err) {
      { console.error('Gutschein-Mail:', err.message); return json(502, { error: 'Gutschein-Mail fehlgeschlagen' }); }
    }
  }

  let order = input.order;
  if (!order || !order.email || !order.reference) {
    return json(400, { error: 'Missing required fields', hint: 'order.email und order.reference sind Pflicht' });
  }
  // Diese Felder setzt nur der Server (Truck-Kasse, Zahlungsstand, Karte,
  // Kassieren im Admin, Preisprüfung). Von außen verworfen, bevor irgendetwas
  // sie liest. zahlart/bezahlt kommen nur aus bestellung-intern.js (intern).
  if (!istIntern(event)) {
    delete order.paidWith; delete order.paymentPending; delete order.card;
    delete order.zahlart; delete order.bezahlt; delete order.preisUngeprueft;
  }
  // Je E-Mail, je Telefon und Notbremse über alle Absender (lib/bremse.js,
  // GRENZEN.bestellung). Interne Aufrufe (SumUp-Webhook, Abgleich) zählen nicht.
  if (type === 'order_confirmation' || type === 'owner_notification') {
    const bestellHalt = await grenzen(event, 'bestellung', { mail: order.email, tel: order.phone });
    if (bestellHalt) return bestellHalt;
  }

  /* „Online bezahlt“ von außen nur mit echter Zahlung. Der Browser meldet sich
     nach der Rückkehr von SumUp; geglaubt wird ihm nichts: Es braucht den
     Kassen-Datensatz aus sumup-checkout.js und eine bei SumUp bestätigte
     Zahlung für genau diese Referenz. Dann gilt die gespeicherte Bestellung,
     nicht die aus dem Browser (sonst ließe sich nach einer kleinen Zahlung
     eine größere bestätigen). Webhook und Abgleich rufen intern auf und haben
     selbst bei SumUp nachgesehen. Testbestellungen nur mit gültigem Code.
     Steht vor Preisprüfung, Abholnummer, Bestand, Rechnung und jeder Mail. */
  // Bei SumUp bestätigt: zählt für Treue und Umsatz wie Webhook und Abgleich
  let zahlungBestaetigt = false;
  if (type === 'order_confirmation' && !istIntern(event) && order.payment === 'sumup'
      && !(order.isTest && istTestCode(order.testCode))) {
    const ref = String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
    let rec;
    try {
      rec = await blobStore('orders').get('o:' + ref, { type: 'json' });
    } catch (e) {
      console.error('Zahlungsprüfung:', e && e.message);
      return json(503, { error: 'pruefung' });
    }
    if (!rec || !rec.checkoutId || !rec.order || typeof rec.order !== 'object') {
      return json(402, { error: 'not_paid' });
    }
    // Erledigt oder erstattet: nie ein zweites Mal bestätigen (wie sumup-webhook.js)
    if (rec.status === 'completed' || rec.status === 'refunded') return doppeltAntwort(rec, type);
    const zahlung = await sumupZahlung(rec.checkoutId);
    if (!zahlung) return json(503, { error: 'pruefung' });
    // Nur PAID für genau diese Referenz. Steht der Datensatz auf storniert oder
    // abgebrochen, zählt trotzdem die echte Zahlung (wie sumup-webhook.js).
    if (zahlung.status !== 'PAID' || zahlung.referenz !== ref) return json(402, { error: 'not_paid' });
    order = rec.order;
    order.reference = ref;
    zahlungBestaetigt = true;
    if (!order.email) {
      return json(400, { error: 'Missing required fields', hint: 'order.email und order.reference sind Pflicht' });
    }
  }

  // Referenz, Mengen, Stammkunden-Zähler und Aktionscode prüfen (alle Bestell-Typen)
  if (!bestellungNormalisieren(order)) return json(400, { error: 'reference' });

  /* Betrag serverseitig nachrechnen, BEVOR daraus Ticket, Mail, Archiv,
     Rechnung und Treuegutschrift entstehen.
     Notwendig, weil Bar-/EC-Bestellungen gar nicht über sumup-checkout
     laufen: Für sie ist das hier die einzige Stelle, an der der Preis
     überhaupt geprüft wird – ein manipulierter Betrag stünde sonst direkt
     auf dem Ticket, das am Truck abkassiert wird. Bei Online-Zahlungen hat
     sumup-checkout schon korrigiert; dann findet der zweite Lauf nichts mehr.
     Bricht nie ab – siehe lib/preisberechnung.js. */
  // Firmen-Mittag: Rabatte, Stempelkarte und Trinkgeld raus, BEVOR nachgerechnet wird
  firmen.fuerBestellungVorbereiten(order);
  let treueFreigabe = null;
  if (type === 'order_confirmation' || type === 'owner_notification') {
    // Kennzeichen setzt nur dieser Lauf (auch eine gespeicherte Bestellung
    // aus dem Kassen-Datensatz bringt keins mit)
    delete order.preisUngeprueft;
    const preis = await pruefeUndKorrigiere(order);
    treueFreigabe = (preis && preis.treueFreigabe) || null;
    // Preis nicht nachrechenbar (z. B. ohne cartSnapshot): sumup-checkout hat
    // dann den Betrag aus dem Browser belastet. Inhabermail und Telegram
    // zeigen einen Hinweis. Eine gültige Testbestellung gilt als geprüft.
    if (preis && preis.sicher === false && !preis.test) order.preisUngeprueft = true;
  }
  // Auf Firmenrechnung nur mit gültigem Code, aktiver Firma, passender
  // E-Mail-Domain und genug Monatslimit. Im Zweifel ablehnen: Der Gast kann
  // dann normal bezahlen, Kubi gibt keinen Kredit ohne Deckung.
  if (order.payment === 'firma') {
    if (type !== 'order_confirmation') return json(400, { error: 'firma', grund: 'pruefung' });
    // Wiederholung einer Bestellung, die schon steht oder gerade bestätigt wird
    const schon = await firmaSchonAngenommen(order, type);
    if (schon) return schon;
    let freigabe;
    try { freigabe = await firmen.bestellungFreigeben(order); } catch (e) {
      console.error('Firmenprüfung:', e.message);
      freigabe = { ok: false, grund: 'stoerung' };
    }
    if (!freigabe.ok) {
      return json(403, { error: 'firma', grund: freigabe.grund, rest: freigabe.grund === 'limit' ? freigabe.rest : undefined });
    }
  }

  try {
    // Type 1: Bestellbestätigung an Kunde + Notification an Pasquale
    if (type === 'order_confirmation') {
      // Sperre je Bestellung (ol:<referenz>): Webhook, Rückkehr des Kunden und
      // Abgleich können gleichzeitig ankommen und sehen dann alle noch "pending".
      // Nur wer die Sperre hält, verschickt Mails, Telegram und Rechnung.
      const sperrKey = 'ol:' + String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
      const sperre = await bestaetigungSperren(sperrKey);
      if (sperre === 'besetzt') return laeuftSchonAntwort(order, type);
      // true, sobald die Bestellung steht: dann bleibt die Sperre liegen
      let erledigt = false;
      try {
        // Zweite Schranke: Webhook, Kunden-Rückkehr und 5-Min-Abgleich können sich
        // überlappen – benachrichtigt wird pro Bestellung genau EINMAL. Greift
        // auch, wenn der Speicher keine Sperre setzen konnte.
        try {
          if (order.reference) {
            const k = 'o:' + String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60);
            const existing = await blobStore('orders').get(k, { type: 'json' });
            if (existing && existing.status === 'completed') {
              erledigt = true;
              return doppeltAntwort(existing, type);
            }
          }
        } catch (e) {}

        // Abholnummer des Tages. Was der Browser hier mitschickt, zählt nicht:
        // vergeben wird nur auf dem Server. Gleiche Bestellnummer = gleiche
        // Nummer (Webhook, Rückkehr, Abgleich). Klemmt der Zähler, geht die
        // Bestellung ohne Nummer durch.
        delete order.abholnr; delete order.abholTag; delete order.quelle;
        if (order.reference) {
          try {
            const vergabe = await vergebeAbholnr(order.reference, abholTagFuer(order));
            order.abholnr = vergabe.nr;
            order.abholTag = vergabe.tag;
          } catch (e) { console.error('Abholnummer:', e && e.message); }
        }
        order.quelle = 'online';

        // Bestand: Buns und Patties abziehen, einmal je Bestellung (lib/bestand.js).
        // Klemmt der Speicher, geht die Bestellung trotzdem durch.
        if (order.reference && order.cartSnapshot && !order.isTest) {
          try { await require('./lib/bestand').abziehen(order.reference, order.cartSnapshot, order.abholTag); }
          catch (e) { console.error('Bestand:', e && e.message); }
        }

        // Firmenkunden bekommen eine Rechnung. Die Nummer wird hier vergeben –
        // nach der Doppelt-Prüfung oben, also genau einmal je Bestellung.
        if (order.company) {
          try {
            // Hat diese Bestellung schon eine Nummer? Scheitert der Mailversand,
            // löst der Lauf die Sperre ol: wieder, und orders-reconcile ruft
            // fuenf Minuten spaeter erneut auf – ohne diese Zuordnung bekaeme
            // derselbe Kauf eine ZWEITE Rechnungsnummer, und der Umsatz stuende
            // doppelt in der Liste (§ 14c UStG: ausgewiesene Steuer wird geschuldet).
            const refKey = order.reference
              ? 'ref:' + String(order.reference).replace(/[^A-Za-z0-9-]/g, '').slice(0, 60)
              : null;
            let bekannt = null;
            if (refKey) {
              try { bekannt = await blobStore('invoices').get(refKey, { type: 'json' }); } catch (e) {}
            }
            order.invoiceNo = (bekannt && bekannt.invoiceNo) || await nextInvoiceNo();
            if (refKey && !bekannt) {
              try {
                // Nur anlegen, nie überschreiben. Laufen doch zwei Bestätigungen
                // gleichzeitig (Speicher konnte die Sperre nicht setzen), gilt die
                // Nummer des schnelleren Laufs. Die eben gezogene bleibt als
                // Platzhalter liegen: eine Lücke im Nummernkreis, keine zweite Rechnung.
                const zuordnung = await blobStore('invoices').setJSON(refKey, { invoiceNo: order.invoiceNo }, { onlyIfNew: true });
                if (zuordnung && zuordnung.modified === false) {
                  const schneller = await blobStore('invoices').get(refKey, { type: 'json' });
                  if (schneller && schneller.invoiceNo) order.invoiceNo = schneller.invoiceNo;
                }
              } catch (e) { console.error('Rechnungszuordnung ablegen fehlgeschlagen:', e); }
            }
            order.invoiceDate = deDate();
            order.serviceDate = deDate();
            // Ablegen fürs Admin-Tool. Rechnungen sind aufbewahrungspflichtig
            // (§ 147 AO, 8 Jahre) – deshalb kein automatisches Löschen wie bei
            // den Bestelldaten nach 90 Tagen.
            try {
              await blobStore('invoices').setJSON('inv:' + order.invoiceNo, {
                invoiceNo: order.invoiceNo,
                invoiceDate: order.invoiceDate,
                serviceDate: order.serviceDate,
                reference: order.reference || null,
                company: order.company,
                invoiceAddress: order.invoiceAddress || null,
                name: order.name || null,
                email: order.email || null,
                items: order.items || [],
                vat: order.vat || [],
                // Fuer das spaetere Neuerzeugen des PDFs (ZIP-Export) muss der
                // Datensatz ALLES enthalten, was die Rechnung zeigt – sonst
                // fehlen Zwischensumme, Rabatt und Gutscheincode.
                subtotal: order.subtotal ?? null,
                discount: order.discount || 0,
                dealDiscount: order.dealDiscount || 0,
                loyaltyDiscount: order.loyaltyDiscount || 0,
                loyaltyType: order.loyaltyType || null,
                deliveryFee: order.deliveryFee || 0,
                promo: order.promo || null,
                voucherCode: order.voucherCode || null,
                card: order.card || null,
                total: order.total,
                tip: order.tip || 0,
                payment: order.payment || null,
                mode: order.mode || null,
                createdAt: new Date().toISOString(),
              });
            } catch (e) { console.error('Rechnung ablegen fehlgeschlagen:', e); }
          } catch (e) {
            // Ohne Nummer keine Rechnung – die Bestätigung geht trotzdem raus,
            // damit eine Störung im Zähler nie die Bestellung blockiert.
            order.invoiceNo = null;
            console.error('Rechnungsnummer fehlgeschlagen:', e);
          }
        }

        // Firmenkunden bekommen die Rechnung zusaetzlich als Datei: das PDF zum
        // Ablegen, die XRechnung fuer die Buchhaltung.
        let anhaenge = [];
        if (order.company && order.invoiceNo) {
          try {
            const pdf = await buildInvoicePdf(order);
            anhaenge.push({ name: `Rechnung-${order.invoiceNo}.pdf`, content: pdf.toString('base64') });
            const xml = buildInvoiceXml(order);
            anhaenge.push({ name: `Rechnung-${order.invoiceNo}.xml`,
                            content: Buffer.from(xml, 'utf8').toString('base64') });
          } catch (e) {
            // Ohne Anhang geht die Bestaetigung trotzdem raus – die Rechnung
            // steht ja auch im Mailtext.
            console.error('Rechnungsanhang fehlgeschlagen:', e);
            anhaenge = [];
          }
        }

        const customerMail = buildOrderConfirmationEmail(order);
        const ownerMail = buildOwnerNotificationEmail(order, siteUrl);

        // Je Aufruf eine Frist aus der Restzeit (W1), alle drei gleichzeitig.
        // allSettled: Scheitert ein Kanal oder läuft seine Frist ab, laufen die
        // anderen trotzdem zu Ende, bevor die Function antwortet. Die Antwort
        // bleibt wie bisher: Scheitert eine der beiden Mails, gibt es 502.
        // Telegram wirft nie (Fehler schluckt sendTelegram).
        const frist = versandFrist(t0, context);
        const versand = await Promise.allSettled([
          // Kunde und Inhaber bekommen dieselben Rechnungsdateien
          sendViaBreve(apiKey, senderEmail, senderName,
            { email: order.email, name: order.name }, customerMail.subject, customerMail.html, anhaenge, frist),
          sendViaBreve(apiKey, senderEmail, senderName,
            { email: ownerEmail, name: 'Grilln Chill' }, ownerMail.subject, ownerMail.html, anhaenge, frist),
          sendTelegram(order, frist),
        ]);
        const gescheitert = versand.find((v) => v.status === 'rejected');
        if (gescheitert) throw gescheitert.reason;

        // S1/S4: Treue-/Umsatz-/Referral-Gutschrift nur für verifizierte Bestellungen.
        //  - INTERNAL_HOOK_SECRET NICHT gesetzt  -> Schutz inaktiv, altes Verhalten (nichts bricht beim Deploy).
        //  - INTERNAL_HOOK_SECRET gesetzt        -> Gutschrift nur, wenn der Aufrufer (SumUp-Webhook /
        //    orders-reconcile, beide nach echtem PAID) dasselbe Secret mitschickt.
        //  - Aufruf aus dem Browser nach bei SumUp bestätigter Zahlung (zahlungBestaetigt) zählt ebenso.
        //  - LOYALTY_TRUST_CASH=true (optional)  -> auch Bar/EC-Bestellungen (payment!=='sumup') gutschreiben
        //    (bewusst weniger streng; nur setzen, wenn Bar-Treue ohne Truck-Scan gewünscht ist).
        const INTERNAL_SECRET = process.env.INTERNAL_HOOK_SECRET || '';
        const enforceHook = INTERNAL_SECRET.length > 0;
        const trustCash = String(process.env.LOYALTY_TRUST_CASH || '').toLowerCase() === 'true';
        const verified = !enforceHook
          || (typeof input.internalSecret === 'string' && input.internalSecret === INTERNAL_SECRET)
          || (trustCash && order && order.payment && order.payment !== 'sumup')
          // Rückkehr des Kunden vor dem Webhook: Zahlung oben direkt bei SumUp
          // bestätigt (PAID für genau diese Referenz). Sonst ginge die Gutschrift
          // verloren, weil Webhook und Abgleich danach nur noch "duplicate" sehen.
          || zahlungBestaetigt;

        await afterOrderHooks(order, verified, treueFreigabe);

        // Firmen-Mittag: für Monatslimit und Sammelrechnung vermerken
        if (order.firma) {
          try { await firmen.bestellungVermerken(order); } catch (e) {
            console.error('Firmenbestellung vermerken:', e.message);
            await telegram('Firmenbestellung #' + order.reference + ' (' + (order.firmaName || order.firma)
              + ') fehlt in der Monatsrechnung. Im Admin unter Firmen auf Abgleich tippen.');
          }
        }

        erledigt = true;
        return json(200, { sent: 2, type, statusUrl: order.reference ? statusPageUrl(order.reference) : null,
          abholnr: Number.isInteger(order.abholnr) ? order.abholnr : null });
      } finally {
        // Nicht bis "completed" gekommen (Ausnahme, z. B. Mailversand gescheitert,
        // daraus wird unten 502): Sperre lösen, damit Webhook oder Abgleich sofort
        // neu versuchen können
        if (sperre === 'gehalten' && !erledigt) await sperreLoesen(sperrKey);
      }
    }

    // Type 1c: Bestätigung einer Telefon-/Truck-Bestellung (bestellung-intern.js).
    // Nur intern aufrufbar (siehe oben), keine Inhaber-Mail, kein Telegram, kein Archiv:
    // den Datensatz hat bestellung-intern schon angelegt.
    if (type === 'intern_bestaetigung') {
      const customerMail = buildOrderConfirmationEmail(order);
      await sendViaBreve(apiKey, senderEmail, senderName,
        { email: order.email, name: order.name }, customerMail.subject, customerMail.html);
      return json(200, { sent: 1, type });
    }

    // Type 1b: Nur Owner-Benachrichtigung (z. B. sofort bei Online-Zahlung, vor SumUp)
    if (type === 'owner_notification') {
      delete order.abholnr;   // vergibt nur order_confirmation
      const ownerMail = buildOwnerNotificationEmail(order, siteUrl);
      await sendViaBreve(apiKey, senderEmail, senderName,
        { email: ownerEmail, name: 'Grilln Chill' }, ownerMail.subject, ownerMail.html);
      return json(200, { sent: 1, type, statusUrl: order.reference ? statusPageUrl(order.reference) : null });
    }

    // Type 2: Status-Update an Kunde
    if (type === 'status_update') {
      const { status } = input;
      if (!status) return json(400, { error: 'Missing status' });

      const mail = buildStatusUpdateEmail(order, status);
      await sendViaBreve(apiKey, senderEmail, senderName,
        { email: order.email, name: order.name }, mail.subject, mail.html);

      return json(200, { sent: 1, type, status });
    }

    return json(400, { error: 'Unknown type', hint: 'type must be order_confirmation or status_update' });
  } catch (err) {
    { console.error('E-Mail-Versand:', err.message); return json(502, { error: 'E-Mail-Versand fehlgeschlagen' }); }
  }
};

// Bestellbestätigung, Benachrichtigung und Catering-Anfrage nur einmal, auch
// wenn der Browser dieselbe Anfrage zweimal schickt (Idempotency-Key)
const { mitIdempotenz } = require('./lib/idempotenz');
const mitHuelle = mitIdempotenz(mailHandler, {
  bereich: 'mail',
  // Das Turnstile-Token ist je Versuch neu und gehört nicht zum Inhalt
  fingerabdruck: (body) => { const o = JSON.parse(body || '{}'); delete o.turnstileToken; return JSON.stringify(o); },
});
// Startzeit vor der Idempotenz-Hülle festhalten: Auch ihre Speicherzugriffe
// zählen zur Laufzeit der Function (Versandfrist, W1)
exports.handler = async (event, context) => {
  if (event && typeof event === 'object') HANDLER_START.set(event, Date.now());
  return mitHuelle(event, context);
};
exports.VERSAND_ZEIT = VERSAND_ZEIT;   // nur für Tests (werkzeug/geld-sperre-test.js)
