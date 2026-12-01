#!/usr/bin/env node
/**
 * werkzeug/dienstplan-test.js
 * Dienstplan: Team-Login je Person (Zeiterfassung 4a). Nur Admins sehen und setzen die Zuordnung, ein Login gehört
 * zu höchstens einer Person, und nur Zugänge aus dem Store team sind erlaubt.
 * Teil Personal: Speichern nur mit der geladenen Version (400 version, 409 geaendert), danach geht die Liste ans Office
 * (höchstens 1,5 Sekunden), lesen liefert Admins version und kosten aus dem Office, allen anderen nichts davon. Die Kosten fragt
 * der Shop mit dem Login des Admins an (der Zugang mit dem Admin-Passwort als _admin-passwort); sperrt das Office sie, weil der
 * Inhaber den Login nicht freigegeben hat, geht die Antwort ohne Löhne unverändert an die Seite.
 *   node werkzeug/dienstplan-test.js
 */
const Module = require('module');
const path = require('path');
const crypto = require('crypto');

const F = path.join(__dirname, '..', 'netlify', 'functions');
const daten = new Map();
const marke = new Map();   // Schlüssel -> ETag wie @netlify/blobs (onlyIfMatch, onlyIfNew)
const meta = new Map();    // Schlüssel -> Metadaten wie @netlify/blobs ({} ohne)
let etag = 0;
const store = (name) => ({
  async get(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async getWithMetadata(k, o) {
    const v = daten.get(name + '|' + k);
    return v === undefined ? null : { data: o && o.type === 'json' ? JSON.parse(v) : v, etag: marke.get(name + '|' + k), metadata: meta.get(name + '|' + k) || {} };
  },
  async setJSON(k, v, o) {
    const key = name + '|' + k;
    if (o && ((o.onlyIfNew && daten.has(key)) || (o.onlyIfMatch && marke.get(key) !== o.onlyIfMatch))) return { modified: false };
    daten.set(key, JSON.stringify(v)); meta.set(key, (o && o.metadata) || {}); marke.set(key, 'e' + (++etag)); return { modified: true, etag: marke.get(key) };
  },
  async set(k, v, o) { daten.set(name + '|' + k, String(v)); meta.set(name + '|' + k, (o && o.metadata) || {}); },
  async delete(k) { daten.delete(name + '|' + k); meta.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
const G = 'office-zeit-testgeheimnis-0123456789-abcdef';
Object.assign(process.env, { ADMIN_PASSWORD: 'kubi-test-passwort', OFFICE_URL: 'https://office.test', OFFICE_ZEIT_SECRET: G });
delete process.env.ZWEI_FAKTOR;
delete process.env.NETLIFY_BLOBS_SITE_ID;
const LOG = [];
console.error = (...x) => LOG.push(x.map(String).join(' '));

// Office im Test wie in office-plan-test.js: prüft die Signatur, merkt sich jede Anfrage
const anfragen = [];
const KOSTEN = { montag: '2027-01-04', heute: '2027-01-05', gutschrift_min: 5, aufschlag: { minijob: 31, sonst: 21 }, personen: [], monate: [] };
let antwort = (d) => ({ status: 200, body: d.aktion === 'kosten' ? { ok: true, ...KOSTEN } : { ok: true, version: d.version } });
const zuletzt = () => anfragen[anfragen.length - 1] || { d: {} };
global.fetch = async (url, o) => {
  const sigOk = crypto.createHmac('sha256', G).update(o.headers['x-gnc-zeit'] + '.' + o.body).digest('base64url') === o.headers['x-gnc-signatur'];
  const d = JSON.parse(o.body);
  anfragen.push({ url, d, sigOk });
  const a = antwort(d);
  if (a.wirft) throw new Error('getaddrinfo ENOTFOUND office.test');
  if (a.haengt) return new Promise((_, nein) => { const wach = setTimeout(() => {}, 10000); o.signal.addEventListener('abort', () => { clearTimeout(wach); nein(o.signal.reason); }); });
  return { ok: a.status < 400, status: a.status, json: async () => a.body };
};

const zf = require(F + '/lib/zweifaktor.js');
const team = require(F + '/team.js');
const dienstplan = require(F + '/dienstplan.js');

let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info))); };
let ip = 1;
const call = async (h, body) => {
  const r = await h.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.3.0.' + (ip++ % 250) }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d };
};
const code = (geheim) => zf.hotp(zf.base32lesen(geheim), zf.schrittVon(Date.now()));
async function sitzung(pw) {
  let r = await call(team, { action: 'anmelden', password: pw });
  r = await call(team, { action: 'anmelden', password: pw, einrichtung: r.d.einrichtung, code: code(r.d.geheim) });
  return r.d.token;
}

