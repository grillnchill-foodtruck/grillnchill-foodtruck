/**
 * burger-wrapped.js
 * ----------------------------------------------------------------------------
 * „Burger Wrapped“: Jahresrückblick aus Sicht des Trucks fürs Admin-Tool.
 *
 *   GET  ?jahr=2026                  -> Daten und Folien
 *   POST { jahr, eingaben: {...} }   -> Kubis Truck-Zahlen speichern, Antwort wie GET
 *   POST { jahr, sumup: 'weiter' }   -> eine Etappe SumUp-Abgleich (harte Grenze 8,5 s ab Handlerstart;
 *                                       nach 5,5 s beginnt keine neue Seite mehr;
 *                                       danach in derselben Etappe die Artikel,
 *                                       wenn noch ein Abruf passt)
 *                                       -> { ok, jahr, sumup }
 *
 *   -> { ok, jahr, stand,
 *        basis:    { ab, bis, bestellungen },   nur für die Anzeige im Admin-Tool
 *        shop:     { burger, burgerTop, wochentag, liefern, beilagen, dipTop, doppelt },
 *        google:   { rating, total } | null,
 *        eingaben: { burger, pommes, tage, events, km, orte, highlight, geaendertAm },
 *        sumup:    { zustand, fehler, anzahl, bis, bar, probe, aktualisiert,
 *                    artikel: { zustand, fertig, zahlungen, truck, burger, pommes, unbekannt },
 *                    pause? },                pause nur nach 429 von SumUp in dieser Etappe
 *        folien:   [ { id, ...werte, gross, text, ... } ] }
 *
 * jahr: laufendes Jahr (Berlin) oder Vorjahr. Ohne jahr gilt vom 1. bis
 * 15. Januar das Vorjahr, sonst das laufende Jahr.
 *
 * ZUGRIFF: admin und superadmin. Sitzung über die Kopfzeile x-gnc-sitzung
 * (wie backup-list.js), Personal am Truck bekommt 403.
 *
 * DATEN
 * -----
 * Stückzahlen und Anteile aus lib/tageswerte.js. Bestell-Datensätze werden
 * nach 90 Tagen gelöscht, frühe Tage gibt es nur noch als Tageswert
 * tag:v1:<Tag> im Store 'cockpit'. Ein Nachrechnen davor ergäbe 0 und
 * schriebe Hunderte leere Einträge. Deshalb beginnt die Auswertung am
 * frühesten Tag, für den es einen Tageswert oder eine Bestellung gibt, und
 * endet gestern (heute ist nie fertig).
 *
 * Google: nur der Zwischenspeicher aus lib/google-bewertungen.js, nie die API.
 * Kubis Zahlen: Store 'cockpit', Schlüssel wrapped:eingaben:<jahr>.
 * SumUp: lib/sumup-jahr.js, Zustand unter wrapped:sumup:<jahr>. GET liest nur
 * den gespeicherten Stand; abgeglichen wird nur auf POST { sumup: 'weiter' },
 * der Browser ruft so lange weiter, bis der Stand nicht mehr „laeuft“. Der
 * Schlüssel SUMUP_API_KEY bleibt auf dem Server. Artikel aus SumUp (Teil E):
 * lib/sumup-artikel.js, Feld produkte im selben Zustand; die Folien nehmen
 * sie über bw.kassenArtikel().
 * Kein Umsatz, keine Kundendaten, kein Name des Ändernden in der Antwort.
 * ----------------------------------------------------------------------------
 */

const { getStore } = require('@netlify/blobs');
const { pruefeSperre, meldeErgebnis } = require('./lib/auth-guard');
const { passwortAusSitzung, nachweis } = require('./lib/admin-sitzung');
const { mitglied } = require('./lib/team-passwort');
const { schutz } = require('./lib/bremse');
const tw = require('./lib/tageswerte');
const bw = require('./lib/burger-wrapped');
const google = require('./lib/google-bewertungen');
const sj = require('./lib/sumup-jahr');
const sa = require('./lib/sumup-artikel');

const SK = require('../../speisekarte.js');

function store(name) {
  const opts = { name, consistency: 'strong' };
  if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opts.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
    opts.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opts);
}

