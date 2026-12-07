/**
 * ============================================================
 *  GRILL'N CHILL – Status-Update Handler (Netlify Function)
 * ============================================================
 *
 *  Diese Funktion wird über die Buttons in Pasquales
 *  Owner-Notification-Mail aufgerufen.
 *
 *  Aufruf-URL:
 *  /status-update?ref=GNC-123&status=on_the_way&token=...
 *
 *  → Sendet die Status-Update-Mail an den Kunden
 *  → Zeigt Pasquale eine Bestätigungsseite
 *
 *  Schutz:
 *  - Der `token` gilt nur für genau diese Bestellung und diesen Status
 *    (HMAC über Referenz und Status, lib/statuslink.js). Das rohe
 *    STATUS_UPDATE_SECRET steht in keinem Link.
 *  - Die Bestelldaten kommen nicht aus der URL, sondern aus dem
 *    Speicher (Store "orders", Schlüssel o:<ref>).
 *  - Jeder eingesetzte Wert wird escapt, die Seite hat eine strenge
 *    Content-Security-Policy (Netlify-_headers gelten nicht für
 *    Function-Antworten).
 * ============================================================
 */

const { getStore } = require('@netlify/blobs');
const { schutz, internHeader } = require('./lib/bremse');
const { pruefeStatusToken } = require('./lib/statuslink');

const VALID_STATUSES = ['preparing', 'on_the_way', 'ready_for_pickup', 'delivered'];

const STATUS_LABELS = {
  preparing:        { emoji: '👨‍🍳', name: 'In Zubereitung' },
  on_the_way:       { emoji: '🛵', name: 'Unterwegs' },
  ready_for_pickup: { emoji: '✅', name: 'Abholbereit' },
  delivered:        { emoji: '🎉', name: 'Geliefert' },
};

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function blobStore(name) {
  const opts = { name, consistency: 'strong' };
  if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opts.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
    opts.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opts);
}

// Der Titel wird hier escapt, die Meldung nicht: Aufrufer escapen jeden Wert in der Meldung selbst.
function htmlPage(title, message, color = '#6DBE45') {
  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
    body: `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Grilln Chill</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,Arial,sans-serif;background:#0A0A0A;color:#F5E9D0;margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;line-height:1.6}
  .box{max-width:500px;width:100%;background:#141414;border:1px solid #2A2520;border-radius:14px;padding:40px 30px;text-align:center;box-shadow:0 8px 32px rgba(0,0,0,0.4)}
  h1{margin:0 0 16px;color:${color};font-size:24px}
  p{margin:8px 0;color:#ccc}
  small{color:#888;font-size:13px}
  .icon{font-size:64px;margin-bottom:14px}
  a{color:#E85A24;text-decoration:none;font-weight:600}
</style></head><body>
<div class="box">
  ${message}
</div>
</body></html>`,
  };
}

function fehlerSeite(titel, text, klein) {
  return htmlPage(titel,
    `<div class="icon">⚠️</div>
     <h1 style="color:#E04848">${esc(titel)}</h1>
     <p>${esc(text)}</p>${klein ? `\n     <p><small>${esc(klein)}</small></p>` : ''}`,
    '#E04848');
}

