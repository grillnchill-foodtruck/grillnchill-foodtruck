/**
 * lib/kasse-abloesen.js – älteren SumUp-Kassenvorgang nur ablösen, wenn er
 * nicht bezahlt ist
 * ----------------------------------------------------------------------------
 * Kommt ein Kunde ohne Zahlung von SumUp zurück oder startet er eine neue
 * Kasse, wird der alte Vorgang abgelöst. Früher geschah das, ohne SumUp zu
 * fragen. Hatte der Kunde den alten Checkout doch bezahlt (Funkloch bei der
 * Rückkehr, Bank-App, zweiter Tab), zahlte er den neuen ein zweites Mal.
 *
 * Alter Datensatz (Referenz UND geheime Checkout-ID müssen passen):
 *   completed                        → bezahlt, ohne SumUp zu fragen (der
 *                                      Webhook war schneller als der Kunde)
 *   pending                          → SumUp fragen (unten)
 *   cancelled / abandoned, bei SumUp → SumUp fragen (unten); die alte Kasse
 *     nicht sicher deaktiviert         kann noch bezahlbar oder bezahlt sein
 *   sonst (refunded, deaktiviert,    → nichts
 *     endgültig geklärt)
 *   älter als 48 h (createdAt)       → SumUp fragen wie sonst, aber ein
 *                                      unklarer Stand zählt als nichts
 *                                      (zweite Nachbesserung, Punkt 1: eine
 *                                      bezahlte alte Kasse wird erkannt, ein
 *                                      Altversuch sperrt den Kauf nie
 *                                      tagelang; den Datensatz klärt
 *                                      orders-reconcile.js)
 *
 * SumUp fragen:
 *   PAID              → bezahlt, nichts ablösen, der Aufrufer legt keine
 *                       neue Kasse an. PAID, aber im Dashboard erstattet:
 *                       storniert (die alte Kasse ist erledigt).
 *   PENDING / FAILED  → bei SumUp deaktivieren (DELETE), dann stornieren.
 *                       Scheitert das DELETE, noch einmal fragen: PAID →
 *                       bezahlt, FAILED/EXPIRED → stornieren, sonst unklar.
 *   EXPIRED           → stornieren
 *   404 (unbekannt)   → wie EXPIRED (Gesamtprüfung Minor 2): SumUp kennt die
 *                       Kasse nicht mehr, sie ist nicht bezahlbar
 *   keine Antwort     → nichts ändern, Stand unklar (auch 5xx und andere
 *                       Nicht-2xx außer 404)
 *
 * Hat SumUp bestätigt, dass die alte Kasse nicht mehr bezahlbar ist, und
 * scheitert danach nur das Speichern, geht die Zahlung trotzdem weiter
 * (storniert); den Datensatz räumt orders-reconcile.js später auf.
 *
 * Zeitbudget: Netlify bricht synchrone Functions nach 10 s ab. Die Ablösung
 * hat zusammen höchstens 5 s, das Anlegen der neuen Kasse eine Frist bis 9 s
 * nach Beginn des Handlers (anlegeFrist).
 *
 * Genutzt von sumup-checkout.js, giftcard-checkout.js und burger-pass.js.
 * sumupCheckout() und sumupDeaktivieren() nutzt auch orders-reconcile.js.
 * ----------------------------------------------------------------------------
 */

const SUMUP_API_BASE = 'https://api.sumup.com/v0.1';
const FRIST_MS = 4000;   // Vorgabe für einzelne Abfragen ohne Budget (orders-reconcile.js)
// Bei Vorversuchen, die älter sind, zählt ein unklarer Stand als „nichts“
// (Minor 2, zweite Nachbesserung Punkt 1). orders-reconcile.js gibt offene
// Vorgänge nach derselben Zeit auf.
const VORVERSUCH_MAX_MS = 48 * 3600000;

/* Zeitbudget. Nur Tests verkleinern diese Werte (werkzeug/geld-kasse-test.js). */
const ZEIT = {
  budgetMs: 5000,       // Ablösung insgesamt
  getMs: 2500,          // eine Statusabfrage
  deleteMs: 2000,       // Deaktivieren
  minNachMs: 800,       // erneute Abfrage nach gescheitertem DELETE nur mit so viel Restzeit
  anlegenBisMs: 9000,   // Kasse anlegen: Frist bis 9 s nach Beginn des Handlers,
  anlegenMinMs: 3000,   // aber mindestens 3 s
};

