#!/usr/bin/env node
/**
 * werkzeug/apple-widerruf-test.js
 * ----------------------------------------------------------------------------
 * Prüft das Trennen von „Mit Apple anmelden“ beim Konto-Löschen ohne Netz:
 * ein eigener P-256-Schlüssel spielt den Apple-Schlüssel, Apples Token- und
 * Widerrufs-Adressen werden auf eine Attrappe umgebogen.
 *
 *   node werkzeug/apple-widerruf-test.js
 * ----------------------------------------------------------------------------
 */

const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const originalLoad = Module._load;

/* --- Speicher nachbauen --- */
const SPEICHER = {};
const ablage = (name) => ({
  get: async (k, o) => {
    const v = (SPEICHER[name] || {})[k];
    if (v == null) return null;
    return o && o.type === 'json' ? JSON.parse(JSON.stringify(v)) : (typeof v === 'string' ? v : JSON.stringify(v));
  },
  setJSON: async (k, v) => { (SPEICHER[name] ||= {})[k] = JSON.parse(JSON.stringify(v)); },
  set: async (k, v) => { (SPEICHER[name] ||= {})[k] = v; },
  delete: async (k) => { delete (SPEICHER[name] || {})[k]; },
  list: async ({ prefix } = {}) => ({ blobs: Object.keys(SPEICHER[name] || {})
    .filter((k) => !prefix || k.startsWith(prefix)).map((key) => ({ key })) }),
});
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  return originalLoad.call(this, anfrage, ...rest);
};

/* --- Apple-Attrappe --- */
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const b64u = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x))
  .toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let APPLE = { tokenStatus: 200, revokeStatus: 200, email: 'abc123@privaterelay.appleid.com', ohneRefresh: false };
let ABRUFE = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  const felder = Object.fromEntries(new URLSearchParams(opts.body || ''));
  ABRUFE.push({ url: u, felder });
  if (u === 'https://appleid.apple.com/auth/token') {
    if (APPLE.tokenStatus !== 200) return { status: APPLE.tokenStatus, text: async () => '{"error":"invalid_grant"}' };
    const idToken = b64u({ alg: 'none' }) + '.' + b64u({ iss: 'https://appleid.apple.com', sub: 'apfel-1', email: APPLE.email }) + '.x';
    const antwort = { access_token: 'zugang-1', id_token: idToken, token_type: 'Bearer' };
    if (!APPLE.ohneRefresh) antwort.refresh_token = 'erneuern-1';
    return { status: 200, text: async () => JSON.stringify(antwort) };
  }
  if (u === 'https://appleid.apple.com/auth/revoke') return { status: APPLE.revokeStatus, text: async () => '' };
  throw new Error('unerwarteter Abruf: ' + u);
};

const gruen = (t) => '\x1b[32m' + t + '\x1b[0m';
const rot = (t) => '\x1b[31m' + t + '\x1b[0m';
let fehler = 0;
const pruefe = (name, ok, d) => { if (!ok) fehler++; console.log('  ' + (ok ? gruen('✅') : rot('❌')) + ' ' + name.padEnd(56) + (d || '')); };

const apple = require(path.join(__dirname, '..', 'netlify', 'functions', 'lib', 'apple-widerruf.js'));
const { handler } = require(path.join(__dirname, '..', 'netlify', 'functions', 'account.js'));
const TOK = crypto.randomBytes(24).toString('hex');   // Form wie lib/kunden-token.js
const sha = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
const ruf = (body) => handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.0.0.' + Math.floor(Math.random() * 200) }, body: JSON.stringify(body) })
  .then((r) => ({ status: r.statusCode, d: JSON.parse(r.body || '{}') }));
const kontoAnlegen = (email, extra = {}) => {
  (SPEICHER.customers ||= {})['c:' + sha(email)] = { email, name: 'Test', tokens: { [TOK]: new Date().toISOString() }, addresses: [], ...extra };
};
const gibtKonto = (email) => !!(SPEICHER.customers || {})['c:' + sha(email)];
const einrichten = () => { process.env.APPLE_SIWA_KEY = PEM; process.env.APPLE_SIWA_KID = 'ABCDE12345'; apple._test.leeren(); };
const abbauen = () => { delete process.env.APPLE_SIWA_KEY; delete process.env.APPLE_SIWA_KID; apple._test.leeren(); };

