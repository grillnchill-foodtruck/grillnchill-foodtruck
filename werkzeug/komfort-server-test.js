#!/usr/bin/env node
/**
 * werkzeug/komfort-server-test.js
 * ----------------------------------------------------------------------------
 * Paket 4 „Komfort“, Server-Teil. Läuft gegen die echten Handler, mit Speicher
 * im Arbeitsspeicher (bedingtes Schreiben wie Netlify Blobs) und abgefangenem
 * Netz (Brevo, Telegram):
 *
 *   node werkzeug/komfort-server-test.js
 *
 *   E4  Gruppenbestellung: gleichzeitige Beiträge gehen nicht verloren, die
 *       Grenze von 30 hält, Schließen und Beitragen kommen sich nicht in die Quere
 *   D7  Derselbe Beitrag zweimal gesendet (Netzfehler) zählt einmal
 *   A7  Telegram-Bestellalarm: höchstens 4096 Zeichen, Betrag und Zahlart bleiben
 *       stehen, abgelehntes HTML geht als einfacher Text noch einmal raus
 *   A10 Catering-Mail: Betreff ohne Entities und ohne Zeilenumbruch, Umbrüche
 *       in Nachricht und Notiz bleiben erhalten
 *   A11 Geburtstagsmail und Dauerauftrag-Erinnerung geben Werte sicher aus,
 *       standing-orders prüft Artikel beim Anlegen
 *
 * Alle Werte sind erfunden. Echte Mails und Nachrichten gibt es nicht.
 * ----------------------------------------------------------------------------
 */
const Module = require('module');
const crypto = require('crypto');
const path = require('path');
const F = path.join(__dirname, '..', 'netlify', 'functions');

/* ---- Speicher mit ETags, Zugriffe brauchen Zeit wie im Netz ---------------- */
const daten = new Map();   // 'store|key' -> { v, etag }
let etagZ = 0;
const kurz = () => new Promise((r) => setTimeout(r, Math.random() * 4));
const ablage = (name) => ({
  async get(k, o) { await kurz(); const e = daten.get(name + '|' + k); return !e ? null : (o && o.type === 'json' ? JSON.parse(e.v) : e.v); },
  async getWithMetadata(k, o) { await kurz(); const e = daten.get(name + '|' + k); return !e ? null : { data: o && o.type === 'json' ? JSON.parse(e.v) : e.v, etag: e.etag, metadata: {} }; },
  async setJSON(k, v, o) {
    await kurz();
    const id = name + '|' + k, da = daten.get(id);
    if (o && o.onlyIfNew && da) return { modified: false };
    if (o && o.onlyIfMatch && (!da || da.etag !== o.onlyIfMatch)) return { modified: false };
    const etag = '"e' + (++etagZ) + '"';
    daten.set(id, { v: JSON.stringify(v), etag });
    return { modified: true, etag };
  },
  async set(k, v) { daten.set(name + '|' + k, { v: String(v), etag: '"e' + (++etagZ) + '"' }); return { modified: true }; },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const lies = (name, k) => { const e = daten.get(name + '|' + k); return e ? JSON.parse(e.v) : null; };
const lege = (name, k, v) => daten.set(name + '|' + k, { v: JSON.stringify(v), etag: '"e' + (++etagZ) + '"' });
const origLoad = Module._load;
Module._load = function (anfrage, ...rest) {
  if (anfrage === '@netlify/blobs') return { getStore: (o) => ablage(typeof o === 'string' ? o : o.name) };
  if (anfrage === 'web-push') return { setVapidDetails() {}, sendNotification: async () => ({}) };
  return origLoad.call(this, anfrage, ...rest);
};
Object.assign(process.env, {
  ADMIN_PASSWORD: 'kubi-test-passwort',
  BREVO_API_KEY: 'test-nicht-echt', BREVO_SENDER_EMAIL: 'test@example.org',
  OWNER_EMAIL: 'inhaber@example.org', STATUS_UPDATE_SECRET: 'test-status-geheim',
  INTERNAL_HOOK_SECRET: 'test-intern-geheim',
  TELEGRAM_BOT_TOKEN: 'test-bot', TELEGRAM_CHAT_ID: '42',
  SITE_URL: 'https://example.org', URL: 'https://example.org',
});
for (const k of ['ZWEI_FAKTOR', 'NETLIFY_BLOBS_SITE_ID', 'LOYALTY_TRUST_CASH', 'TURNSTILE_SECRET', 'STATUS_SECRET']) delete process.env[k];

/* ---- Netz ------------------------------------------------------------------ */
const mails = [], telegramm = [];
let telegramAntwort = () => 200;   // (body) => HTTP-Status
global.fetch = async (url, opts) => {
  const u = String(url), body = (opts && opts.body) ? JSON.parse(opts.body) : {};
  if (u.includes('api.telegram.org')) {
    const status = telegramAntwort(body);
    telegramm.push({ ...body, status });
    return { ok: status === 200, status, json: async () => ({ ok: status === 200 }), text: async () => '' };
  }
  if (u.includes('api.brevo.com')) mails.push(body);
  return { ok: true, status: 200, json: async () => ({ messageId: 'm' }), text: async () => '' };
};
console.error = () => {}; console.warn = () => {};
const log = console.log;

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '\n   ' + (typeof info === 'string' ? info : JSON.stringify(info)).slice(0, 600))); if (!b) fehler++; };
let ipZ = 1;
const call = async (h, body) => {
  const r = await h.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.8.' + Math.floor(ipZ / 250) + '.' + (ipZ++ % 250) }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d };
};
const SK = require(path.join(__dirname, '..', 'speisekarte.js'));

