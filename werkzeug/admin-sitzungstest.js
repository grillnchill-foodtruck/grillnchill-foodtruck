/**
 * werkzeug/admin-sitzungstest.js
 * ----------------------------------------------------------------------------
 * Prueft "angemeldet bleiben" im Admin-Tool gegen die echten Handler.
 *
 * Hintergrund: Der Browser legte dafuer frueher das Admin-Passwort im Klartext
 * in den localStorage – dreissig Tage, lesbar fuer jeden mit Zugriff aufs
 * Geraet. Jetzt merkt er sich einen Sitzungs-Token; das Passwort bleibt auf
 * dem Server. Siehe netlify/functions/lib/admin-sitzung.js.
 *
 * Seit Oktober 2026 gilt die Zwei-Faktor-Pflicht (lib/zweifaktor.js). Der Test
 * prueft deshalb zwei Betriebsarten:
 *   Teil A, wie live: Anmelden nur mit Passwort UND Code (team.js "anmelden").
 *     Der Token oeffnet alle Tueren, ein reines Passwort keine. Klemmt der
 *     Sitzungsspeicher, kommt niemand ohne Code herein.
 *   Teil B, Notschalter ZWEI_FAKTOR=aus: das alte Sicherheitsnetz. Das
 *     Passwort bleibt der Notweg, auch wenn der Speicher klemmt.
 * Teil C prueft im Quelltext, dass jede Anmeldestelle den Token aufloest; die
 * einzige Ausnahme ist "anmelden" in team.js, wo Passwort und Code geprueft
 * werden, bevor es eine Sitzung gibt.
 *
 * Aufruf:  node werkzeug/admin-sitzungstest.js
 * Ausgang: 0 = alles in Ordnung
 * ----------------------------------------------------------------------------
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const Module = require('module');
const FUNCS = path.join(__dirname, '..', 'netlify', 'functions');

const daten = new Map();
// Schalter fuer "Sitzungsspeicher klemmt". Er sitzt in der Attrappe selbst:
// lib/admin-sitzung.js holt getStore beim Laden per Destrukturierung, ein
// spaeteres Austauschen von getStore im Test wuerde dort nie ankommen.
let speicherKaputt = false;
const KAPUTT = { async get() { throw new Error('Speicher weg'); }, async setJSON() { throw new Error('Speicher weg'); },
  async delete() {}, async list() { return { blobs: [] }; } };
Module._resolveFilename = ((o) => function (r, ...a) {
  if (r === '@netlify/blobs') return '@netlify/blobs';
  return o.call(this, r, ...a);
})(Module._resolveFilename);
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', loaded: true, exports: { getStore: (o) => (speicherKaputt && o.name === 'sitzungen') ? KAPUTT : ({
  async get(k) { const v = daten.get(o.name + '|' + k); return v === undefined ? null : JSON.parse(v); },
  async setJSON(k, v) { daten.set(o.name + '|' + k, JSON.stringify(v)); },
  async delete(k) { daten.delete(o.name + '|' + k); },
  async list({ prefix } = {}) {
    return { blobs: [...daten.keys()].filter(k => k.startsWith(o.name + '|'))
      .map(k => k.slice(o.name.length + 1))
      .filter(k => !prefix || k.startsWith(prefix)).map(key => ({ key })) };
  },
}) } };
global.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

const PASSWORT = 'ein-sehr-langes-admin-passwort-2026';
process.env.ADMIN_PASSWORD = PASSWORT;
delete process.env.ZWEI_FAKTOR;   // Teil A laeuft wie live mit Zwei-Faktor-Pflicht

const team = require(path.join(FUNCS, 'team.js'));
const ordersList = require(path.join(FUNCS, 'orders-list.js'));
const revenue = require(path.join(FUNCS, 'revenue-stats.js'));
const shop = require(path.join(FUNCS, 'shop-status.js'));
const sitzung = require(path.join(FUNCS, 'lib', 'admin-sitzung.js'));
const zf = require(path.join(FUNCS, 'lib', 'zweifaktor.js'));

const post = (h, body) => h.handler({ httpMethod: 'POST', body: JSON.stringify(body), headers: {} });
const get = (h, q) => h.handler({ httpMethod: 'GET', queryStringParameters: q, headers: {} });
const body = (r) => { try { return JSON.parse(r.body); } catch (e) { return {}; } };
const zeile = (t, ok, extra = '') => { console.log('  ' + (ok ? '✅' : '❌') + ' ' + t.padEnd(50) + extra); return ok; };
// Der Test probiert absichtlich falsche Zugaenge. Damit die Anmeldebremse
// (5 Fehlversuche in 15 Minuten, lib/auth-guard.js) spaetere Pruefungen nicht
// verfaelscht, wird ihr Zaehler zwischen den Abschnitten geleert. Die Bremse
// selbst bleibt unveraendert.
const bremseLeeren = () => { for (const k of [...daten.keys()]) if (k.startsWith('authguard|')) daten.delete(k); };
const sitzungsSchluessel = (token) => 'sitzungen|s:' + crypto.createHash('sha256').update(token).digest('hex');
const codeJetzt = (geheim) => zf.hotp(zf.base32lesen(geheim), zf.schrittVon(Date.now()));
// Sitzungsspeicher klemmt: jeder Zugriff auf den Store "sitzungen" wirft
function mitKaputtemSpeicher(fn) {
  speicherKaputt = true;
  return Promise.resolve().then(fn).finally(() => { speicherKaputt = false; });
}

(async () => {
  let alles = true;

  /* ======================= Teil A: wie live (Zwei-Faktor) ======================= */
  console.log('\nTEIL A: mit Zwei-Faktor-Pflicht (wie live)');

  console.log('\n1) Anmelden mit Passwort und Code\n');
  let r = body(await post(team, { action: 'anmelden', password: PASSWORT }));
  alles &= zeile('Nur Passwort: Einrichtung des Codes verlangt', r.ok === false && r.schritt === 'einrichten' && !!r.geheim, r.schritt);
  r = body(await post(team, { action: 'anmelden', password: PASSWORT, einrichtung: r.einrichtung, code: codeJetzt(r.geheim) }));
  const token = r.token;
  alles &= zeile('Passwort und Code: Server gibt einen Token zurueck', r.ok === true && sitzung.istToken(token), String(token).slice(0, 18) + '…');
  alles &= zeile('Token ist NICHT das Passwort', token !== PASSWORT && !String(token).includes(PASSWORT));
  const abgelegt = JSON.stringify([...daten.entries()].filter(([k]) => k.startsWith('sitzungen|')));
  alles &= zeile('Passwort steht nirgends lesbar im Speicher', !abgelegt.includes(PASSWORT));
  alles &= zeile('Token selbst steht nicht im Speicher', !abgelegt.includes(token), 'abgelegt ist nur sein Hash');
  alles &= zeile('Sitzung traegt den Code-Vermerk', JSON.parse(daten.get(sitzungsSchluessel(token)) || '{}').zf === true);

  console.log('\n2) Der Token oeffnet alle Tueren\n');
  const mitToken = body(await get(ordersList, { password: token, days: '30' }));
  alles &= zeile('orders-list (GET)', !mitToken.error, JSON.stringify(mitToken).slice(0, 40));
  // revenue-stats braucht einen Zeitraum und ist nur fuer den Inhaber –
  // ein 200 belegt damit gleich, dass der Token die volle Rolle traegt.
  const rev = await post(revenue, { password: token, from: '2026-08-01', to: '2026-08-16' });
  alles &= zeile('revenue-stats (POST, nur Inhaber)', rev.statusCode === 200, 'HTTP ' + rev.statusCode);
  const sh = await post(shop, { password: token, action: 'get' });
  alles &= zeile('shop-status (POST)', sh.statusCode === 200, 'HTTP ' + sh.statusCode);
  const who = body(await post(team, { password: token, action: 'whoami' }));
  alles &= zeile('team whoami erkennt Rolle und Pflicht', who.role === 'superadmin' && who.zweiFaktor === true, JSON.stringify(who));

  console.log('\n3) Ein reines Passwort oeffnet keine Tuer mehr\n');
  bremseLeeren();
  const pw1 = await get(ordersList, { password: PASSWORT, days: '30' });
  alles &= zeile('orders-list mit Passwort abgewiesen', pw1.statusCode === 401, 'HTTP ' + pw1.statusCode);
  const pw2 = await post(team, { password: PASSWORT, action: 'whoami' });
  alles &= zeile('team whoami mit Passwort abgewiesen', pw2.statusCode === 401, 'HTTP ' + pw2.statusCode);
  const pw3 = await post(team, { password: PASSWORT, action: 'sitzung' });
  alles &= zeile('Sitzung ohne Code aus dem Passwort abgewiesen', pw3.statusCode === 401, 'HTTP ' + pw3.statusCode);
  const pw4 = await get(ordersList, { password: 'falsch', days: '30' });
  alles &= zeile('Falsches Passwort abgewiesen', pw4.statusCode === 401, 'HTTP ' + pw4.statusCode);

  console.log('\n4) Erfundene, alte und entwertete Tokens\n');
  bremseLeeren();
  const e1 = await get(ordersList, { password: 'gncs_' + 'a'.repeat(64), days: '30' });
  alles &= zeile('Erfundener Token abgewiesen', e1.statusCode === 401, 'HTTP ' + e1.statusCode);
  const ohneCode = await sitzung.erstelle(PASSWORT, { role: 'superadmin', name: 'Kubi' }, { zweiFaktor: false });
  const e2 = await get(ordersList, { password: ohneCode.token, days: '30' });
  alles &= zeile('Sitzung ohne Code-Vermerk abgewiesen', e2.statusCode === 401, 'HTTP ' + e2.statusCode);
  const t2 = (await sitzung.erstelle(PASSWORT, { role: 'superadmin', name: 'Kubi' }, { zweiFaktor: true })).token;
  const rec = JSON.parse(daten.get(sitzungsSchluessel(t2)));
  rec.exp = new Date(Date.now() - 1000).toISOString();
  daten.set(sitzungsSchluessel(t2), JSON.stringify(rec));
  const e3 = await get(ordersList, { password: t2, days: '30' });
  alles &= zeile('Abgelaufener Token abgewiesen', e3.statusCode === 401, 'HTTP ' + e3.statusCode);
  await post(team, { password: token, action: 'abmelden' });
  const e4 = await get(ordersList, { password: token, days: '30' });
  alles &= zeile('Nach Abmelden ist der Token wertlos', e4.statusCode === 401, 'HTTP ' + e4.statusCode);

  console.log('\n5) Speicher klemmt: niemand kommt ohne Code herein\n');
  bremseLeeren();
  const t3 = (await sitzung.erstelle(PASSWORT, { role: 'superadmin', name: 'Kubi' }, { zweiFaktor: true })).token;
  const [k1, k2] = await mitKaputtemSpeicher(async () => [
    await get(ordersList, { password: PASSWORT, days: '30' }),
    await get(ordersList, { password: t3, days: '30' }),
  ]);
  alles &= zeile('Passwort abgewiesen, kein Rueckfall', k1.statusCode === 401, 'HTTP ' + k1.statusCode);
  alles &= zeile('Token abgewiesen, solange der Speicher klemmt', k2.statusCode === 401, 'HTTP ' + k2.statusCode);
  const k3 = await get(ordersList, { password: t3, days: '30' });
  alles &= zeile('Danach gilt der Token wieder', k3.statusCode === 200, 'HTTP ' + k3.statusCode);

  /* ================ Teil B: Notschalter ZWEI_FAKTOR=aus ================ */
  process.env.ZWEI_FAKTOR = 'aus';
  bremseLeeren();
  console.log('\nTEIL B: Notschalter ZWEI_FAKTOR=aus (Passwort ist der Notweg)');

  console.log('\n6) Sitzung aus dem Passwort, Token und Passwort gelten beide\n');
  const tb = body(await post(team, { password: PASSWORT, action: 'sitzung' })).token;
  alles &= zeile('Server gibt einen Token zurueck', sitzung.istToken(tb), String(tb).slice(0, 18) + '…');
  const b1 = await get(ordersList, { password: tb, days: '30' });
  alles &= zeile('Token oeffnet orders-list', b1.statusCode === 200, 'HTTP ' + b1.statusCode);
  const whoB = body(await post(team, { password: tb, action: 'whoami' }));
  alles &= zeile('team whoami meldet den Notschalter', whoB.role === 'superadmin' && whoB.zweiFaktor === false, JSON.stringify(whoB));
  const b2 = await get(ordersList, { password: PASSWORT, days: '30' });
  alles &= zeile('Anmeldung mit Passwort', b2.statusCode === 200, 'HTTP ' + b2.statusCode);
  const b3 = await get(ordersList, { password: 'falsch', days: '30' });
  alles &= zeile('Falsches Passwort weiterhin abgewiesen', b3.statusCode === 401, 'HTTP ' + b3.statusCode);
  await post(team, { password: tb, action: 'abmelden' });
  const b4 = await get(ordersList, { password: tb, days: '30' });
  alles &= zeile('Nach Abmelden ist der Token wertlos', b4.statusCode === 401, 'HTTP ' + b4.statusCode);
  const b5 = await get(ordersList, { password: PASSWORT, days: '30' });
  alles &= zeile('Passwort danach weiterhin gueltig', b5.statusCode === 200, 'HTTP ' + b5.statusCode);

  console.log('\n7) Ausfallsicherheit: der Inhaber darf nie ausgesperrt werden\n');
  bremseLeeren();
  const b6 = await mitKaputtemSpeicher(() => get(ordersList, { password: PASSWORT, days: '30' }));
  alles &= zeile('Sitzungsspeicher gestoert: Passwort geht weiter', b6.statusCode === 200, 'HTTP ' + b6.statusCode);
  delete process.env.ZWEI_FAKTOR;

  /* ============== Teil C: alle Anmeldestellen im Quelltext ============== */
  console.log('\nTEIL C: alle Anmeldestellen sind umgestellt\n');
  // anmelden() in team.js ist der einzige Weg, der ein Passwort direkt prueft:
  // dort entsteht eine Sitzung erst nach dem Code. Nur dieser eine Block ist
  // ausgenommen; jede andere Stelle muss den Token zuerst aufloesen.
  const ohneAnmelden = (s) => s.replace(/async function anmelden\([\s\S]*?\n}\n/, '');
  const teamQuelle = fs.readFileSync(path.join(FUNCS, 'team.js'), 'utf-8');
  alles &= zeile('team.js: Passwort direkt nur in anmelden()', /async function anmelden\(/.test(teamQuelle)
    && /await authRole\(pw\)/.test(teamQuelle) && !/await auth(Role|Admin)\((?!await passwortAusSitzung)/.test(ohneAnmelden(teamQuelle)));
  const offen = fs.readdirSync(FUNCS).filter(f => f.endsWith('.js')).filter(f => {
    let s = fs.readFileSync(path.join(FUNCS, f), 'utf-8');
    if (f === 'team.js') s = ohneAnmelden(s);
    return /await auth(Role|Admin)\((?!await passwortAusSitzung)/.test(s);
  });
  alles &= zeile('Keine Anmeldestelle ohne Sitzungsaufloesung', offen.length === 0,
    offen.length ? offen.join(', ') : 'alle Functions');

  console.log('\n' + '─'.repeat(70));
  console.log(alles ? 'ERGEBNIS: ✅ Mit Code wirkt der Token ueberall, ohne Code nichts; mit Notschalter bleibt das Passwort der Notweg.'
                    : 'ERGEBNIS: ❌ siehe oben');
  process.exit(alles ? 0 : 1);
})();