async function authRole(pw) {
  if (!pw) return null;
  const admin = process.env.ADMIN_PASSWORD || '';
  if (admin && pw === admin) return { role: 'superadmin', name: 'Kubi' };
  try {
    const t = store('team');
    const { blobs } = await t.list({ prefix: 'u:' });
    const { key, u } = (await mitglied(t, pw, blobs)) || {};
    if (u) return { role: u.role === 'admin' ? 'admin' : 'staff', name: u.name || key.slice(2) };
  } catch (e) {}
  return null;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-gnc-sitzung',
};
const json = (code, body) => ({
  statusCode: code,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS },
  body: JSON.stringify(body),
});

const EINGABEN_KEY = (jahr) => 'wrapped:eingaben:' + jahr;

async function auditLog(who, action, detail) {
  try {
    const at = new Date().toISOString();
    await store('audit').setJSON('a:' + at + '_' + Math.random().toString(36).slice(2, 7), {
      at,
      name: (who && who.name) || '?',
      role: (who && who.role) || '?',
      action,
      detail: String(detail || '').slice(0, 300),
    });
  } catch (e) { /* Protokoll ist Zugabe */ }
}

/**
 * Erster Tag mit Stückzahlen im Jahr: frühester Tageswert tag:v1:<jahr>-…
 * im Store 'cockpit' oder früheste Bestellung o:GNC-<ms> im Store 'orders'.
 * Scheitert eine der beiden Listen, wirft die Funktion: sonst ergäbe die
 * andere Liste still einen späteren Starttag. sammle() meldet dann
 * basis.fehler, die Truck-Folien bleiben.
 * Vollständige Bestellungen sind nach 90 Tagen gelöscht: ein o:GNC-<ms>-Schlüssel
 * älter als 92 Tage (gemessen an jetzt) ist ein Überbleibsel und zählt nicht.
 */
const BESTELLUNG_MAX_TAGE = 92;
async function ersterTag(jahr, jetzt) {
  const grenze = (jetzt != null ? jetzt : Date.now()) - BESTELLUNG_MAX_TAGE * 86400000;
  const tage = [];
  const cockpit = await store('cockpit').list({ prefix: 'tag:v1:' + jahr + '-' });
  for (const b of cockpit.blobs) {
    const d = String(b.key).slice('tag:v1:'.length);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) tage.push(d);
  }
  const orders = await store('orders').list({ prefix: 'o:GNC-' });
  for (const b of orders.blobs) {
    const ms = tw.keyZeit(b.key);
    if (!ms || ms < grenze) continue;
    const d = tw.berlinDate(ms);
    if (d.slice(0, 4) === String(jahr)) tage.push(d);
  }
  tage.sort();
  return tage[0] || null;
}

/** Alles für ein Jahr zusammentragen. jetzt in ms (Tests setzen ihn fest). */
async function sammle(jahr, jetzt) {
  const sk = SK;
  const heute = tw.berlinDate(jetzt);
  const gestern = tw.plusTage(heute, -1);
  const jahresEnde = jahr + '-12-31';
  const bis = gestern < jahresEnde ? gestern : jahresEnde;

  let basis = { ab: null, bis: null, bestellungen: 0 };
  let shop = bw.kennzahlen([], sk).shop;
  try {
    const ab = await ersterTag(jahr, jetzt);
    if (ab && ab <= bis) {
      const werte = await tw.liesTage(tw.tageVonBis(ab, bis), { jetzt, sk });
      const k = bw.kennzahlen(Object.keys(werte).sort().map((d) => werte[d]), sk);
      basis = { ab, bis, bestellungen: k.basis.bestellungen };
      shop = k.shop;
    }
  } catch (e) {
    console.error('burger-wrapped: Tageswerte', e.message);
    basis.fehler = true;
  }

  let g = null;
  try {
    const c = await google.leseCache('de');
    if (c && typeof c.rating === 'number' && typeof c.total === 'number') g = { rating: c.rating, total: c.total };
  } catch (e) {}

  let roh = null;
  try { roh = await store('cockpit').get(EINGABEN_KEY(jahr), { type: 'json' }); } catch (e) {}
  const eingaben = bw.eingabenFuerAntwort(roh);

  // SumUp: nur der gespeicherte Stand, hier kein Abgleich
  // Scheitert das Lesen, sagt die Antwort das ausdrücklich (kein stilles „nie“)
  let su = null, suLesefehler = false;
  try { su = await store('cockpit').get(sj.KEY(jahr), { type: 'json' }); } catch (e) { suLesefehler = true; console.error('burger-wrapped: SumUp-Stand', e.message); }

  return {
    ok: true,
    jahr,
    stand: new Date(jetzt).toISOString(),
    basis,
    shop,
    google: g,
    eingaben,
    sumup: suLesefehler ? Object.assign(sj.fuerAntwort(null), { zustand: 'fehler', fehler: 'lesen' }) : sj.fuerAntwort(su, { sk }),
    folien: bw.folien({ jahr, basis, shop, google: g, eingaben, sumup: sj.auswertung(su), artikel: bw.kassenArtikel(sa.auswertung(su, sk), sk) }),
  };
}

