'use strict';
/**
 * lib/gutschein-felder.js
 * ----------------------------------------------------------------------------
 * Felder eines Aktionscodes: prüfen, vergleichen, fürs Protokoll beschreiben.
 * EINE Stelle für Anlegen und Bearbeiten im Admin-Tool (vouchers-admin.js,
 * Aktionen create und update). Spec:
 * docs/superpowers/specs/2026-12-06-gutschein-bearbeiten-design.md
 *
 * felderAus(eingabe)  Prüfung wie bisher in create. Liefert die bereinigten
 *                     Felder oder { error, hint } mit den bisherigen Codes und
 *                     Texten (bad_value, bad_dates).
 * bearbeitbar(v)      Nur Aktionscodes. Geschenkgutscheine (giftcard), Bonus-
 *                     Codes (kind 'bonus') und Empfehlungscodes (referral)
 *                     haben eigene Regeln, die festen Einträge der Übersicht
 *                     (system) liegen gar nicht im Speicher.
 * aenderungen(a, b)   Geänderte Felder mit Vorher und Nachher, so wie das
 *                     Formular sie zeigt. Leere Liste: nichts geändert.
 * protokollText(...)  Zeile fürs Admin-Protokoll, zum Beispiel
 *                     "Reaktiviert: UNI15: Gültig bis 31.10.2026 → 31.12.2026"
 * heuteBerlin(jetzt)  Heutiges Datum in Berlin als JJJJ-MM-TT.
 * ----------------------------------------------------------------------------
 */

/* Datum: leer oder genau JJJJ-MM-TT mit gültigem Kalendertag (kein 2026-02-30). */
function datumOk(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = new Date(d + 'T00:00:00Z');
  return !isNaN(t) && t.toISOString().slice(0, 10) === d;
}

const runden = (x) => Math.round((parseFloat(x) || 0) * 100) / 100;

function felderAus(eingabe) {
  const inV = eingabe && typeof eingabe === 'object' ? eingabe : {};
  const type = inV.type === 'percent' ? 'percent' : 'fixed';
  const value = runden(inV.value);
  if (type === 'percent' && (value < 1 || value > 100)) return { error: 'bad_value', hint: 'Prozent: 1–100' };
  if (type === 'fixed' && (value < 0.5 || value > 200)) return { error: 'bad_value', hint: 'Betrag: 0,50–200 €' };
  const felder = {
    type,
    value,
    maxDiscount: type === 'percent' ? Math.max(0, runden(inV.maxDiscount)) : 0,
    minOrder: Math.max(0, runden(inV.minOrder)),
    validFrom: inV.validFrom ? String(inV.validFrom) : null,
    validUntil: inV.validUntil ? String(inV.validUntil) : null,
    maxUses: Math.max(0, parseInt(inV.maxUses, 10) || 0),
    oncePerCustomer: !!inV.oncePerCustomer,
    maxPerCustomer: Math.min(50, Math.max(0, parseInt(inV.maxPerCustomer, 10) || 0)),
    combinable: !!inV.combinable,
    mode: ['pickup', 'delivery'].includes(inV.mode) ? inV.mode : 'any',
    appOnly: !!inV.appOnly,
    note: String(inV.note || '').slice(0, 120),
  };
  if ((felder.validFrom && !datumOk(felder.validFrom)) || (felder.validUntil && !datumOk(felder.validUntil))) {
    return { error: 'bad_dates', hint: 'Datum bitte als JJJJ-MM-TT.' };
  }
  if (felder.validFrom && felder.validUntil && felder.validFrom > felder.validUntil) {
    return { error: 'bad_dates', hint: '„Gültig bis" liegt vor „Gültig ab"' };
  }
  return felder;
}

function bearbeitbar(v) {
  return !!v && !v.system && !v.giftcard && v.kind !== 'bonus' && !v.referral;
}

/* Anzeige wie im Formular. Verglichen wird die Anzeige: Was gleich aussieht,
   gilt als unverändert (alter Schalter oncePerCustomer = 1 pro Kunde). */
const euro = (x) => (Number(x) || 0).toFixed(2).replace('.', ',') + ' €';
const datum = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : 'offen');
const janein = (b) => (b ? 'ja' : 'nein');
const anzahl = (n) => (n > 0 ? String(n) : 'unbegrenzt');
const proKunde = (v) => (v.maxPerCustomer > 0 ? v.maxPerCustomer : (v.oncePerCustomer ? 1 : 0));
const MODUS = { any: 'Abholung und Lieferung', pickup: 'Nur Abholung', delivery: 'Nur Lieferung' };

const FELDER = [
  ['Art', (v) => (v.type === 'percent' ? 'Prozent' : 'Festbetrag')],
  ['Wert', (v) => (v.type === 'percent' ? String(Number(v.value) || 0).replace('.', ',') + ' %' : euro(v.value))],
  ['Rabatt-Deckel', (v) => (v.type === 'percent' && v.maxDiscount > 0 ? euro(v.maxDiscount) : 'ohne')],
  ['Mindestbestellwert', (v) => (v.minOrder > 0 ? euro(v.minOrder) : 'ohne')],
  ['Einlösungen gesamt', (v) => anzahl(v.maxUses || 0)],
  ['Gültig ab', (v) => datum(v.validFrom)],
  ['Gültig bis', (v) => datum(v.validUntil)],
  ['Abholung oder Lieferung', (v) => MODUS[v.mode] || MODUS.any],
  ['Nur in der App', (v) => janein(!!v.appOnly)],
  ['Einlösungen pro Kunde', (v) => anzahl(proKunde(v))],
  ['Kombinierbar', (v) => janein(!!v.combinable)],
  ['Notiz', (v) => (v.note ? '„' + v.note + '“' : 'leer')],
];

function aenderungen(vorher, nachher) {
  const liste = [];
  for (const [feld, zeigen] of FELDER) {
    const a = zeigen(vorher || {});
    const b = zeigen(nachher || {});
    if (a !== b) liste.push({ feld, vorher: a, nachher: b });
  }
  return liste;
}

function protokollText(code, vorher, nachher, reaktivieren) {
  const teile = aenderungen(vorher, nachher).map((x) => x.feld + ' ' + x.vorher + ' → ' + x.nachher);
  return (reaktivieren ? 'Reaktiviert: ' : 'Geändert: ') + code + (teile.length ? ': ' + teile.join('; ') : '');
}

function heuteBerlin(jetzt) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(jetzt || new Date());
}

module.exports = { felderAus, bearbeitbar, aenderungen, protokollText, heuteBerlin };
