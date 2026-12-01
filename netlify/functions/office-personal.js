'use strict';
/**
 * office-personal.js
 * ----------------------------------------------------------------------------
 * Das GNC Office ändert das Personal des Dienstplans (Teil Personal, Spec im Office:
 * docs/superpowers/specs/2026-11-29-personal-design.md, Abschnitt 5). Gegenstück im Office: shopPersonal in
 * functions/_lib/personal-abgleich.js.
 *
 * Signatur: HMAC-SHA256 mit dem Geheimnis office-zeit-secret (Blob-Store geheimnisse, wie lib/office-zeit.js) über
 * "office-an-shop:<Unix-Sekunden>.<Körper>", base64url ohne Auffüllung, Header x-gnc-zeit und x-gnc-signatur, ±300 Sekunden.
 * Das Präfix trennt die Richtungen: Eine Signatur Shop → Office (ohne Präfix) gilt hier nicht und umgekehrt.
 *
 *   POST { v:1, aktion:'lesen' }                                          → { ok, version, personal, logins }
 *   POST { v:1, aktion:'speichern', version, person:{ id?, name, farbe, login } } → { ok, version, personal, logins, person_id }
 *        ohne id: neue Person mit neuer id. Mit einer id, die nicht in der Liste steht: die Person kommt mit dieser id zurück.
 *   POST { v:1, aktion:'entfernen', version, id }                         → { ok, version, personal, logins }
 *        Steht die id nicht (mehr) in der Liste: 200 mit der unveränderten Liste und Version.
 *   personal: [{ id, name, farbe, login, rolle }] (login und rolle null, wenn es keine gibt), logins: [{ login, name, rolle }]
 *
 * Fehler: 401 signatur, 400 format | aktion | version | name | farbe | login_unbekannt | login_doppelt | personal (Liste voll),
 *         409 geaendert mit { personal, logins, version }, 503 nicht_eingerichtet | speicher_gestoert.
 * Bremse wie andere Endpunkte (lib/bremse.js). Ein Admin-Passwort braucht es nicht, die Signatur ist der Nachweis.
 * ----------------------------------------------------------------------------
 */
const crypto = require('crypto');
const { getStore } = require('@netlify/blobs');
const { schutz } = require('./lib/bremse');
const { geheimnisHolen } = require('./lib/geheimnisse');
const PL = require('./lib/personal-liste');

const PRAEFIX = 'office-an-shop:';
const FENSTER_SEK = 300;   // wie FENSTER_SEK im Office (functions/_lib/eingang.js)

const json = (statusCode, data) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  body: JSON.stringify(data),
});
const fehler = (statusCode, code, extra) => json(statusCode, { ok: false, fehler: code, ...(extra || {}) });

function store(name) {
  const opts = { name, consistency: 'strong' };
  if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opts.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
    opts.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opts);
}

// → 'ok', 'zeit' oder 'signatur'. Vergleich in fester Zeit.
function signaturPruefen(geheimnis, zeit, koerper, signatur, jetztSek = Math.floor(Date.now() / 1000)) {
  if (!/^\d{10}$/.test(zeit) || Math.abs(jetztSek - Number(zeit)) > FENSTER_SEK) return 'zeit';
  if (!/^[A-Za-z0-9_-]{43}$/.test(signatur)) return 'signatur';
  const soll = Buffer.from(crypto.createHmac('sha256', geheimnis).update(PRAEFIX + zeit + '.' + koerper).digest('base64url'));
  return crypto.timingSafeEqual(soll, Buffer.from(signatur)) ? 'ok' : 'signatur';
}

const kopf = (event, name) => {
  const h = (event && event.headers) || {};
  const k = Object.keys(h).find((x) => x.toLowerCase() === name);
  return k ? String(h[k]) : '';
};
const versionOk = (v) => Number.isInteger(v) && v >= 0;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return fehler(405, 'method_not_allowed');
  const halt = await schutz(event, { name: 'office-personal', max: 60, maxKB: 8 });
  if (halt) return halt;

  const geheimnis = await geheimnisHolen('office-zeit-secret', 'OFFICE_ZEIT_SECRET');
  if (geheimnis.length < 32) {
    console.error('office-personal: office-zeit-secret fehlt oder ist kürzer als 32 Zeichen');
    return fehler(503, 'nicht_eingerichtet');
  }
  const koerper = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : String(event.body || '');
  const p = signaturPruefen(geheimnis, kopf(event, 'x-gnc-zeit'), koerper, kopf(event, 'x-gnc-signatur'));
  if (p !== 'ok') {
    console.error('office-personal: Signatur abgelehnt (' + p + ')');
    return fehler(401, 'signatur');
  }
  let d;
  try { d = JSON.parse(koerper); } catch (e) { return fehler(400, 'format'); }
  if (!d || typeof d !== 'object' || Array.isArray(d) || d.v !== 1) return fehler(400, 'format');
  if (!['lesen', 'speichern', 'entfernen'].includes(d.aktion)) return fehler(400, 'aktion');
  if (d.aktion !== 'lesen' && !versionOk(d.version)) return fehler(400, 'version');

  try {
    const s = store('dienstplan');
    const [{ personal, version }, logins] = await Promise.all([PL.listeLesen(s), PL.loginsLesen(store('team'))]);
    const stand = (liste, v) => ({ version: v, personal: PL.mitRolle(liste, logins), logins });
    if (d.aktion === 'lesen') return json(200, { ok: true, ...stand(personal, version) });
    if (d.version !== version) return fehler(409, 'geaendert', stand(personal, version));

    let neu;
    let personId;
    if (d.aktion === 'entfernen') {
      if (typeof d.id !== 'string' || !PL.ID.test(d.id)) return fehler(400, 'format');
      if (!personal.some((x) => x.id === d.id)) return json(200, { ok: true, ...stand(personal, version) });
      neu = personal.filter((x) => x.id !== d.id);
    } else {
      const roh = d.person;
      if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return fehler(400, 'format');
      const mitId = roh.id !== undefined && roh.id !== null && roh.id !== '';
      if (mitId && (typeof roh.id !== 'string' || !PL.ID.test(roh.id))) return fehler(400, 'format');
      personId = mitId ? roh.id : PL.neueId(new Set(personal.map((x) => x.id)));
      const eintrag = PL.person(roh, personId);
      const da = personal.some((x) => x.id === personId);
      if (!da && personal.length >= PL.MAX_PERSONEN) return fehler(400, 'personal');
      neu = da ? personal.map((x) => (x.id === personId ? eintrag : x)) : [...personal, eintrag];
      // Logins der übrigen Personen gelten als vorhanden: ein veralteter Login bei jemand anderem blockiert diese Änderung nicht
      const andere = personal.filter((x) => x.id !== personId && x.login).map((x) => x.login);
      const f = PL.pruefen(neu, [...logins.map((l) => l.login), ...andere]);
      if (f) return fehler(400, f);
    }

    const r = await PL.listeSchreiben(s, neu, version);
    if (!r.ok) return fehler(409, 'geaendert', stand(r.personal, r.version));
    return json(200, { ok: true, ...stand(neu, r.version), ...(personId ? { person_id: personId } : {}) });
  } catch (e) {
    console.error('office-personal:', e && e.message);
    return fehler(503, 'speicher_gestoert');
  }
};

exports.signaturPruefen = signaturPruefen;
exports.PRAEFIX = PRAEFIX;
