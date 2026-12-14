/**
 * lib/apple-widerruf.js
 * ----------------------------------------------------------------------------
 * Trennt beim Löschen eines Kontos die Verbindung zu „Mit Apple anmelden“.
 * Apple verlangt das für Apps mit Sign in with Apple (Token revocation): wer
 * sein Konto löscht, soll Grill'n Chill danach nicht mehr in seiner Apple-ID
 * unter „Mit Apple anmelden“ stehen haben.
 *
 * Ablauf ohne gespeicherte Apple-Tokens: Beim Löschen bestätigt die Person
 * einmal mit Apple. Der Browser (Web: appleid.auth.js) bzw. die iOS-App
 * (ASAuthorizationController, ab Build 11) liefert dafür Apples Einmal-Code.
 * Der Server tauscht ihn bei Apple gegen ein Token (POST /auth/token) und
 * widerruft es sofort wieder (POST /auth/revoke). Gespeichert wird nichts.
 *
 *   const apple = require('./lib/apple-widerruf');
 *   await apple.eingerichtet()                       → true/false
 *   await apple.widerrufen({ code, client, email })  → { ok, grund }
 *     client: 'app' (Bundle-ID, native iOS-App) oder 'web' (Services-ID)
 *     grund:  'nicht_eingerichtet' | 'falscher_client' | 'code_abgelehnt'
 *             | 'andere_apple_id' | 'widerruf_abgelehnt' | 'netz'
 *
 * Schlüssel: ein Apple-Schlüssel (.p8) mit „Sign in with Apple“, angelegt im
 * Apple-Developer-Konto (Team 99R8K7386U) für die App-ID
 * de.grillnchillfoodtruck.app. Er liegt im Blob-Store „geheimnisse“ unter
 * „apple-siwa-key“ (PEM-Text), seine Schlüssel-ID unter „apple-siwa-kid“.
 * Für Tests gehen die Umgebungsvariablen APPLE_SIWA_KEY und APPLE_SIWA_KID vor.
 *
 * Wirft nie. Ein gescheiterter Widerruf hält die Löschung nicht auf.
 * ----------------------------------------------------------------------------
 */

const crypto = require('crypto');
const { geheimnisHolen } = require('./geheimnisse');

const APPLE = 'https://appleid.apple.com';
const TEAM = () => process.env.APPLE_TEAM_ID || '99R8K7386U';
const CLIENTS = {
  app: () => 'de.grillnchillfoodtruck.app',
  web: () => process.env.APPLE_LOGIN_SERVICES_ID || 'de.grillnchillfoodtruck.web',
};
// Rücksprung-Adresse der Web-Anmeldung (wie in index.html: location.origin + '/').
// Apple verlangt sie beim Tausch des Codes, wenn sie bei der Anmeldung dabei war.
const WEB_RUECKSPRUNG = 'https://grillnchill-foodtruck.de/';
const TIMEOUT_MS = 6000;

/* ---------- Schlüssel (10 Minuten im Speicher der Instanz) ---------- */
let cache = { wert: null, bis: 0 };
async function schluessel() {
  if (cache.bis > Date.now()) return cache.wert;
  const pem = await geheimnisHolen('apple-siwa-key', 'APPLE_SIWA_KEY');
  const kid = await geheimnisHolen('apple-siwa-kid', 'APPLE_SIWA_KID');
  let wert = null;
  if (pem && pem.includes('PRIVATE KEY') && /^[A-Z0-9]{10}$/.test(kid)) {
    try { wert = { key: crypto.createPrivateKey(pem), kid }; } catch (e) {
      console.error('apple-widerruf: Schlüssel nicht lesbar');
    }
  }
  cache = { wert, bis: Date.now() + 10 * 60 * 1000 };
  return wert;
}

async function eingerichtet() {
  return !!(await schluessel());
}

const b64u = (x) => (Buffer.isBuffer(x) ? x : Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)))
  .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/* client_secret: ES256-JWT, 5 Minuten gültig (Apple erlaubt bis 6 Monate) */