// Frist für den SumUp-POST, der die neue Kasse anlegt
function anlegeFrist(startMs, jetzt = Date.now()) {
  return Math.max(ZEIT.anlegenMinMs, ZEIT.anlegenBisMs - (jetzt - startMs));
}

/* Ein Aufruf mit Frist (AbortController), Antwortkörper eingeschlossen.
   Liefert { res, daten }. Wirft bei Netzfehler und Zeitablauf. */
async function abrufMitFrist(url, optionen, fristMs) {
  const ctrl = new AbortController();
  const uhr = setTimeout(() => ctrl.abort(), Math.max(1, fristMs));
  try {
    const res = await fetch(url, { ...optionen, signal: ctrl.signal });
    const daten = await res.json().catch(() => null);
    if (ctrl.signal.aborted) throw new Error('Zeitablauf nach ' + fristMs + ' ms');
    return { res, daten };
  } finally {
    clearTimeout(uhr);
  }
}

// Ein SumUp-Aufruf mit Frist. Wirft bei Netzfehler und Zeitüberschreitung.
async function sumupAbruf(pfad, { apiKey, methode = 'GET', fristMs = FRIST_MS }) {
  const { res, daten } = await abrufMitFrist(SUMUP_API_BASE + pfad, {
    method: methode,
    headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
  }, fristMs);
  return { ok: res.ok, status: res.status, daten };
}

/* Erstattung im SumUp-Dashboard (F9): Der Checkout bleibt dabei womöglich
   PAID, die Erstattung steht nur in transactions[]. Erstattet heißt: eine
   Transaktion mit status oder simple_status REFUNDED, oder es gibt
   Transaktionen, aber keine erfolgreiche. PAID_OUT (ausgezahlt) zählt als
   erfolgreich, damit eine echte Zahlung nie als erstattet gilt.
   Die Rückfallregel „keine erfolgreiche“ gilt nur, wenn mindestens eine
   Transaktion einen bekannten Statuswert trägt (Gesamtprüfung Minor 1).
   Fehlen die Felder ganz oder stehen dort nur unbekannte Werte, ist das kein
   Beleg für eine Erstattung: dann zählt PAID.
   Feldnamen und Werte sind aus der SumUp-Doku abgeleitet und in der Sandbox
   zu bestätigen. */
const ERFOLGREICH = new Set(['SUCCESSFUL', 'PAID', 'PAID_OUT']);
const BEKANNT = new Set(['REFUNDED', 'CANCELLED', 'FAILED', ...ERFOLGREICH]);
function erstattetAus(transaktionen) {
  if (!Array.isArray(transaktionen) || !transaktionen.length) return false;
  const werte = (t) => (t && typeof t === 'object' ? [t.status, t.simple_status] : []).map((w) => String(w || '').toUpperCase());
  if (transaktionen.some((t) => werte(t).includes('REFUNDED'))) return true;
  if (!transaktionen.some((t) => werte(t).some((w) => BEKANNT.has(w)))) return false;
  return !transaktionen.some((t) => werte(t).some((w) => ERFOLGREICH.has(w)));
}

// Fragt SumUp nach einem Checkout. Liefert { status, referenz, erstattet } oder null (Netz, Zeitlimit, kein 2xx).
// 404: status 'NOT_FOUND' (SumUp kennt die Kasse nicht, Gesamtprüfung Minor 2).
async function sumupCheckout(checkoutId, { apiKey, fristMs = FRIST_MS } = {}) {
  if (!apiKey || !checkoutId) return null;
  try {
    const r = await sumupAbruf('/checkouts/' + encodeURIComponent(checkoutId), { apiKey, fristMs });
    if (r.status === 404) return { status: 'NOT_FOUND', referenz: '', erstattet: false };
    if (!r.ok || !r.daten || !r.daten.status) return null;
    return {
      status: String(r.daten.status).toUpperCase(),
      referenz: String(r.daten.checkout_reference || ''),
      erstattet: erstattetAus(r.daten.transactions),
    };
  } catch (e) {
    return null;
  }
}