(async () => {
  /* ======================= E4 / D7: Gruppenbestellung ======================= */
  log('\nE4  Gleichzeitige Beiträge');
  const gruppe = require(F + '/group-order.js');
  const beitrag = (id, person, extra) => ({ action: 'add', id, person, entries: { classic: { menuId: 'classic', qty: 1 } }, lines: [{ name: 'Classic Burger', qty: 1 }], total: 8, ...(extra || {}) });
  const neu = async (host) => (await call(gruppe, { action: 'create', host })).d;
  const inGruppe = (id) => lies('groups', 'g:' + id).contributions;

  let g = await neu('Büro A');
  const namen = Array.from({ length: 12 }, (_, i) => 'Person ' + (i + 1));
  let r = await Promise.all(namen.map((p) => call(gruppe, beitrag(g.id, p))));
  ok('12 Beiträge gleichzeitig: alle 200 und alle gespeichert', r.every((x) => x.s === 200) && namen.every((p) => inGruppe(g.id).some((c) => c.person === p)) && inGruppe(g.id).length === 12, r.map((x) => x.s).join(' ') + ' / ' + inGruppe(g.id).map((c) => c.person).join(', '));

  g = await neu('Büro B');
  r = await Promise.all(Array.from({ length: 34 }, (_, i) => call(gruppe, beitrag(g.id, 'P' + i))));
  ok('34 gleichzeitig: genau 30 gespeichert, der Rest bekommt „voll“', inGruppe(g.id).length === 30 && r.filter((x) => x.s === 200).length === 30 && r.filter((x) => x.s === 409 && x.d.error === 'full').length === 4, inGruppe(g.id).length + ' / ' + r.map((x) => x.s + (x.d.error || '')).join(' '));

  g = await neu('Büro C');
  r = await Promise.all([call(gruppe, beitrag(g.id, 'Ada')), call(gruppe, { action: 'close', id: g.id, hostKey: g.hostKey }), call(gruppe, beitrag(g.id, 'Ben'))]);
  let st = lies('groups', 'g:' + g.id);
  ok('Schließen und Beitragen gleichzeitig: Gruppe ist zu', st.status === 'closed', st);
  ok('… und jeder mit „OK“ steht auch drin, die anderen hören „geschlossen“', [[r[0], 'Ada'], [r[2], 'Ben']].every(([x, p]) => (x.s === 200) === st.contributions.some((c) => c.person === p) && (x.s === 200 || x.d.error === 'closed')), r.map((x) => x.s));
  ok('Schließen mit falschem Gastgeber-Schlüssel bleibt 403', (await call(gruppe, { action: 'close', id: g.id, hostKey: 'FALSCH' })).s === 403);

  log('\nD7  Derselbe Beitrag zweimal');
  g = await neu('Büro D');
  const bid = 'b-0123456789abcdef';
  r = await Promise.all([call(gruppe, beitrag(g.id, 'Cem', { bid })), call(gruppe, beitrag(g.id, 'Cem', { bid }))]);
  ok('Gleiche Kennung gleichzeitig: beide 200, ein Beitrag', r.every((x) => x.s === 200) && inGruppe(g.id).length === 1, inGruppe(g.id));
  r = await call(gruppe, beitrag(g.id, 'Cem', { bid, entries: { cheese: { menuId: 'cheese', qty: 2 } }, lines: [{ name: 'Cheeseburger', qty: 2 }] }));
  ok('Gleiche Kennung, Auswahl inzwischen geändert: der letzte Stand zählt', r.s === 200 && inGruppe(g.id).length === 1 && inGruppe(g.id)[0].entries.cheese.qty === 2 && !inGruppe(g.id)[0].entries.classic, inGruppe(g.id));
  ok('Die Kennung steht nicht in der Antwort', !JSON.stringify(r.d).includes(bid));
  await call(gruppe, beitrag(g.id, 'Cem'));
  await call(gruppe, beitrag(g.id, 'Cem', { bid: 'zu kurz' }));
  ok('Ohne oder mit ungültiger Kennung zählt jeder Beitrag wie bisher', inGruppe(g.id).length === 3 && !('bid' in inGruppe(g.id)[2]), inGruppe(g.id));
  await call(gruppe, { action: 'close', id: g.id, hostKey: g.hostKey });
  r = await call(gruppe, beitrag(g.id, 'Cem', { bid, entries: { cheese: { menuId: 'cheese', qty: 2 } }, lines: [{ name: 'Cheeseburger', qty: 2 }] }));
  ok('Nach dem Schließen: Wiederholung eines angekommenen Beitrags ist OK', r.s === 200 && inGruppe(g.id).length === 3, r);
  r = await call(gruppe, beitrag(g.id, 'Cem', { bid }));
  ok('Nach dem Schließen: Änderung wird abgelehnt', r.s === 409 && r.d.error === 'closed', r);

  // Nachreichen: „Deine neue Auswahl kommt dazu“ (grp.sent_again)
  g = await neu('Büro E');
  await call(gruppe, beitrag(g.id, 'Cem', { bid }));
  r = await call(gruppe, beitrag(g.id, 'Cem', { bid: 'b-fedcba9876543210', entries: { cheese: { menuId: 'cheese', qty: 1 } }, lines: [{ name: 'Cheeseburger', qty: 1 }] }));
  ok('Gleicher Name, neue Kennung: kommt dazu, der erste Beitrag bleibt', r.s === 200 && inGruppe(g.id).length === 2 && !!inGruppe(g.id)[0].entries.classic && !!inGruppe(g.id)[1].entries.cheese, inGruppe(g.id));

  /* ============================= A7: Telegram ============================== */
  log('\nA7  Telegram-Bestellalarm');
  const mail = require(F + '/send-email.js');
  const W1 = SK.warenwert({ classic: { menuId: 'classic', qty: 1, double: false } });
  let refZ = 0;
  const bestellung = (extra) => Object.assign({
    reference: 'GNC-' + (1900000000000 + (++refZ)), name: 'Mia Test', email: 'komfort' + refZ + '@example.org', phone: '0170 5550' + refZ,
    mode: 'pickup', payment: 'cash', items: [{ name: 'Classic Burger', qty: 1, price: W1, total: W1 }],
    cartSnapshot: { classic: { menuId: 'classic', qty: 1, double: false } }, subtotal: W1, discount: 0, loyaltyDiscount: 0, deliveryFee: 0, tip: 0, total: W1,
  }, extra || {});
  const alarm = () => telegramm.filter((t) => (t.text || '').includes('NEUE BESTELLUNG'));
  const bestelle = async (extra) => { telegramm.length = 0; mails.length = 0; return call(mail, { type: 'order_confirmation', order: bestellung(extra) }); };

  await bestelle({ note: 'Bitte ohne Zwiebeln' });
  ok('Normale Bestellung: ein Alarm mit Notiz, HTML', alarm().length === 1 && alarm()[0].parse_mode === 'HTML' && alarm()[0].text.includes('Notiz: Bitte ohne Zwiebeln'), telegramm);

  // Lange Notiz aus lauter &: jedes Zeichen wird maskiert fünfmal so lang
  await bestelle({ note: 'Gruppe: ' + '& '.repeat(1900) });
  let a = alarm()[0] || { text: '' };
  ok('Notiz mit 3800 Zeichen: höchstens 4096 Zeichen', alarm().length === 1 && a.text.length <= 4096, a.text.length);
  ok('… Gesamt und Zahlung stehen drin, Hinweis auf die Mail', a.text.includes('<b>Gesamt:') && a.text.includes('Zahlung: Bar/EC') && /gekürzt.*Mail/.test(a.text), a.text.slice(-300));
  ok('… keine zerschnittene Entity', !/&(?!(amp|lt|gt);)/.test(a.text));

  await bestelle({ items: Array.from({ length: 150 }, (_, i) => ({ name: 'Sehr langer Burgername Nummer ' + i + ' <mit & Zeichen>', qty: 1, price: 1, total: 1 })), note: 'Klingel Hinterhaus' });
  a = alarm()[0] || { text: '' };
  ok('150 Positionen: höchstens 4096 Zeichen, Rest gezählt, Betrag und Notiz da', a.text.length <= 4096 && /weitere Positionen/.test(a.text) && a.text.includes('<b>Gesamt:') && a.text.includes('Klingel Hinterhaus'), a.text.length + ' ' + a.text.slice(-200));

  await bestelle({ name: 'N'.repeat(3000), phone: '0'.repeat(1500), mode: 'delivery', deliveryAddress: { street: 'S'.repeat(2000), zip: '33649', city: 'C'.repeat(2000) } });
  a = alarm()[0] || { text: '' };
  ok('Überlange Kontaktfelder: höchstens 4096 Zeichen, Betrag da', a.text.length <= 4096 && a.text.includes('<b>Gesamt:'), a.text.length);

  telegramAntwort = (b) => (b.parse_mode ? 400 : 200);
  await bestelle({ note: 'Ein <Test> & mehr' });
  ok('Telegram lehnt HTML ab (400): zweiter Versuch als einfacher Text', alarm().length === 2 && !alarm()[1].parse_mode && alarm()[1].status === 200, telegramm);
  a = alarm()[1] || { text: '' };
  ok('… ohne Tags und Entities, Inhalt vollständig', !/<b>|&amp;|&lt;/.test(a.text) && a.text.includes('Ein <Test> & mehr') && a.text.includes('Gesamt:'), a.text);
  telegramAntwort = () => 500;
  await bestelle({});
  ok('Telegram gestört (500): kein zweiter Versuch, die Mails gehen trotzdem raus', alarm().length === 1 && mails.length === 2, [telegramm.length, mails.length]);
  telegramAntwort = () => 200;

  // A13: Gutschein-Meldung. Nur intern erreichbar, der Name kommt vom Käufer
  const { internHeader } = require(F + '/lib/bremse.js');
  const gutscheinMail = async (gift) => {
    telegramm.length = 0; mails.length = 0;
    const antw = await mail.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.9.0.1', ...internHeader() }, body: JSON.stringify({ type: 'giftcard', gift }) });
    return antw.statusCode;
  };
  const verkauft = () => telegramm.filter((t) => (t.text || '').includes('GUTSCHEIN VERKAUFT'));
  let gs = await gutscheinMail({ amount: 30, code: 'GNCTEST01', email: 'a&b@example.org', buyerName: 'Mia <3 & Co', recipientName: 'Opa <Heinz>', reference: 'GNC-GC-1' });
  a = verkauft()[0] || { text: '' };
  ok('A13 Gutschein-Meldung: Name und Adresse vollständig und maskiert', gs === 200 && verkauft().length === 1 && a.text.includes('Mia &lt;3 &amp; Co') && a.text.includes('a&amp;b@example.org') && a.text.includes('Opa &lt;Heinz&gt;') && a.text.includes('GNCTEST01'), a.text);
  telegramAntwort = (b) => (b.parse_mode ? 400 : 200);
  gs = await gutscheinMail({ amount: 30, code: 'GNCTEST02', email: 'mia@example.org', buyerName: 'Mia', reference: 'GNC-GC-2' });
  ok('… lehnt Telegram das HTML ab, kommt sie als einfacher Text', gs === 200 && verkauft().length === 2 && !verkauft()[1].parse_mode && verkauft()[1].status === 200, telegramm);
  telegramAntwort = () => 200;

  /* ============================ A10: Catering-Mail ========================== */
  log('\nA10 Catering-Mail und Notizen');
  mails.length = 0;
  r = await call(mail, { type: 'catering_request', catering: { name: "Ann-Kathrin O'Hara & Söhne\r\nBcc: x@example.org", email: 'catering1@example.org', phone: '0521 555', date: '2027-06-12', guests: '50 bis 80', location: 'Bielefeld', msg: 'Erste Zeile\nZweite <b>Zeile</b>' } });
  const inh = mails.find((m) => m.to[0].email === 'inhaber@example.org') || { subject: '', htmlContent: '' };
  ok('Betreff ohne Entities', inh.subject.includes("Ann-Kathrin O'Hara & Söhne") && !/&#?\w+;/.test(inh.subject), inh.subject);
  ok('Betreff ohne Zeilenumbruch', inh.subject && !/[\r\n]/.test(inh.subject), JSON.stringify(inh.subject));
  ok('Nachricht: Zeilenumbruch als <br>, Tags maskiert', inh.htmlContent.includes('Erste Zeile<br>Zweite &lt;b&gt;Zeile&lt;/b&gt;'));
  await bestelle({ note: 'Für Anna\nFür <Ben>' });
  const kunde = mails.find((m) => m.to[0].email !== 'inhaber@example.org') || { htmlContent: '' };
  const inh2 = mails.find((m) => m.to[0].email === 'inhaber@example.org') || { htmlContent: '' };
  ok('Notiz in Kunden- und Inhabermail: Umbrüche als <br>, Tags maskiert', [kunde, inh2].every((m) => m.htmlContent.includes('Für Anna<br>Für &lt;Ben&gt;')));

  /* ================== A11: Geburtstag und Dauerbestellung =================== */
  log('\nA11 Geburtstagsmail und Dauerbestellung');
  const heute = (() => { const p = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit' }).formatToParts(new Date()); const t = (x) => p.find((y) => y.type === x).value; return t('day') + '.' + t('month') + '.'; })();
  const kundeKey = (m) => 'c:' + crypto.createHash('sha256').update(m).digest('hex');
  lege('customers', kundeKey('geb@example.org'), { email: 'geb@example.org', name: '<img/src=x>&"Mia" Test', birthday: heute });
  mails.length = 0;
  await require(F + '/birthday-daily.js').handler();
  const geb = mails[0] || { subject: '', htmlContent: '' };
  ok('Geburtstagsmail: Name maskiert', geb.htmlContent.includes('Happy Birthday, &lt;img/src=x&gt;&amp;&quot;Mia&quot;!') && !geb.htmlContent.includes('<img/src'), geb.htmlContent.match(/Happy Birthday[^<]*/) || mails.length);
  ok('Geburtstagsmail: Betreff ohne Entities', geb.subject.includes('<img/src=x>&"Mia"'), geb.subject);

  const S = require(F + '/lib/standing.js');
  const morgen = new Date(Date.now() + 86400000);
  const mTag = S.berlinDatum(morgen);
  lege('standing', 'so:' + kundeKey('dauer@example.org') + ':abc123', { id: 'abc123', email: 'dauer@example.org', weekday: S.berlinWochentag(morgen), time: '12:30', mode: 'pickup', remind: true, paused: false, nextRun: S.berlinZeitpunkt(mTag, '12:30').toISOString(), items: [{ name: 'Classic', qty: '1<img src=x>', total: 8 }] });
  const faellt = S.faelltAus(mTag, '12:30');
  mails.length = 0;
  if (faellt || !S.OEFFNUNG[S.berlinWochentag(morgen)]) {
    // Morgen ist geschlossen: der Lauf verschickt nichts. Dann die Uhr auf einen offenen Vortag stellen.
    let t = Date.now(); const echt = Date.now;
    for (let i = 0; i < 40; i++) { t += 86400000; const d = new Date(t + 86400000); if (S.OEFFNUNG[S.berlinWochentag(d)] && !S.faelltAus(S.berlinDatum(d), '12:30')) break; }
    const ziel = new Date(t + 86400000);
    const rec = lies('standing', 'so:' + kundeKey('dauer@example.org') + ':abc123');
    rec.weekday = S.berlinWochentag(ziel); rec.nextRun = S.berlinZeitpunkt(S.berlinDatum(ziel), '12:30').toISOString();
    lege('standing', 'so:' + kundeKey('dauer@example.org') + ':abc123', rec);
    Date.now = () => t;
    try { await require(F + '/standing-remind.js').handler(); } finally { Date.now = echt; }
  } else await require(F + '/standing-remind.js').handler();
  const er = mails[0] || { htmlContent: '' };
  ok('Erinnerung: Menge roh aus Altbestand kommt nicht als HTML an', !!mails.length && !er.htmlContent.includes('<img') && er.htmlContent.includes('× 1<'), mails.length + ' ' + (er.htmlContent.match(/×[^/]*/) || ''));

  const so = require(F + '/standing-orders.js');
  const token = crypto.randomBytes(24).toString('hex');
  lege('customers', kundeKey('neu@example.org'), { email: 'neu@example.org', name: 'Neu', tokens: { [token]: Date.now() } });
  const zeit = (S.slotsFuer ? S.slotsFuer(2)[0] : null) || '12:30';
  const anlegen = (items) => call(so, { action: 'create', email: 'neu@example.org', token, weekday: 2, time: zeit, mode: 'pickup', items });
  r = await anlegen([
    { key: 'classic__double', menuId: 'classic', name: 'Classic <b>Burger</b>', qty: 2, total: 18, double: true, isMenu: false, side: null, drink: null, dip: null, boese: '<script>' },
    { key: 'cheese__menu__pommes__fritz-kola__dip-mayo', menuId: 'cheese', name: 'Cheeseburger', qty: 1, total: 13.5, isMenu: true, side: 'pommes', drink: 'fritz-kola', dip: 'dip-mayo' },
    { key: "x');alert(1)//", menuId: 'classic', name: 'Böse', qty: 1 },
    { key: 'classic', menuId: 'classic"><img src=x>', name: 'Böse', qty: 1 },
    { key: 'classic', menuId: 'classic', name: 'Menge', qty: '3<img src=x>' },
    { key: 'classic', menuId: 'classic', name: 'Zu viel', qty: 100000 },
    'Unsinn', null,
  ]);
  const gesp = (r.d.order && r.d.order.items) || [];
  ok('Dauerbestellung: echte Artikel bleiben, ungültige fallen weg', r.s === 200 && gesp.length === 2, r);
  ok('… Felder vollständig und sauber', gesp[0] && gesp[0].qty === 2 && gesp[0].double === true && gesp[0].total === 18 && gesp[0].name === 'Classic bBurger/b' && !('boese' in gesp[0])
    && gesp[1] && gesp[1].isMenu === true && gesp[1].side === 'pommes' && gesp[1].drink === 'fritz-kola' && gesp[1].dip === 'dip-mayo' && gesp[1].key === 'cheese__menu__pommes__fritz-kola__dip-mayo', gesp);
  r = await anlegen([{ key: 'classic', menuId: 'classic', name: 'X', qty: 0 }]);
  ok('Nur ungültige Artikel: 400 empty', r.s === 400 && r.d.error === 'empty', r);

  log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { log('Abbruch: ' + (e && e.stack || e)); process.exit(1); });