(async () => {
  const kubi = await sitzung('kubi-test-passwort');
  await call(team, { action: 'add', password: kubi, name: 'Ali Test', staffPassword: 'ali-sesam-truck-42' });
  await call(team, { action: 'add', password: kubi, name: 'Bea Test', staffPassword: 'bea-sesam-truck-42' });
  const ali = await sitzung('ali-sesam-truck-42');
  const woche = '2027-01-04';

  let r = await call(dienstplan, { password: kubi, action: 'personal', personal: [{ name: 'Ali', farbe: '#E85A24', login: 'ali-test' }, { name: 'Bea', farbe: '#6DBE45' }] });
  ok('Speichern ohne Version: 400 version mit Hinweis, nichts gespeichert, nichts ans Office', r.s === 400 && r.d.error === 'version' && /neu/.test(r.d.hint) && !/[\u2013\u2014]/.test(r.d.hint)
    && !daten.has('dienstplan|personal') && !anfragen.length, r.d);
  ok('Version nur als ganze Zahl ab 0', (await call(dienstplan, { password: kubi, action: 'personal', personal: [], version: '0' })).d.error === 'version'
    && (await call(dienstplan, { password: kubi, action: 'personal', personal: [], version: -1 })).d.error === 'version' && !anfragen.length);
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 0, personal: [{ name: 'Ali', farbe: '#E85A24', login: 'ali-test' }, { name: 'Bea', farbe: '#6DBE45' }] });
  ok('Admin speichert Personal mit Team-Login', r.s === 200 && r.d.personal[0].login === 'ali-test' && !('login' in r.d.personal[1]));
  let a = zuletzt();
  ok('Nach dem Speichern: Version 1, Liste geht signiert ans Office (Aktion personal, mit Login und Rolle)', r.d.version === 1 && anfragen.length === 1 && a.sigOk
    && a.d.aktion === 'personal' && a.d.v === 1 && a.d.version === 1 && JSON.stringify(a.d.personen) === JSON.stringify([
      { id: r.d.personal[0].id, name: 'Ali', farbe: '#E85A24', login: 'ali-test', rolle: 'staff' }, { id: r.d.personal[1].id, name: 'Bea', farbe: '#6DBE45', login: null, rolle: null }]), a.d);
  r = await call(dienstplan, { password: kubi, action: 'lesen', woche });
  a = zuletzt();
  ok('Admin liest Personal mit Login und die Liste der Zugänge', r.d.personal[0].login === 'ali-test'
    && JSON.stringify(r.d.logins) === JSON.stringify([{ login: 'ali-test', name: 'Ali Test' }, { login: 'bea-test', name: 'Bea Test' }]), r.d.logins);
  ok('Admin liest dazu Version und Kosten der Woche vom Office (Aktion kosten, montag, login)', r.d.version === 1 && JSON.stringify(r.d.kosten) === JSON.stringify({ ok: true, ...KOSTEN })
    && a.sigOk && a.d.aktion === 'kosten' && a.d.montag === woche && Object.keys(a.d).sort().join() === 'aktion,login,montag,v', { version: r.d.version, kosten: r.d.kosten, an: a.d });
  ok('Zugang mit dem Admin-Passwort fragt als _admin-passwort, das kein Team-Login sein kann (slug ersetzt den Unterstrich)', a.d.login === '_admin-passwort'
    && zf.slug('_admin-passwort') === '-admin-passwort', a.d.login);
  let vorher = anfragen.length;
  r = await call(dienstplan, { password: ali, action: 'lesen', woche });
  ok('Mitarbeiter sieht den Plan ohne Logins und ohne Zugangsliste', r.s === 200 && r.d.personal.every((p) => !('login' in p)) && !('logins' in r.d));
  ok('Mitarbeiter bekommt weder Version noch Kosten, das Office wird nicht gefragt', !('version' in r.d) && !('kosten' in r.d) && anfragen.length === vorher, r.d);
  // Admin mit eigenem Team-Zugang: fragt mit seinem Login. Das Office sperrt die Kosten, solange der Inhaber ihn nicht freigibt.
  await call(team, { action: 'add', password: kubi, name: 'Büro Test', staffPassword: 'buero-sesam-truck-42', role: 'admin' });
  const buero = await sitzung('buero-sesam-truck-42');
  const normal = antwort;
  antwort = (d) => (d.aktion === 'kosten' && d.login !== '_admin-passwort' ? { status: 200, body: { montag: d.montag, gesperrt: true, ok: true } } : normal(d));
  r = await call(dienstplan, { password: buero, action: 'lesen', woche });
  a = zuletzt();
  ok('Admin mit eigenem Team-Zugang fragt die Kosten mit seinem Login (büro-test)', r.s === 200 && r.d.rolle === 'admin' && a.sigOk && a.d.aktion === 'kosten'
    && a.d.login === 'büro-test' && a.d.login === zf.slug('Büro Test'), a.d);
  ok('Office sperrt die Kosten (Login nicht freigegeben): lesen reicht gesperrt ohne Löhne durch, Version und Logins bleiben', r.d.version === 1
    && JSON.stringify(r.d.kosten) === JSON.stringify({ montag: woche, gesperrt: true, ok: true }) && r.d.logins.length === 3, r.d.kosten);
  antwort = normal;
  const id = (await call(dienstplan, { password: kubi, action: 'lesen', woche })).d.personal[0].id;
  vorher = anfragen.length;
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 1, personal: [{ id, name: 'Ali', farbe: '#E85A24', login: 'ali-test' }, { name: 'Bea', farbe: '#6DBE45', login: 'ali-test' }] });
  ok('Ein Login gehört zu höchstens einer Person (400)', r.s === 400 && r.d.error === 'login_doppelt' && !/[–—]/.test(r.d.hint));
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 1, personal: [{ id, name: 'Ali', farbe: '#E85A24', login: 'gibt-es-nicht' }] });
  ok('Nur vorhandene Team-Zugänge (400)', r.s === 400 && r.d.error === 'login_unbekannt');
  ok('Name über 40 Zeichen 400 name, Farbe nicht #RRGGBB 400 farbe, jeweils mit Hinweis',
    (await call(dienstplan, { password: kubi, action: 'personal', version: 1, personal: [{ id, name: 'x'.repeat(41), farbe: '#E85A24' }] })).d.error === 'name'
    && (await call(dienstplan, { password: kubi, action: 'personal', version: 1, personal: [{ id, name: 'Ali', farbe: 'rot' }] })).d.hint === 'Die Farbe muss im Format #RRGGBB sein.'
    && anfragen.length === vorher);
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 0, personal: [{ id, name: 'Ali alt', farbe: '#E85A24' }] });
  ok('Veraltete Version: 409 geaendert mit aktueller Liste und Version, nichts gespeichert, nichts ans Office', r.s === 409 && r.d.error === 'geaendert'
    && r.d.hint === 'Inzwischen geändert, bitte noch einmal.' && r.d.version === 1 && r.d.personal[0].name === 'Ali' && r.d.personal[0].login === 'ali-test'
    && JSON.parse(daten.get('dienstplan|personal'))[0].name === 'Ali' && anfragen.length === vorher, r.d);
  r = await call(dienstplan, { password: kubi, action: 'lesen', woche });
  ok('Nach den Fehlern bleibt die alte Zuordnung', r.d.personal[0].login === 'ali-test' && r.d.personal[0].id === id);
  // Verbindung zu zeit.js: dort gilt login === slug(Name des Zugangs), also ohne das Präfix u:
  const gespeichert = (await dienstplan.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.3.9.9' }, body: JSON.stringify({ password: kubi, action: 'lesen', woche }) }));
  const pl = JSON.parse(gespeichert.body).personal;
  ok('Gespeichertes login ist slug(Zugangsname) und zeit.js findet die Person', zf.slug('Ali Test') === 'ali-test' && (pl.find((p) => p.login === zf.slug('Ali Test')) || {}).name === 'Ali');
  ok('Mitarbeiter darf das Personal nicht ändern (403)', (await call(dienstplan, { password: ali, action: 'personal', personal: [], version: 1 })).s === 403);

  /* ---- Office langsam oder weg ---- */
  const liste = JSON.parse(daten.get('dienstplan|personal'));
  antwort = () => ({ haengt: true });
  let t0 = Date.now();
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 1, personal: [...liste, { name: 'Cem', farbe: '#4FA3D1' }] });
  let dauer = Date.now() - t0;
  ok('Office antwortet nicht: nach 1,5 Sekunden gespeichert (Version 2)', r.s === 200 && r.d.version === 2 && r.d.personal.length === 3 && dauer >= 1400 && dauer < 2500
    && meta.get('dienstplan|personal').version === 2, { dauer, s: r.s, version: r.d.version });
  t0 = Date.now();
  r = await call(dienstplan, { password: kubi, action: 'lesen', woche });
  dauer = Date.now() - t0;
  ok('Office antwortet nicht: lesen nach 1,5 Sekunden ohne kosten, mit Version', r.s === 200 && !('kosten' in r.d) && r.d.version === 2 && dauer >= 1400 && dauer < 2500, { dauer, kosten: r.d.kosten });
  antwort = () => ({ wirft: true });
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 2, personal: liste });
  ok('Office nicht erreichbar: trotzdem gespeichert (Version 3)', r.s === 200 && r.d.version === 3 && JSON.parse(daten.get('dienstplan|personal')).length === 2);
  ok('Office nicht erreichbar: lesen ohne kosten', !('kosten' in (await call(dienstplan, { password: kubi, action: 'lesen', woche })).d));
  antwort = () => ({ status: 400, body: { ok: false, fehler: 'personal' } });
  r = await call(dienstplan, { password: kubi, action: 'personal', version: 3, personal: liste });
  ok('Office lehnt die Liste ab: trotzdem gespeichert, Grund steht im Log', r.s === 200 && r.d.version === 4
    && LOG.some((z) => z.startsWith('personal-liste: Office nimmt die Liste nicht an 400 personal')), LOG.slice(-3));
  antwort = () => ({ status: 400, body: { ok: false, fehler: 'aktion' } });
  ok('Office kennt die Aktion kosten noch nicht: lesen ohne kosten', !('kosten' in (await call(dienstplan, { password: kubi, action: 'lesen', woche })).d));
  ok('Jede Anfrage ans Office ist signiert', anfragen.length >= 8 && anfragen.every((x) => x.sigOk), anfragen.length);

  console.log('\n' + (fehler ? '❌ ' + fehler + ' von ' + n + ' Prüfungen fehlgeschlagen' : '✅ Alle ' + n + ' Prüfungen grün'));
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.log('Absturz:', e && e.stack); process.exit(1); });