// Deaktiviert einen offenen Checkout bei SumUp. Wirft nie; true nur bei 2xx.
async function sumupDeaktivieren(checkoutId, reference, { apiKey, fristMs = FRIST_MS }) {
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

/* Was eine PAID-Antwort für die Ablösung bedeutet: bezahlt, bei fremder
   Referenz unklar, nach einer Erstattung im Dashboard geschlossen (F9). */
function bezahltAuswerten(co, reference) {
  if (co.referenz !== reference) {
    console.error('Kasse ablösen: SumUp meldet PAID mit fremder Referenz', reference, co.referenz);
    return { art: 'unklar' };
  }
  if (co.erstattet) {
    console.error('Kasse ablösen: SumUp meldet PAID, die Zahlung ist aber erstattet', reference);
    return { art: 'geschlossen', felder: { payStatus: 'REFUNDED', endgueltig: true } };
  }
  return { art: 'bezahlt' };
}

/* Klärt bei SumUp, ob die alte Kasse noch bezahlbar ist, und deaktiviert sie,
   falls nötig. Liefert { art: 'bezahlt' | 'unklar' | 'geschlossen', felder,
   abgelaufen } (abgelaufen: SumUp meldete gleich EXPIRED oder 404, nichts getan). */
async function sumupKlaeren(checkoutId, reference, { apiKey, zeit, rest }) {
  const frist = (max) => Math.min(max, rest());
  if (frist(zeit.getMs) <= 0) return { art: 'unklar' };
  const co = await sumupCheckout(checkoutId, { apiKey, fristMs: frist(zeit.getMs) });
  if (!co) return { art: 'unklar' };
  if (co.status === 'PAID') return bezahltAuswerten(co, reference);
  if (co.status === 'EXPIRED') return { art: 'geschlossen', felder: { payStatus: 'EXPIRED' }, abgelaufen: true };
  // SumUp kennt die Kasse nicht (mehr): nicht bezahlbar, wie EXPIRED
  if (co.status === 'NOT_FOUND') return { art: 'geschlossen', felder: { payStatus: 'NOT_FOUND' }, abgelaufen: true };
  if (co.status !== 'PENDING' && co.status !== 'FAILED') {
    console.error('Kasse ablösen: unbekannter SumUp-Status', reference, co.status);
    return { art: 'unklar' };
  }

  // PENDING oder FAILED: erst bei SumUp schließen, damit die alte Kasse nicht
  // mehr bezahlbar ist. FAILED ebenso, falls SumUp auf derselben Kasse einen
  // zweiten Versuch zulässt (F7).
  const felder = co.status === 'FAILED' ? { payStatus: 'FAILED' } : {};
  const deleteFrist = frist(zeit.deleteMs);
  if (deleteFrist > 0 && await sumupDeaktivieren(checkoutId, reference, { apiKey, fristMs: deleteFrist })) {
    return { art: 'geschlossen', felder: { ...felder, sumupDeaktiviert: true } };
  }

  // DELETE gescheitert (Nicht-2xx, Zeitablauf, Netz): zwischen Abfrage und
  // DELETE kann der Kunde bezahlt haben. Einmal erneut fragen, nur mit der
  // Restzeit (F6, F8).
  if (rest() < zeit.minNachMs) return { art: 'unklar' };
  const nach = await sumupCheckout(checkoutId, { apiKey, fristMs: frist(zeit.getMs) });
  if (!nach) return { art: 'unklar' };
  if (nach.status === 'PAID') return bezahltAuswerten(nach, reference);
  if (nach.status === 'FAILED' || nach.status === 'EXPIRED' || nach.status === 'NOT_FOUND') {
    return { art: 'geschlossen', felder: { payStatus: nach.status, sumupDeaktiviert: false } };
  }
  // PENDING: die alte Kasse ist womöglich noch bezahlbar, keine zweite anlegen
  return { art: 'unklar' };
}

// Löst einen älteren Kassenvorgang ab.
// sup = { reference, checkoutId } aus dem Browser; muster = RegExp für erlaubte Referenzen (/^GNC-/, /^GNC-GC-/, /^GNC-BP-/)
// optionen: apiKey, muster, grund; budgetMs, getMs, deleteMs, minNachMs (Vorgaben aus ZEIT)
// Liefert eines von:
//   { ergebnis: 'storniert' }          SumUp hat die alte Kasse geschlossen (bzw. sie ist erstattet); Datensatz
//                                      cancelled bzw. vermerkt (scheitert nur das Speichern: trotzdem storniert)
//   { ergebnis: 'bezahlt', reference } Datensatz completed oder SumUp meldet PAID für genau diese Referenz;
//                                      Datensatz bleibt unverändert
//   { ergebnis: 'unklar' }             SumUp nicht erreichbar, Stand offen, Zeitbudget aufgebraucht oder
//                                      Datensatz nicht lesbar bzw. inzwischen geändert; Datensatz bleibt
//   { ergebnis: 'nichts' }             nichts abzulösen (falsche ID, ungültige Referenz, refunded, bei SumUp
//                                      schon deaktiviert, abgelaufen oder unbekannt; älter als 48 h und
//                                      Stand bei SumUp unklar)
async function kasseAbloesen(store, sup, optionen = {}) {
  const { apiKey, muster, grund } = optionen;
  const zeit = {
    budgetMs: optionen.budgetMs || ZEIT.budgetMs,
    getMs: optionen.getMs || ZEIT.getMs,
    deleteMs: optionen.deleteMs || ZEIT.deleteMs,
    minNachMs: optionen.minNachMs || ZEIT.minNachMs,
  };
  const start = Date.now();
  const rest = () => zeit.budgetMs - (Date.now() - start);

  // Sicherheit wie bisher: Referenz UND geheime Checkout-ID müssen passen
  if (!sup || typeof sup !== 'object' || typeof sup.reference !== 'string' || !muster.test(sup.reference)) return { ergebnis: 'nichts' };
  if (typeof sup.checkoutId !== 'string' || !sup.checkoutId) return { ergebnis: 'nichts' };
  const reference = sup.reference.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
  const key = 'o:' + reference;

  let alt;
  try {
    alt = await store.get(key, { type: 'json' });
  } catch (e) {
    console.error('Kasse ablösen: Datensatz nicht lesbar', reference, (e && e.message) || e);
    return { ergebnis: 'unklar' };
  }
  if (!alt || alt.checkoutId !== sup.checkoutId) return { ergebnis: 'nichts' };

  // Der Webhook war schneller: bezahlt, ohne SumUp zu fragen (F4)
  if (alt.status === 'completed') return { ergebnis: 'bezahlt', reference };
  const offen = alt.status === 'pending';
  // Storniert oder abgebrochen, aber bei SumUp nicht sicher geschlossen: die
  // alte Kasse kann noch bezahlbar oder schon bezahlt sein (F4)
  const nachfragen = (alt.status === 'cancelled' || alt.status === 'abandoned')
    && alt.sumupDeaktiviert !== true && alt.endgueltig !== true;
  if (!offen && !nachfragen) return { ergebnis: 'nichts' };
  // Vorversuch älter als 48 h (Minor 2, zweite Nachbesserung Punkt 1): SumUp
  // trotzdem fragen, damit eine bezahlte alte Kasse erkannt wird. Bleibt der
  // Stand unklar (nicht erreichbar, Zeitablauf, sonstige Nicht-2xx), zählt
  // das als „nichts“, sonst sperrte ein Altversuch den Kauf tagelang. Ohne
  // lesbares createdAt im Zweifel wie ein junger Vorversuch.
  const alterMs = Date.now() - new Date(alt.createdAt).getTime();
  const uralt = Number.isFinite(alterMs) && alterMs > VORVERSUCH_MAX_MS;

  const lage = await sumupKlaeren(sup.checkoutId, reference, { apiKey, zeit, rest });
  if (lage.art === 'bezahlt') return { ergebnis: 'bezahlt', reference };
  if (lage.art !== 'geschlossen') return { ergebnis: uralt ? 'nichts' : 'unklar' };
  // Schon storniert, und SumUp meldet die Kasse als abgelaufen: nichts zu tun
  if (!offen && lage.abgelaufen) return { ergebnis: 'nichts' };

  const felder = offen
    ? { status: 'cancelled', cancelledAt: new Date().toISOString(), cancelReason: grund, ...lage.felder }
    : { ...lage.felder };
  const passt = (rec) => rec.status === alt.status && rec.checkoutId === sup.checkoutId;
  try {
    // Hat sich der Datensatz währenddessen geändert (Webhook, zweite Anfrage), bleibt er, wie er ist
    const geschrieben = await datensatzAendern(store, key, passt, felder);
    if (!geschrieben) return { ergebnis: 'unklar' };
  } catch (e) {
    // SumUp hat bestätigt, dass die alte Kasse nicht mehr bezahlbar ist. Nur
    // das Speichern scheitert: die Zahlung geht weiter, der Abgleich räumt den
    // Datensatz später auf (F5)
    console.error('Kasse ablösen: alte Kasse bei SumUp geschlossen, Datensatz nicht gespeichert', reference, (e && e.message) || e);
  }
  return { ergebnis: 'storniert' };
}

module.exports = { kasseAbloesen, sumupCheckout, sumupDeaktivieren, datensatzAendern, anlegeFrist, abrufMitFrist, ZEIT, VORVERSUCH_MAX_MS };
