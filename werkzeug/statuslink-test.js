#!/usr/bin/env node
/**
 * werkzeug/statuslink-test.js
 * ----------------------------------------------------------------------------
 * Status-Knöpfe der Inhabermail und die Seite status-update gegen die echten
 * Handler, mit Speicher im Arbeitsspeicher und abgefangenem Netz:
 *
 *   node werkzeug/statuslink-test.js
 *
 * Geprüft: kein rohes Geheimnis und kein statusLinks in öffentlichen Antworten,
 * Links ohne order=, Token je Referenz und Status, Daten aus dem Speicher,
 * Escaping, CSP-Header, owner_notification nur intern.
 * Alle Werte sind erfunden. Echte Mails gehen keine raus.
 * ----------------------------------------------------------------------------
 */
const Module = require('module');
const path = require('path');
const F = path.join(__dirname, '..', 'netlify', 'functions');

const daten = new Map();
const ablage = (name) => ({
  async get(k, o) { if (speicherKaputt) throw new Error('Speicher gestört'); const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async getWithMetadata(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : { data: o && o.type === 'json' ? JSON.parse(v) : v, etag: '"e"', metadata: {} }; },
  async setJSON(k, v, o) { const id = name + '|' + k; if (o && o.onlyIfNew && daten.has(id)) return { modified: false }; daten.set(id, JSON.stringify(v)); return { modified: true, etag: '"e"' }; },
  async set(k, v) { daten.set(name + '|' + k, String(v)); return { modified: true }; },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const origLoad = Module._load;
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  if (anfrage === 'web-push') return { setVapidDetails() {}, sendNotification: async () => ({}) };
  return origLoad.call(this, anfrage, ...rest);
};

const GEHEIM = 'test-status-geheim-xyz';
Object.assign(process.env, {
  ADMIN_PASSWORD: 'kubi-test-passwort',
  BREVO_API_KEY: 'test-nicht-echt', BREVO_SENDER_EMAIL: 'test@example.org',
  OWNER_EMAIL: 'inhaber@example.org', STATUS_UPDATE_SECRET: GEHEIM,
  INTERNAL_HOOK_SECRET: 'test-intern-geheim',
  SITE_URL: 'https://example.org', URL: 'https://example.org',
});
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.ZWEI_FAKTOR;
delete process.env.NETLIFY_BLOBS_SITE_ID;

const netz = [];
let mail = null;
global.fetch = async (url, opts) => {
  const u = String(url);
  const body = (opts && opts.body) || '';
  netz.push({ url: u, body });
  if (u.includes('/.netlify/functions/send-email') && mail) {
    const headers = {};
    Object.entries((opts && opts.headers) || {}).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });
    const r = await mail.handler({ httpMethod: 'POST', headers, body });
    return { ok: r.statusCode < 300, status: r.statusCode, json: async () => JSON.parse(r.body), text: async () => r.body };
  }
  return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
};
const brevo = () => netz.filter((x) => x.url.includes('api.brevo.com')).map((x) => JSON.parse(x.body));
const statusMails = () => netz.filter((x) => x.url.includes('/.netlify/functions/send-email') && JSON.parse(x.body).type === 'status_update');
console.error = () => {}; console.warn = () => {};

mail = require(F + '/send-email.js');
const update = require(F + '/status-update.js');
const bremse = require(F + '/lib/bremse.js');
const { statusToken, pruefeStatusToken } = require(F + '/lib/statuslink.js');
let speicherKaputt = false;

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '\n   ' + info)); if (!b) fehler++; };
let ipZ = 1;
const ip = () => '10.7.0.' + (ipZ++ % 250);
const post = async (body, headers) => {
  const r = await mail.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': ip(), ...(headers || {}) }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d, raw: r.body };
};
const knopf = (ref, status, token, extra) => update.handler({
  httpMethod: 'GET', headers: { 'x-nf-client-connection-ip': ip() },
  queryStringParameters: Object.assign({ ref, status, token }, extra || {}),
});
const bestellung = (ref, name) => ({
  reference: ref, name: name || 'Lena Test', email: 'lena@example.org', phone: '0170 1234567',
  mode: 'pickup', payment: 'cash', items: [{ name: 'Classic Burger', qty: 2, price: 8, total: 16 }],
  cartSnapshot: { classic: { menuId: 'classic', qty: 2, double: false } }, subtotal: 16, total: 16,
});