exports.handler = async (event) => {
  const t0 = Date.now();
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  // 120 je 10 min: der Abgleich ruft Etappe um Etappe (je bis 8,5 s plus kurze
  // Pause), der Artikel-Durchgang braucht rund 70 davon am Stück; mit 60 hielte
  // die Bremse den Dauerlauf knapp an. Laden und Speichern kommen dazu.
  const halt = await schutz(event, { name: 'burger-wrapped', max: 120, maxKB: 8 });
  if (halt) return halt;
  if (event.httpMethod !== 'GET' && event.httpMethod !== 'POST') return json(405, { error: 'method_not_allowed' });

  const p = event.queryStringParameters || {};
  let body = {};
  if (event.httpMethod === 'POST') {
    try { body = JSON.parse(event.body || '{}') || {}; } catch (e) { return json(400, { error: 'invalid_json' }); }
    if (typeof body !== 'object' || Array.isArray(body)) return json(400, { error: 'invalid_json' });
  }

  const gesperrt = await pruefeSperre(event);
  if (gesperrt) return gesperrt;
  const who = await authRole(await passwortAusSitzung(nachweis(event, body.password)));
  await meldeErgebnis(event, !!who);
  if (!who) return json(401, { error: 'unauthorized' });
  if (who.role !== 'superadmin' && who.role !== 'admin') {
    return json(403, { error: 'forbidden', hint: 'Das Burger Wrapped ist nur für Admins.' });
  }

  const jetzt = Date.now();
  const heute = tw.berlinDate(jetzt);
  const jahr = bw.jahrAus(event.httpMethod === 'POST' ? body.jahr : p.jahr, heute);
  if (!jahr) return json(400, { error: 'bad_jahr', hint: 'Erlaubt sind ' + bw.erlaubteJahre(heute).join(' und ') + '.' });

  try {
    // Eigener Weg vor dem Speichern: eine Etappe SumUp-Abgleich, keine eingaben
    if (event.httpMethod === 'POST' && body.sumup !== undefined) {
      if (body.sumup !== 'weiter') return json(400, { error: 'bad_sumup' });
      const r = await sj.weiter({
        jahr,
        store: store('cockpit'),
        holen: (url, o) => fetch(url, o),
        merchant: process.env.SUMUP_MERCHANT_CODE || '',
        apiKey: process.env.SUMUP_API_KEY || '',
        jetzt,
        start: t0,
        sk: SK,
      });
      return json(200, { ok: true, jahr, sumup: sj.fuerAntwort(r.zustand, { sk: SK, pause: r.pause === true }) });
    }
    if (event.httpMethod === 'POST') {
      // Ohne eingaben-Objekt nichts schreiben (sonst wären alle Felder leer)
      const r = bw.pruefeEingaben(body.eingaben);
      if (!r.ok) return json(400, { error: r.error, feld: r.feld });
      const neu = { ...r.eingaben, geaendertVon: who.name, geaendertAm: new Date(jetzt).toISOString() };
      await store('cockpit').setJSON(EINGABEN_KEY(jahr), neu);
      const belegt = bw.FELDER.filter((f) => r.eingaben[f] !== null).length + (r.eingaben.highlight ? 1 : 0);
      await auditLog(who, 'Burger Wrapped', 'Truck-Zahlen ' + jahr + ' gespeichert (' + belegt + ' von 7 Feldern)');
    }
    return json(200, await sammle(jahr, jetzt));
  } catch (e) {
    console.error('burger-wrapped:', e);
    return json(500, { error: 'server_error' });
  }
};

// Für Tests
exports._intern = { ersterTag, sammle };