(async () => {
  console.log('\nApple-Anmeldung beim Löschen trennen\n' + '─'.repeat(78) + '\n');

  console.log('1) Ohne Schlüssel');
  abbauen();
  pruefe('nicht eingerichtet', (await apple.eingerichtet()) === false);
  pruefe('Widerruf meldet nicht_eingerichtet', (await apple.widerrufen({ code: 'c0de-0000-1111', client: 'web' })).grund === 'nicht_eingerichtet');
  kontoAnlegen('a@example.org', { loginVia: 'apple' });
  let r = await ruf({ action: 'delete', email: 'a@example.org', token: TOK });
  pruefe('Apple-Konto löscht wie bisher sofort', r.status === 200 && r.d.appleGetrennt === null && !gibtKonto('a@example.org'));

  console.log('\n2) Client-Secret');
  einrichten();
  pruefe('eingerichtet', (await apple.eingerichtet()) === true);
  const jwt = apple._test.clientSecret({ key: crypto.createPrivateKey(PEM), kid: 'ABCDE12345' }, 'de.grillnchillfoodtruck.web');
  const [k, d, s] = jwt.split('.');
  const kopf = JSON.parse(Buffer.from(k, 'base64url')), daten = JSON.parse(Buffer.from(d, 'base64url'));
  pruefe('Kopf ES256 mit Schlüssel-ID', kopf.alg === 'ES256' && kopf.kid === 'ABCDE12345');
  pruefe('iss Team, aud Apple, sub Client', daten.iss === '99R8K7386U' && daten.aud === 'https://appleid.apple.com' && daten.sub === 'de.grillnchillfoodtruck.web');
  pruefe('läuft nach höchstens 5 Minuten ab', daten.exp - daten.iat === 300);
  pruefe('Signatur passt zum öffentlichen Schlüssel',
    crypto.verify('sha256', Buffer.from(k + '.' + d), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));

  console.log('\n3) Widerruf');
  ABRUFE = [];
  let w = await apple.widerrufen({ code: 'c0de-0000-1111', client: 'web', email: 'abc123@privaterelay.appleid.com' });
  pruefe('Web: ok', w.ok === true, JSON.stringify(w));
  pruefe('Web: Tausch mit Services-ID und Rücksprung', ABRUFE[0] && ABRUFE[0].felder.client_id === 'de.grillnchillfoodtruck.web'
    && ABRUFE[0].felder.redirect_uri === 'https://grillnchill-foodtruck.de/' && ABRUFE[0].felder.grant_type === 'authorization_code');
  pruefe('Web: Widerruf des Refresh-Tokens', ABRUFE[1] && ABRUFE[1].felder.token === 'erneuern-1' && ABRUFE[1].felder.token_type_hint === 'refresh_token');
  ABRUFE = [];
  w = await apple.widerrufen({ code: 'c0de-0000-2222', client: 'app', email: 'ABC123@privaterelay.appleid.com' });
  pruefe('App: ok, Bundle-ID, ohne Rücksprung', w.ok && ABRUFE[0].felder.client_id === 'de.grillnchillfoodtruck.app' && !('redirect_uri' in ABRUFE[0].felder));
  APPLE.ohneRefresh = true; ABRUFE = [];
  w = await apple.widerrufen({ code: 'c0de-0000-3333', client: 'app' });
  pruefe('ohne Refresh-Token: Zugangs-Token widerrufen', w.ok && ABRUFE[1].felder.token === 'zugang-1' && ABRUFE[1].felder.token_type_hint === 'access_token');
  APPLE.ohneRefresh = false;

  console.log('\n4) Abgelehnt');
  ABRUFE = [];
  w = await apple.widerrufen({ code: 'c0de-0000-1111', client: 'web', email: 'jemand@anders.de' });
  pruefe('andere Apple-ID wird nicht getrennt', w.grund === 'andere_apple_id' && ABRUFE.length === 1);
  pruefe('falscher Client', (await apple.widerrufen({ code: 'c0de-0000-1111', client: 'android' })).grund === 'falscher_client');
  pruefe('Code mit fremden Zeichen', (await apple.widerrufen({ code: 'a&b=c<script>', client: 'web' })).grund === 'code_abgelehnt');
  APPLE.tokenStatus = 400;
  pruefe('Apple lehnt Code ab', (await apple.widerrufen({ code: 'c0de-0000-1111', client: 'web' })).grund === 'code_abgelehnt');
  APPLE.tokenStatus = 200; APPLE.revokeStatus = 400;
  pruefe('Apple lehnt Widerruf ab', (await apple.widerrufen({ code: 'c0de-0000-1111', client: 'web' })).grund === 'widerruf_abgelehnt');
  APPLE.revokeStatus = 200;

  console.log('\n5) Konto löschen (account.js)');
  kontoAnlegen('b@example.org', { loginVia: 'apple' });
  r = await ruf({ action: 'delete', email: 'b@example.org', token: TOK });
  pruefe('Apple-Konto ohne Code: 409, Konto bleibt', r.status === 409 && r.d.error === 'apple_bestaetigen' && gibtKonto('b@example.org'));
  r = await ruf({ action: 'delete', email: 'b@example.org', token: 'falsch', ohneApple: true });
  pruefe('fremdes Token löscht nichts', r.status !== 200 && gibtKonto('b@example.org'));
  ABRUFE = [];
  APPLE.email = 'b@example.org';
  r = await ruf({ action: 'delete', email: 'b@example.org', token: TOK, appleCode: 'c0de-0000-4444', appleClient: 'web' });
  pruefe('mit Code: getrennt und gelöscht', r.status === 200 && r.d.appleGetrennt === true && !gibtKonto('b@example.org') && ABRUFE.length === 2);
  kontoAnlegen('c@example.org', { apple: true, loginVia: 'google' });
  r = await ruf({ action: 'delete', email: 'c@example.org', token: TOK, ohneApple: true });
  pruefe('ohne Apple: gelöscht, appleGetrennt false', r.status === 200 && r.d.appleGetrennt === false && !gibtKonto('c@example.org'));
  kontoAnlegen('d@example.org', { loginVia: 'apple' });
  APPLE.revokeStatus = 500;
  r = await ruf({ action: 'delete', email: 'd@example.org', token: TOK, appleCode: 'c0de-0000-5555', appleClient: 'web' });
  pruefe('Widerruf scheitert: trotzdem gelöscht', r.status === 200 && r.d.appleGetrennt === false && !gibtKonto('d@example.org'));
  APPLE.revokeStatus = 200;
  kontoAnlegen('e@example.org', { loginVia: 'google' });
  ABRUFE = [];
  r = await ruf({ action: 'delete', email: 'e@example.org', token: TOK });
  pruefe('Google-Konto: sofort gelöscht, kein Apple-Abruf', r.status === 200 && r.d.appleGetrennt === null && ABRUFE.length === 0);

  console.log('\n' + (fehler ? rot('ERGEBNIS: ❌ ' + fehler + ' Fehler') : gruen('ERGEBNIS: ✅ Apple wird getrennt, wenn möglich; gelöscht wird immer.')) + '\n');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