(async () => {
  const refA = 'GNC-' + (Date.now() - 9000);
  const refB = 'GNC-' + (Date.now() - 8000);
  const refX = 'GNC-' + (Date.now() - 7000);

  /* 1 + 2: öffentliche Antwort und Inhabermail */
  netz.length = 0;
  let r = await post({ type: 'order_confirmation', order: bestellung(refA) });
  ok('Bestätigung (Barzahlung, von außen): 200, kein statusLinks, kein Geheimnis in der Antwort',
    r.s === 200 && !('statusLinks' in r.d) && !r.raw.includes(GEHEIM), r.raw);
  const ownerMail = brevo().find((m) => m.to && m.to[0].email === 'inhaber@example.org');
  const html = ownerMail ? ownerMail.htmlContent : '';
  ok('Inhabermail: Status-Links mit token=, ohne rohes Geheimnis, ohne order=',
    html.includes('/status-update?ref=' + refA) && html.includes('token=') && !html.includes(GEHEIM) && !html.includes('order='));
  const tokenA = statusToken(refA, 'preparing');
  ok('Inhabermail enthält genau den Token für Referenz und Status', html.includes('status=preparing&token=' + tokenA));
  r = await post({ type: 'order_confirmation', order: bestellung(refA) });
  ok('Zweiter Aufruf (doppelt): kein statusLinks, kein Geheimnis', r.s === 200 && r.d.duplicate === true && !('statusLinks' in r.d) && !r.raw.includes(GEHEIM));

  /* 3: gültiger Token */
  netz.length = 0;
  let g = await knopf(refA, 'preparing', tokenA);
  ok('Gültiger Token: Erfolgsseite und genau ein status_update-Aufruf',
    g.statusCode === 200 && g.body.includes('Status aktualisiert') && statusMails().length === 1, g.body.slice(0, 300));
  ok('Die Kundenmail ging an die gespeicherte Adresse', brevo().some((m) => m.to[0].email === 'lena@example.org'));

  /* 4: falsche Token */
  await post({ type: 'order_confirmation', order: bestellung(refB) });
  netz.length = 0;
  g = await knopf(refB, 'preparing', tokenA);
  ok('Token von Referenz A mit Referenz B: verweigert, keine Mail', g.body.includes('Zugriff verweigert') && statusMails().length === 0);
  g = await knopf(refA, 'delivered', tokenA);
  ok('Token für preparing mit status=delivered: verweigert, keine Mail', g.body.includes('Zugriff verweigert') && statusMails().length === 0);
  g = await knopf(refA, 'preparing', GEHEIM);
  ok('Rohes Geheimnis als Token: verweigert, keine Mail', g.body.includes('Zugriff verweigert') && statusMails().length === 0);
  g = await knopf(refA, 'preparing', '');
  ok('Ohne Token: verweigert', g.body.includes('Zugriff verweigert') && statusMails().length === 0);
  g = await knopf(refA, '<b>x</b>', tokenA);
  ok('Ungültiger Status: Seite ohne den rohen Wert', g.body.includes('Ungültiger Status') && !g.body.includes('<b>x</b>') && statusMails().length === 0);

  /* 5: Escaping */
  const refE = 'GNC-' + (Date.now() - 6000);
  await post({ type: 'order_confirmation', order: bestellung(refE, '<img src=x onerror=alert(1)>') });
  netz.length = 0;
  g = await knopf(refE, 'preparing', statusToken(refE, 'preparing'));
  ok('Name mit HTML: Erfolgsseite escapt (&lt;img, kein <img)', g.statusCode === 200 && g.body.includes('&lt;img') && !g.body.includes('<img'), g.body.slice(0, 600));

  /* 6: Header */
  const h = g.headers || {};
  ok('Antwort hat CSP mit default-src \'none\' und die übrigen Schutz-Header',
    /default-src 'none'/.test(h['Content-Security-Policy'] || '') && h['X-Content-Type-Options'] === 'nosniff'
    && h['Referrer-Policy'] === 'no-referrer' && h['Cache-Control'] === 'no-store' && h['X-Robots-Tag'] === 'noindex'
    && /frame-ancestors 'none'/.test(h['Content-Security-Policy']));

  /* 7: unbekannte Referenz */
  netz.length = 0;
  g = await knopf(refX, 'preparing', statusToken(refX, 'preparing'));
  ok('Unbekannte Referenz mit gültigem Token: „Bestellung nicht gefunden“, keine Mail', g.body.includes('Bestellung nicht gefunden') && statusMails().length === 0);
  g = await knopf('GNC-1"><script>', 'preparing', 'x');
  ok('Referenz mit Sonderzeichen: verweigert, nicht in der Seite', g.body.includes('Zugriff verweigert') && !g.body.includes('<script>'));

  /* 8: owner_notification */
  r = await post({ type: 'owner_notification', order: bestellung('GNC-' + (Date.now() - 5000)) });
  ok('owner_notification von außen: 403', r.s === 403);
  r = await post({ type: 'owner_notification', order: bestellung('GNC-' + (Date.now() - 4000)) }, bremse.internHeader());
  ok('owner_notification intern: 200, ohne statusLinks', r.s === 200 && !('statusLinks' in r.d) && !r.raw.includes(GEHEIM));

  /* 9: fremder order-Parameter */
  netz.length = 0;
  g = await knopf(refA, 'preparing', tokenA, { order: JSON.stringify({ name: 'Fremd Erfunden', email: 'fremd@example.net' }) });
  ok('URL-Parameter order wird ignoriert: gespeicherter Name und Adresse',
    g.body.includes('Lena Test') && !g.body.includes('Fremd') && brevo().every((m) => m.to[0].email !== 'fremd@example.net'));

  /* Nachbesserung: Token-Prüfung wirft nie, eigene Seite bei Lesefehler */
  netz.length = 0;
  let wirft = false, erg;
  try { erg = await knopf(refA, 'preparing', 'ä' + 'a'.repeat(31)); } catch (e) { wirft = true; }
  ok('Nicht-ASCII-Token (32 Zeichen, 33 Bytes): verweigert, keine Ausnahme', !wirft && erg.body.includes('Zugriff verweigert') && statusMails().length === 0);
  wirft = false;
  try { [undefined, null, 5, {}, [], 'x'].forEach((t) => { if (pruefeStatusToken(refA, 'preparing', t) !== false) throw new Error('nicht false'); }); } catch (e) { wirft = true; }
  ok('pruefeStatusToken wirft bei keiner Eingabe und liefert false', !wirft);
  const geheimAlt = process.env.STATUS_UPDATE_SECRET;
  process.env.STATUS_UPDATE_SECRET = '';
  ok('Ohne STATUS_UPDATE_SECRET: Prüfung false, Seite verweigert',
    pruefeStatusToken(refA, 'preparing', tokenA) === false && (await knopf(refA, 'preparing', tokenA)).body.includes('Zugriff verweigert') && statusMails().length === 0);
  process.env.STATUS_UPDATE_SECRET = geheimAlt;
  speicherKaputt = true;
  netz.length = 0;
  g = await knopf(refA, 'preparing', tokenA);
  speicherKaputt = false;
  ok('Lesefehler im Speicher: eigene Seite, nicht "nicht gefunden", keine Mail',
    g.body.includes('konnte nicht geladen werden') && !g.body.includes('nicht gefunden') && statusMails().length === 0);

  /* Nachbesserung I3: order-status setzt den Status über das Geheimnis nur intern */
  const os = require(F + '/order-status.js');
  const setzen = async (body, headers) => {
    const rr = await os.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': ip(), ...(headers || {}) }, body: JSON.stringify(body) });
    let d = {}; try { d = JSON.parse(rr.body); } catch (e) {}
    return { s: rr.statusCode, d };
  };
  const fstate = (ref) => (JSON.parse(daten.get('orders|o:' + ref) || '{}')).fstate;
  let s1 = await setzen({ action: 'set', secret: GEHEIM, reference: refB, state: 'ready_for_pickup' });
  ok('order-status set mit richtigem Geheimnis, ohne internen Header: 401, Status unverändert',
    s1.s === 401 && fstate(refB) !== 'ready_for_pickup', JSON.stringify(s1));
  s1 = await setzen({ action: 'set', secret: GEHEIM, reference: refB, state: 'on_the_way' }, { 'x-gnc-intern': 'a'.repeat(64) });
  ok('… mit gefälschtem internen Header: 401', s1.s === 401 && fstate(refB) !== 'on_the_way', JSON.stringify(s1));
  s1 = await setzen({ action: 'set', secret: 'falsch-' + GEHEIM, reference: refB, state: 'picked_up' }, bremse.internHeader());
  ok('… intern, aber falsches Geheimnis: 401', s1.s === 401 && fstate(refB) !== 'picked_up', JSON.stringify(s1));
  s1 = await setzen({ action: 'set', secret: GEHEIM, reference: refB, state: 'ready_for_pickup' }, bremse.internHeader());
  ok('… mit internHeader() und richtigem Geheimnis: 200, Status gesetzt',
    s1.s === 200 && s1.d.state === 'ready_for_pickup' && fstate(refB) === 'ready_for_pickup', JSON.stringify(s1));
  const sitzung = require(F + '/lib/admin-sitzung.js');
  const kubi = await sitzung.erstelle('kubi-test-passwort', { role: 'superadmin', name: 'Kubi' }, { zweiFaktor: true });
  s1 = await setzen({ action: 'set', password: kubi.token, reference: refB, state: 'picked_up' });
  ok('… Team-Weg mit Sitzung bleibt unverändert: 200', s1.s === 200 && fstate(refB) === 'picked_up', JSON.stringify(s1));

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})();