exports.handler = async (event) => {
  // Grundschutz: Anfragen je Absender und Größe begrenzen (lib/bremse.js)
  const bremseHalt = await schutz(event, { name: 'statuslink', max: 60, maxKB: 8 });
  if (bremseHalt) return bremseHalt;
  const siteUrl = process.env.URL || 'https://grillnchill-foodtruck.de';

  const params = event.queryStringParameters || {};
  const ref = typeof params.ref === 'string' ? params.ref : '';
  const status = typeof params.status === 'string' ? params.status : '';
  const token = typeof params.token === 'string' ? params.token : '';

  const verweigert = () => htmlPage('Zugriff verweigert',
    `<div class="icon">🔒</div>
     <h1 style="color:#E04848">Zugriff verweigert</h1>
     <p>Der Sicherheits-Token ist ungültig oder fehlt.</p>
     <small>Dieser Link wurde aus einer E-Mail an den Inhaber generiert.</small>`,
    '#E04848');

  // Format der Referenz, dann Status, dann Token (gilt nur für genau diese
  // Referenz und genau diesen Status)
  if (!/^[A-Za-z0-9-]{1,60}$/.test(ref)) return verweigert();
  if (!VALID_STATUSES.includes(status)) {
    return fehlerSeite('Ungültiger Status', 'Dieser Status wird nicht unterstützt.');
  }
  if (!pruefeStatusToken(ref, status, token)) return verweigert();

  // Bestelldaten aus dem Speicher, nie aus der URL
  let satz = null;
  try {
    satz = await blobStore('orders').get('o:' + ref, { type: 'json' });
  } catch (e) {
    console.error('status-update: Speicher nicht lesbar:', e && e.message);
    return fehlerSeite('Bestellung konnte nicht geladen werden', 'Bitte gleich noch einmal tippen.', 'Es wurde nichts gesendet.');
  }
  const order = satz && satz.order;
  if (!order || typeof order !== 'object') {
    return fehlerSeite('Bestellung nicht gefunden', 'Zu dieser Referenz gibt es keine gespeicherte Bestellung.', 'Es wurde nichts gesendet.');
  }

  // Status-Mail an Kunde senden (ruft die andere Function intern auf)
  try {
    const sendResponse = await fetch(`${siteUrl}/.netlify/functions/send-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...internHeader() },
      body: JSON.stringify({
        type: 'status_update',
        status,
        order: {
          reference: ref,
          name: order.name,
          email: order.email,
          mode: order.mode,
          total: order.total,
          abholnr: Number.isInteger(order.abholnr) ? order.abholnr : (Number.isInteger(satz.abholnr) ? satz.abholnr : undefined),
          ankunft: order.ankunft,
        },
      }),
    });

    if (!sendResponse.ok) {
      const errData = await sendResponse.json().catch(() => null);
      throw new Error(errData?.detail || `HTTP ${sendResponse.status}`);
    }
  } catch (err) {
    console.error('status-update: Mailversand fehlgeschlagen:', err && err.message);
    return htmlPage('E-Mail nicht gesendet',
      `<div class="icon">⚠️</div>
       <h1 style="color:#E04848">E-Mail konnte nicht gesendet werden</h1>
       <p>Der Mailversand ist fehlgeschlagen.</p>
       <p><small>Bestellung #${esc(ref)} – Status wurde NICHT aktualisiert.</small></p>
       <p style="margin-top:20px"><a href="${esc(siteUrl)}">← Zurück zur Website</a></p>`,
      '#E04848');
  }

  // Erfolgsseite
  // Brücke zur Live-Statusseite: Seite + Push mitziehen (fire-and-forget)
  try {
    const siteUrl = (process.env.SITE_URL || 'https://grillnchill-foodtruck.de').replace(/\/$/, '');
    await fetch(siteUrl + '/.netlify/functions/order-status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...internHeader() },
      body: JSON.stringify({ action: 'set', secret: process.env.STATUS_UPDATE_SECRET || '', reference: ref, state: status }),
    }).catch(() => {});
  } catch (e) {}

  const label = STATUS_LABELS[status];
  return htmlPage(`Status aktualisiert: ${label.name}`,
    `<div class="icon">${label.emoji}</div>
     <h1>Status aktualisiert</h1>
     <p style="font-size:18px;color:#F5E9D0;margin:8px 0 20px"><strong>${esc(label.name)}</strong></p>
     <p>Bestellung <strong>#${esc(ref)}</strong> von <strong>${esc(order.name || 'Kunde')}</strong></p>
     <p><small>Eine E-Mail wurde an ${esc(order.email || 'den Kunden')} gesendet.</small></p>
     <p style="margin-top:30px;padding-top:20px;border-top:1px solid #2A2520">
       <a href="${esc(siteUrl)}">← Zurück zur Website</a>
     </p>`);
};
