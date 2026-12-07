/**
 * lib/kasse-abloesen.js – älteren SumUp-Kassenvorgang nur ablösen, wenn er
 * nicht bezahlt ist
 * ----------------------------------------------------------------------------
 * Kommt ein Kunde ohne Zahlung von SumUp zurück oder startet er eine neue
 * Kasse, wird der alte, offene Vorgang storniert. Früher geschah das, ohne
 * SumUp zu fragen. Hatte der Kunde den alten Checkout doch bezahlt (Funkloch
 * bei der Rückkehr, Bank-App, zweiter Tab), zahlte er den neuen ein zweites
 * Mal. Jetzt fragt der Server zuerst SumUp:
 *
 *   PAID              → nichts ablösen, der Aufrufer legt keine neue Kasse an
 *   PENDING           → bei SumUp deaktivieren (DELETE), dann stornieren
 *   FAILED / EXPIRED  → stornieren
 *   keine Antwort     → nichts ändern, Stand unklar
 *
 * Genutzt von sumup-checkout.js, giftcard-checkout.js und burger-pass.js.
 * sumupCheckout() nutzt auch orders-reconcile.js für die Nachprüfung.
 * ----------------------------------------------------------------------------
 */

const SUMUP_API_BASE = 'https://api.sumup.com/v0.1';
const FRIST_MS = 4000;

// Ein SumUp-Aufruf mit Frist. Wirft bei Netzfehler und Zeitüberschreitung.
async function sumupAbruf(pfad, { apiKey, methode = 'GET', fristMs = FRIST_MS }) {
  const ctrl = new AbortController();
  const uhr = setTimeout(() => ctrl.abort(), fristMs);
  try {
    const res = await fetch(SUMUP_API_BASE + pfad, {
      method: methode,
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    const daten = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, daten };
  } finally {
    clearTimeout(uhr);
  }
}

// Fragt SumUp nach einem Checkout. Liefert { status, referenz } oder null (Netz, Zeitlimit, kein 2xx).
async function sumupCheckout(checkoutId, { apiKey, fristMs = FRIST_MS } = {}) {
  if (!apiKey || !checkoutId) return null;
  try {
    const r = await sumupAbruf('/checkouts/' + encodeURIComponent(checkoutId), { apiKey, fristMs });
    if (!r.ok || !r.daten || !r.daten.status) return null;
    return { status: String(r.daten.status).toUpperCase(), referenz: String(r.daten.checkout_reference || '') };
  } catch (e) {
    return null;
  }
}

// Deaktiviert einen offenen Checkout bei SumUp. Wirft nie; true nur bei 2xx.
async function sumupDeaktivieren(checkoutId, reference, { apiKey, fristMs }) {
  try {
    const r = await sumupAbruf('/checkouts/' + encodeURIComponent(checkoutId), { apiKey, methode: 'DELETE', fristMs });
    if (!r.ok) console.error('SumUp-Kasse nicht deaktiviert:', reference, r.status);
    return r.ok;
  } catch (e) {
    console.error('SumUp-Kasse nicht deaktiviert:', reference, (e && e.message) || e);
    return false;
  }
}

/* Schreibt felder in den Datensatz, aber nur, wenn passt(rec) noch gilt und
   niemand zwischen Lesen und Schreiben etwas geändert hat (onlyIfMatch). So
   überschreibt eine Stornierung nie einen Vorgang, den der Webhook gerade
   abgeschlossen hat. Ohne getWithMetadata: frisch lesen, unbedingt schreiben.
   true = geschrieben. Speicherfehler werfen. */
async function datensatzAendern(store, key, passt, felder) {
  let rec = null, etag = null;
  if (typeof store.getWithMetadata === 'function') {
    const g = await store.getWithMetadata(key, { type: 'json' });
    if (g) { rec = g.data; etag = g.etag || null; }
  } else {
    rec = await store.get(key, { type: 'json' });
  }
  if (!rec || !passt(rec)) return false;
  Object.assign(rec, felder);
  const r = etag ? await store.setJSON(key, rec, { onlyIfMatch: etag }) : await store.setJSON(key, rec);
  return !(r && r.modified === false);
}

// Löst einen älteren, offenen Kassenvorgang ab.
// sup = { reference, checkoutId } aus dem Browser; muster = RegExp für erlaubte Referenzen (/^GNC-/, /^GNC-GC-/, /^GNC-BP-/)
// Liefert eines von:
//   { ergebnis: 'storniert' }          Datensatz war pending, SumUp meldet PENDING/FAILED/EXPIRED; jetzt cancelled
//   { ergebnis: 'bezahlt', reference } SumUp meldet PAID für genau diese Referenz; Datensatz bleibt unverändert
//   { ergebnis: 'unklar' }             SumUp nicht erreichbar (oder Speicherfehler); Datensatz bleibt unverändert
//   { ergebnis: 'nichts' }             kein passender pending-Datensatz (falsche ID, schon erledigt, ungültige Referenz)
async function kasseAbloesen(store, sup, { apiKey, muster, grund, fristMs = FRIST_MS } = {}) {
  // Sicherheit wie bisher: Referenz UND geheime Checkout-ID müssen passen, nur 'pending'
  if (!sup || typeof sup !== 'object' || typeof sup.reference !== 'string' || !muster.test(sup.reference)) return { ergebnis: 'nichts' };
  if (typeof sup.checkoutId !== 'string' || !sup.checkoutId) return { ergebnis: 'nichts' };
  const reference = sup.reference.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
  const key = 'o:' + reference;
  const passt = (rec) => rec.status === 'pending' && rec.checkoutId === sup.checkoutId;

  try {
    const alt = await store.get(key, { type: 'json' });
    if (!alt || !passt(alt)) return { ergebnis: 'nichts' };

    const co = await sumupCheckout(sup.checkoutId, { apiKey, fristMs });
    if (!co) return { ergebnis: 'unklar' };
    if (co.status === 'PAID') {
      if (co.referenz === reference) return { ergebnis: 'bezahlt', reference };
      console.error('Kasse ablösen: SumUp meldet PAID mit fremder Referenz', reference, co.referenz);
      return { ergebnis: 'unklar' };
    }

    const felder = { status: 'cancelled', cancelledAt: new Date().toISOString(), cancelReason: grund };
    if (co.status === 'PENDING') {
      // Erst bei SumUp schließen, damit die alte Kasse nicht mehr bezahlbar ist
      felder.sumupDeaktiviert = await sumupDeaktivieren(sup.checkoutId, reference, { apiKey, fristMs });
    } else if (co.status === 'FAILED' || co.status === 'EXPIRED') {
      felder.payStatus = co.status;
    } else {
      console.error('Kasse ablösen: unbekannter SumUp-Status', reference, co.status);
      return { ergebnis: 'unklar' };
    }
    // Hat sich der Datensatz währenddessen geändert (Webhook, zweite Anfrage), bleibt er, wie er ist
    const geschrieben = await datensatzAendern(store, key, passt, felder);
    return { ergebnis: geschrieben ? 'storniert' : 'unklar' };
  } catch (e) {
    console.error('Kasse ablösen:', reference, (e && e.message) || e);
    return { ergebnis: 'unklar' };
  }
}

module.exports = { kasseAbloesen, sumupCheckout, datensatzAendern };