function clientSecret(k, clientId) {
  const jetzt = Math.floor(Date.now() / 1000);
  const kopf = b64u({ alg: 'ES256', kid: k.kid });
  const daten = b64u({ iss: TEAM(), iat: jetzt, exp: jetzt + 300, aud: APPLE, sub: clientId });
  const sig = crypto.sign('sha256', Buffer.from(kopf + '.' + daten), { key: k.key, dsaEncoding: 'ieee-p1363' });
  return kopf + '.' + daten + '.' + b64u(sig);
}

async function formPost(pfad, felder) {
  const ctrl = new AbortController();
  const uhr = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(APPLE + pfad, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(felder).toString(),
      signal: ctrl.signal,
    });
    const text = await res.text().catch(() => '');
    let daten = {};
    try { daten = JSON.parse(text || '{}'); } catch (e) {}
    return { status: res.status, daten };
  } finally { clearTimeout(uhr); }
}

/* Nutzdaten eines JWT lesen, ohne Signaturprüfung: das id_token kommt hier
   direkt von Apple über TLS als Antwort auf unseren eigenen Abruf. */
function nutzdaten(jwt) {
  try { return JSON.parse(Buffer.from(String(jwt).split('.')[1], 'base64url').toString('utf8')); } catch (e) { return {}; }
}

async function widerrufen({ code, client, email }) {
  try {
    const k = await schluessel();
    if (!k) return { ok: false, grund: 'nicht_eingerichtet' };
    if (!CLIENTS[client]) return { ok: false, grund: 'falscher_client' };
    const c = String(code || '');
    if (!/^[A-Za-z0-9._-]{10,400}$/.test(c)) return { ok: false, grund: 'code_abgelehnt' };
    const clientId = CLIENTS[client]();
    const secret = clientSecret(k, clientId);

    // 1) Einmal-Code gegen Token tauschen
    const felder = { client_id: clientId, client_secret: secret, code: c, grant_type: 'authorization_code' };
    if (client === 'web') felder.redirect_uri = WEB_RUECKSPRUNG;
    const t = await formPost('/auth/token', felder);
    if (t.status !== 200 || !(t.daten.refresh_token || t.daten.access_token)) {
      console.warn('apple-widerruf: Code abgelehnt', t.status, t.daten.error || '');
      return { ok: false, grund: 'code_abgelehnt' };
    }

    // 2) Nur die Apple-ID trennen, die zum gelöschten Konto gehört
    const id = nutzdaten(t.daten.id_token);
    if (email && id.email && String(id.email).toLowerCase() !== String(email).toLowerCase()) {
      return { ok: false, grund: 'andere_apple_id' };
    }

    // 3) Widerrufen. Das Refresh-Token trennt die App von der Apple-ID.
    const token = t.daten.refresh_token || t.daten.access_token;
    const art = t.daten.refresh_token ? 'refresh_token' : 'access_token';
    const r = await formPost('/auth/revoke', { client_id: clientId, client_secret: secret, token, token_type_hint: art });
    if (r.status !== 200) {
      console.warn('apple-widerruf: Widerruf abgelehnt', r.status, r.daten.error || '');
      return { ok: false, grund: 'widerruf_abgelehnt' };
    }
    return { ok: true };
  } catch (e) {
    console.warn('apple-widerruf:', (e && e.name) || 'fehler');
    return { ok: false, grund: 'netz' };
  }
}

/* Hat das Konto je „Mit Apple anmelden“ genutzt? (apple ab 15.12.2026,
   loginVia für ältere Konten, deren letzte Fremd-Anmeldung Apple war) */
function appleKonto(rec) {
  return !!(rec && (rec.apple || rec.loginVia === 'apple'));
}

module.exports = { eingerichtet, widerrufen, appleKonto, _test: { clientSecret, leeren: () => { cache = { wert: null, bis: 0 }; } } };
