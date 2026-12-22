#!/usr/bin/env node
/**
 * werkzeug/komfort-seite-test.js
 * ----------------------------------------------------------------------------
 * Komfort im Browser (Paket 4): Was Gäste eingeben, geht nicht verloren.
 *
 *   node werkzeug/komfort-seite-test.js
 *
 * Liest index.html und die acht Sprachdateien als Text. Die ECHTEN Funktionen
 * aus index.html laufen in einer Sandbox (vm) mit Attrappen für Netz, Speicher
 * und Oberfläche. „Neu laden“ heißt hier: neue Sandbox, gleicher Speicher.
 *
 *   A  Kasse: Schritt, Abholung/Lieferung, Abholzeit, Zahlart, Trinkgeld,
 *      Treue und Gutschein überstehen das Neuladen, höchstens 2 Stunden (E1)
 *   B  Gruppe: „wer bekommt was“ übersteht das Neuladen, höchstens 48 Stunden,
 *      und hängt nicht an der nächsten Bestellung (E5)
 *   C  Einbaustellen der Kasse in index.html
 *   D  Gruppe: Netzfehler wirft niemanden hinaus (E6), ein zweiter Versuch
 *      zählt nicht doppelt (D7), Übernehmen verliert keinen Beitrag (E4)
 *   E  Catering: Entwurf 7 Tage (E2), nach 422 wieder absendbar (E7),
 *      Zurück geht einen Schritt zurück (Z3), Name im Danke-Text sicher (A9)
 *   F  Konto: Getipptes übersteht Antwort und Schließen (E3, Z5),
 *      Stempel-Knopf bei Adressen mit Apostroph (A8)
 *   G  Neue Texte in allen acht Sprachen, Datenschutzerklärung
 *
 * Alle Werte sind erfunden, es geht nichts ins Netz.
 * ----------------------------------------------------------------------------
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const W = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(W, f), 'utf8');
const HTML = lies('index.html');

let gruen = 0, gesamt = 0;
function ok(name, bed, info) {
  gesamt++;
  if (bed) { gruen++; console.log('  ✅ ' + name); }
  else console.log('  ❌ ' + name + (info !== undefined ? '  (' + (typeof info === 'string' ? info : JSON.stringify(info)) + ')' : ''));
}
function abschnitt(t) { console.log('\n' + t); }

/* ---- Quelltext schneiden: Klammern zählen, Zeichenketten, Vorlagen,
   Kommentare und einfache reguläre Ausdrücke überspringen ---------------- */
function zeichenketteEnde(s, i, q) {
  for (i++; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === q) return i;
  }
  return -1;
}
function vorlageEnde(s, i) {
  for (i++; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '`') return i;
    if (c === '$' && s[i + 1] === '{') { i = klammerEnde(s, i + 1); if (i < 0) return -1; }
  }
  return -1;
}
function regexEnde(s, i) {
  let klasse = false;
  for (i++; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') { i++; continue; }
    if (c === '[') klasse = true;
    else if (c === ']') klasse = false;
    else if (c === '/' && !klasse) return i;
    else if (c === '\n') return i;
  }
  return -1;
}
// i steht auf '{'; liefert die Stelle der passenden '}'
function klammerEnde(s, i) {
  let tiefe = 0, vorher = '{';
  for (; i < s.length; i++) {
    const c = s[i], n = s[i + 1];
    if (c === '/' && n === '/') { i = s.indexOf('\n', i); if (i < 0) return -1; continue; }
    if (c === '/' && n === '*') { i = s.indexOf('*/', i + 2) + 1; if (i <= 0) return -1; continue; }
    if (c === '"' || c === "'") { i = zeichenketteEnde(s, i, c); if (i < 0) return -1; vorher = 'a'; continue; }
    if (c === '`') { i = vorlageEnde(s, i); if (i < 0) return -1; vorher = 'a'; continue; }
    if (c === '/' && /[(,=:[!&|?{};]/.test(vorher)) { i = regexEnde(s, i); if (i < 0) return -1; vorher = 'a'; continue; }
    if (c === '{') tiefe++;
    else if (c === '}') { tiefe--; if (tiefe === 0) return i; }
    if (!/\s/.test(c)) vorher = c;
  }
  return -1;
}
// Ganze Funktion ab dem Kopf, z. B. 'function fetchMitFrist(' oder 'async function kasseAnfragen('
function funktion(src, name) {
  const re = new RegExp('(^|\\n)((?:async )?function ' + name + '\\s*\\()');
  const m = re.exec(src);
  if (!m) return null;
  const start = m.index + m[1].length;
  const auf = src.indexOf('{', src.indexOf(')', start));
  const ende = klammerEnde(src, auf);
  return ende < 0 ? null : src.slice(start, ende + 1);
}
function varZeile(src, name) {
  const m = new RegExp('^var ' + name + '\\b[^\\n]*$', 'm').exec(src);
  if (!m) return null;
  // Objekt über mehrere Zeilen (z. B. FRISTEN)
  if (/=\s*\{\s*(\/\/[^\n]*)?$/.test(m[0]) || /=\s*\{[^}]*$/.test(m[0])) {
    const auf = src.indexOf('{', m.index);
    const ende = klammerEnde(src, auf);
    return src.slice(m.index, src.indexOf(';', ende) + 1);
  }
  return m[0];
}
function teile(src, namen) {
  const fehlt = [];
  const code = namen.map((n) => {
    const f = n.startsWith('var ') ? varZeile(src, n.slice(4)) : funktion(src, n);
    if (!f) fehlt.push(n);
    return f || '';
  }).join('\n\n');
  return { code, fehlt };
}
const flush = () => new Promise((r) => setImmediate(r));
async function ruhe(n) { for (let i = 0; i < (n || 8); i++) await flush(); }

/* ---- Attrappen ------------------------------------------------------------ */
function speicher(start) {
  const m = new Map(Object.entries(start || {}));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    json: (k) => JSON.parse(m.get(k) || 'null'),
  };
}
// Feld oder Knopf mit gerade so viel DOM, wie die Funktionen brauchen
function feld(mehr) {
  const e = {
    value: '', checked: false, hidden: false, disabled: false, style: {}, dataset: {}, hoerer: {},
    addEventListener(art, fn) { (e.hoerer[art] = e.hoerer[art] || []).push(fn); },
    ausloesen(art) { (e.hoerer[art] || []).forEach((fn) => fn.call(e, { target: e, type: art, preventDefault() {} })); },
    remove() {}, focus() {}, setAttribute() {}, removeAttribute() {},
    classList: { _s: new Set(), add(k) { this._s.add(k); }, remove(k) { this._s.delete(k); }, toggle(k, an) { if (an === undefined ? !this._s.has(k) : an) this._s.add(k); else this._s.delete(k); }, contains(k) { return this._s.has(k); } },
  };
  return Object.assign(e, mehr || {});
}
function sandbox(namen, werte) {
  const t = teile(HTML, namen);
  // Dasselbe Objekt behalten: Die Attrappen lesen den Seitenzustand daraus
  const ctx = Object.assign(werte, Object.assign({ console, Date, Math, JSON, Object, Array, Number, String, setTimeout, clearTimeout }, werte));
  vm.createContext(ctx);
  let fehler = t.fehlt.length ? 'fehlt: ' + t.fehlt.join(', ') : '';
  try { vm.runInContext(t.code, ctx); } catch (e) { fehler += ' ' + e.message; }
  return { ctx, fehler, js: (code) => vm.runInContext(code, ctx) };
}
// Ein Abschnitt darf scheitern, ohne die übrigen mitzunehmen
async function pruefe(name, fn) {
  try { await fn(); } catch (e) { ok(name + ' läuft durch', false, e.message); }
}

/* ---- Seite mit Kasse ------------------------------------------------------- */
const KASSE_TEILE = ['var KASSE_KEY', 'var KASSE_MAX_MS', 'var GRUPPE_KASSE_KEY', 'var GRUPPE_KASSE_MAX_MS', 'var KASSE_ZEITEN',
  'var KASSE_BEREIT', 'var KASSE_GEMERKT', 'var kasseZahlart', 'var kasseZeit', 'var gutscheinInPruefung',
  'kasseGutscheinOk', 'kasseGueltig', 'kasseMerken', 'kasseVergessen', 'kasseHolen', 'kasseEinsetzen', 'kasseAuswahlSetzen',
  'gutscheinNeuPruefen', 'gruppeKasseMerken', 'gruppeKasseLesen', 'onPayChange', 'setTip'];
const GUTSCHEIN = { code: 'FLYER5', kind: 'campaign', giftcard: false, type: 'fixed', value: 5, maxDiscount: 0, minOrder: 20, combinable: true, mode: 'any' };
function kasse(ls, o) {
  o = o || {};
  const log = { netz: [], hinweis: [], gezeichnet: 0 };
  const uhr = o.uhr || { jetzt: 1765000000000 };
  const felder = {};
  const ctx = {
    localStorage: ls, Date: { now: () => uhr.jetzt },
    document: {
      hidden: !!o.hidden,
      getElementById: (id) => felder[id] || null,
      querySelector: (s) => (s.includes('value="cash"') ? felder.bar || null : null),
      querySelectorAll: () => [],
    },
    cart: o.cart || { burger: { menuId: 'burger', qty: 2 } },
    checkoutMode: 'pickup', checkoutStep: 'cart', tipPercent: 0,
    loyaltyApplied: false, loyaltyKind: 'bonus', promoApplied: false, testPromoApplied: false, testOrderCode: '',
    voucherApplied: null, voucherChecking: false, checkoutBusy: false,
    groupJoin: o.groupJoin || null, groupOrderNote: '', firmaCheckout: null,
    SHOP_STATUS: { paused: !!o.pause }, SK: { TIP_PERCENTS: [0, 5, 10] }, FRISTEN: { gutschein: 10000 },
    firmaGewaehlt: () => !!(ctx.firmaCheckout && ctx.firmaCheckout.ok && ctx.firmaCheckout.gewaehlt),
    firmaZahlartGeaendert: () => {}, refreshTipUI: () => {},
    currentPaymentMethod: () => ctx.zahlart || 'sumup',
    loyaltyRewardAvailable: () => o.treue !== false,
    gutscheinPruefMail: () => '', gutscheinPruefTel: () => '', istInApp: () => false,
    gutscheinAntwort: (r) => (r.status === 429 ? { valid: false, reason: 'zu_viele' } : r.json()),
    fetchMitFrist: async (url, opt) => { log.netz.push([url, JSON.parse(opt.body)]); return o.netz(url, opt); },
    flashCartNotice: (x) => log.hinweis.push(x), t: (k) => k,
    updateCartUI: () => {},
  };
  ctx.cartItemCount = () => Object.values(ctx.cart).reduce((s, e) => s + e.qty, 0);
  const s = sandbox(KASSE_TEILE, ctx);
  // Wie die Hülle um renderCart in index.html: nach jedem Aufbau merken
  s.ctx.renderCart = () => { log.gezeichnet++; s.ctx.kasseMerken(); };
  return Object.assign(s, { log, felder, uhr });
}
const gueltig = (mehr) => async () => ({ status: 200, json: async () => Object.assign({ valid: true }, GUTSCHEIN, mehr) });

(async () => {
  abschnitt('A  Kasse übersteht das Neuladen (E1)');
  await pruefe('A', async () => {
    const ls = speicher();
    const uhr = { jetzt: 1765000000000 };
    const a = kasse(ls, { uhr });
    ok('A1 Bausteine gefunden', !a.fehler, a.fehler);
    a.ctx.kasseHolen();
    Object.assign(a.ctx, { checkoutMode: 'delivery', checkoutStep: 'details', voucherApplied: Object.assign({}, GUTSCHEIN), loyaltyApplied: true, loyaltyKind: 'menu' });
    a.ctx.setTip(10);
    a.felder['co-pickup-time'] = feld({ value: 'asap', options: ['asap', '30', '45', '60', '90'].map((value) => ({ value })) });
    a.ctx.kasseAuswahlSetzen();
    a.felder['co-pickup-time'].value = '45';
    a.felder['co-pickup-time'].ausloesen('change');

    uhr.jetzt += 60 * 60 * 1000;
    const b = kasse(ls, { uhr, netz: gueltig() });
    b.ctx.kasseHolen();
    b.ctx.renderCart();   // Seitenstart: noch nichts anwenden, aber auch nichts überschreiben
    ok('A2 Beim Laden bleibt der Warenkorb in Schritt 1, ohne Netzaufruf (kein Geokodieren, kein Bezahl-Skript)', b.ctx.checkoutStep === 'cart' && b.log.netz.length === 0, [b.ctx.checkoutStep, b.log.netz]);
    b.ctx.kasseEinsetzen();
    ok('A3 Beim Öffnen: Schritt, Lieferung, Trinkgeld und Abholzeit wie vorher',
      b.ctx.checkoutStep === 'details' && b.ctx.checkoutMode === 'delivery' && b.ctx.tipPercent === 10 && b.ctx.kasseZeit === '45',
      [b.ctx.checkoutStep, b.ctx.checkoutMode, b.ctx.tipPercent, b.ctx.kasseZeit]);
    ok('A4 Treue wieder angewendet', b.ctx.loyaltyApplied === true && b.ctx.loyaltyKind === 'menu');
    ok('A5 Gutschein wird neu geprüft, bis dahin gilt er nicht', b.log.netz.length === 1 && b.log.netz[0][0] === '/voucher-check' && b.log.netz[0][1].code === 'FLYER5' && b.ctx.voucherApplied === null && b.ctx.voucherChecking === true, b.log.netz);
    b.ctx.kasseMerken();
    ok('A6 Während der Prüfung geht der Gutschein nicht aus dem Speicher verloren', (ls.json('gnc_kasse_v1').voucher || {}).code === 'FLYER5');
    await ruhe();
    ok('A7 Gutschein gilt wieder', !!b.ctx.voucherApplied && b.ctx.voucherApplied.code === 'FLYER5' && b.ctx.voucherChecking === false);
    b.felder['co-pickup-time'] = feld({ value: 'asap', options: ['asap', '45'].map((value) => ({ value })) });
    b.ctx.kasseAuswahlSetzen();
    ok('A8 Abholzeit steht nach dem Neuaufbau von Schritt 3 wieder da', b.felder['co-pickup-time'].value === '45');
    b.felder['co-pickup-time'] = feld({ value: 'preorder', options: [{ value: 'preorder' }] });
    b.ctx.kasseAuswahlSetzen();
    ok('A9 Gibt es die Abholzeit nicht mehr (Laden zu), bleibt die Vorgabe', b.felder['co-pickup-time'].value === 'preorder');
  });

  await pruefe('A Bar', async () => {
    const ls = speicher();
    const a = kasse(ls);
    a.ctx.kasseHolen();
    a.ctx.checkoutStep = 'details'; a.ctx.tipPercent = 5; a.ctx.zahlart = 'cash';
    a.ctx.onPayChange();
    const b = kasse(ls);
    b.ctx.kasseHolen(); b.ctx.kasseEinsetzen();
    b.felder.bar = feld(); b.felder.tipSection = feld();
    b.ctx.kasseAuswahlSetzen();
    ok('A10 Bar bleibt gewählt, ohne Trinkgeld', b.felder.bar.checked === true && b.ctx.tipPercent === 0 && b.felder.tipSection.style.display === 'none');
    b.ctx.firmaCheckout = { ok: true, gewaehlt: true };
    b.felder.bar = feld();
    b.ctx.kasseAuswahlSetzen();
    ok('A11 Firmenrechnung gewählt: Bar drängt sich nicht vor', b.felder.bar.checked === false);
    b.ctx.firmaCheckout = null; b.ctx.zahlart = 'sumup';
    b.ctx.onPayChange();
    b.felder.bar = feld();
    b.ctx.kasseAuswahlSetzen();
    ok('A12 Zurück auf Online: Bar ist nicht mehr gemerkt', b.felder.bar.checked === false && !ls.json('gnc_kasse_v1').pay);
  });

  await pruefe('A Grenzen', async () => {
    const voll = () => speicher({ gnc_kasse_v1: JSON.stringify({ at: 1765000000000, step: 'details', mode: 'delivery', pay: 'cash', time: '30', tip: 0, treue: '', voucher: null }) });
    const nach = (ls, ms, o) => { const k = kasse(ls, Object.assign({ uhr: { jetzt: 1765000000000 + ms } }, o)); k.ctx.kasseHolen(); k.ctx.kasseEinsetzen(); return k; };
    const H = 60 * 60 * 1000;
    ok('A13 Nach 1:59 Stunden noch da', nach(voll(), 2 * H - 60000).ctx.checkoutStep === 'details');
    const alt = voll(), k = nach(alt, 2 * H + 1000);
    ok('A14 Nach 2 Stunden weg, auch aus dem Speicher', k.ctx.checkoutStep === 'cart' && k.ctx.checkoutMode === 'pickup' && alt.getItem('gnc_kasse_v1') === null);
    const offen = kasse(voll(), { uhr: { jetzt: 1765000000000 } });
    offen.ctx.kasseHolen(); offen.uhr.jetzt += 3 * H; offen.ctx.kasseEinsetzen();
    ok('A15 Seite lag 3 Stunden offen: beim Öffnen des Warenkorbs nicht mehr anwenden', offen.ctx.checkoutStep === 'cart');
    const leer = voll(), l = nach(leer, 0, { cart: {} });
    ok('A16 Leerer Warenkorb: nichts anwenden, Speicher leeren', l.ctx.checkoutStep === 'cart' && leer.getItem('gnc_kasse_v1') === null);
    ok('A17 Laden macht Pause: bis Schritt 1, nicht in die Kasse', nach(voll(), 0, { pause: true }).ctx.checkoutStep === 'cart');
    ok('A18 Teilnehmer einer Gruppe: keine Kasse', nach(voll(), 0, { groupJoin: { id: 'ABCDEFGH' } }).ctx.checkoutStep === 'cart');
    const versteckt = voll(), v = kasse(versteckt, { hidden: true });
    v.ctx.kasseHolen(); v.ctx.kasseEinsetzen(); v.ctx.checkoutStep = 'cart'; v.ctx.kasseMerken();
    ok('A19 Tab im Hintergrund überschreibt den Stand des sichtbaren Tabs nicht', versteckt.json('gnc_kasse_v1').step === 'details');
    const kaputt = ['kein json', '[]', '{"at":"x"}', JSON.stringify({ at: 1765000000000, step: '<b>', mode: 'x', pay: 'firma', time: '"><img>', tip: 99, treue: 'x', voucher: { code: '<img src=x>', value: 5 } })]
      .map((s) => nach(speicher({ gnc_kasse_v1: s }), 0));
    ok('A20 Kaputter oder fremder Inhalt: Vorgaben, kein Absturz, kein Netzaufruf', kaputt.every((x) => x.ctx.checkoutStep === 'cart' && x.ctx.checkoutMode === 'pickup' && x.ctx.tipPercent === 0 && x.ctx.kasseZeit === '' && x.ctx.kasseZahlart === '' && x.log.netz.length === 0));
    const frueh = voll(), f = kasse(frueh);
    f.ctx.kasseMerken();
    ok('A21 Vor dem Holen wird nichts überschrieben', frueh.json('gnc_kasse_v1').step === 'details');
  });

  await pruefe('A Gutschein', async () => {
    const mit = () => speicher({ gnc_kasse_v1: JSON.stringify({ at: 1765000000000, step: 'options', mode: 'pickup', pay: '', time: '', tip: 0, treue: '', voucher: GUTSCHEIN }) });
    const lauf = async (netz) => { const ls = mit(); const k = kasse(ls, { netz }); k.ctx.kasseHolen(); k.ctx.kasseEinsetzen(); await ruhe(); k.ctx.kasseMerken(); return Object.assign(k, { ls }); };
    const weg = await lauf(async () => ({ status: 200, json: async () => ({ valid: false, reason: 'used' }) }));
    ok('A22 Gutschein inzwischen verbraucht: weg, mit Hinweis auf den neuen Betrag', weg.ctx.voucherApplied === null && weg.log.hinweis[0] === 'promo.voucher_removed' && weg.ls.json('gnc_kasse_v1').voucher === null, weg.log.hinweis);
    const netz = await lauf(async () => { throw new Error('offline'); });
    ok('A23 Kein Netz: Gutschein gilt wie gemerkt (der Server prüft beim Bestellen)', !!netz.ctx.voucherApplied && netz.ctx.voucherApplied.value === 5 && netz.log.hinweis.length === 0);
    const bremse = await lauf(async () => ({ status: 429, json: async () => ({}) }));
    ok('A24 Bremse (429): ebenso', !!bremse.ctx.voucherApplied && bremse.ctx.voucherApplied.code === 'FLYER5');
    const test = await lauf(gueltig({ kind: 'test' }));
    ok('A25 Testcode wird nie wiederhergestellt', test.ctx.voucherApplied === null);
    const einzeln = await lauf(gueltig({ combinable: false }));
    ok('A26 Nicht kombinierbar: Treue weicht', einzeln.ctx.loyaltyApplied === false && !!einzeln.ctx.voucherApplied);
    const ls = speicher(), a = kasse(ls);
    a.ctx.kasseHolen(); a.ctx.testPromoApplied = true; a.ctx.testOrderCode = 'GEHEIM'; a.ctx.kasseMerken();
    ok('A27 Testcode landet nicht im Speicher', !/GEHEIM/.test(ls.getItem('gnc_kasse_v1') || '') && !!ls.getItem('gnc_kasse_v1'));
    // Bestellung läuft schon, wenn die Antwort kommt: Betrag nicht mehr verändern
    let los; const warte = new Promise((r) => { los = r; });
    const spaet = kasse(mit(), { netz: async () => { await warte; return { status: 200, json: async () => Object.assign({ valid: true }, GUTSCHEIN) }; } });
    spaet.ctx.kasseHolen(); spaet.ctx.kasseEinsetzen(); spaet.ctx.checkoutBusy = true; los(); await ruhe();
    ok('A28 Antwort während des Absendens ändert den Betrag nicht mehr', spaet.ctx.voucherApplied === null && spaet.ctx.voucherChecking === false);
  });

  abschnitt('B  Gruppe: wer bekommt was (E5)');
  await pruefe('B', async () => {
    const ls = speicher(), uhr = { jetzt: 1765000000000 };
    const termin = { lieferung: '2026-12-23T11:00:00.000Z', wochentag: 3, lieferZeit: '12:00' };
    const a = kasse(ls, { uhr });
    a.ctx.kasseHolen();
    a.ctx.firmaCheckout = { code: 'FIRMA-ABC123', offen: true, auto: true, termin };
    a.ctx.gruppeKasseMerken('Mia: 1× Classic');
    ok('B1 Aufschlüsselung gesetzt', a.ctx.groupOrderNote === 'Mia: 1× Classic');
    uhr.jetzt += 47 * 60 * 60 * 1000;
    const b = kasse(ls, { uhr });
    b.ctx.kasseHolen();
    ok('B2 Nach 47 Stunden und Neuladen noch da', b.ctx.groupOrderNote === 'Mia: 1× Classic');
    ok('B3 Firmen-Mittag: Code und Termin auch, der Code wird neu geprüft', !!b.ctx.firmaCheckout && b.ctx.firmaCheckout.code === 'FIRMA-ABC123' && b.ctx.firmaCheckout.auto === true && !b.ctx.firmaCheckout.ok && b.ctx.firmaCheckout.termin.lieferung === termin.lieferung, b.ctx.firmaCheckout);
    const zweiter = kasse(ls, { uhr });   // anderer Tab ohne Aufschlüsselung
    zweiter.ctx.KASSE_BEREIT = true; zweiter.ctx.renderCart();
    ok('B4 Ein anderer Tab löscht sie nicht', !!ls.getItem('gnc_gruppe_kasse_v1'));
    b.ctx.checkoutStep = 'success'; b.ctx.cart = {}; b.ctx.kasseZahlart = 'cash'; b.ctx.renderCart();
    ok('B5 Nach der Bestellung weg: Aufschlüsselung, Zahlart und Speicher', b.ctx.groupOrderNote === '' && b.ctx.kasseZahlart === '' && ls.getItem('gnc_gruppe_kasse_v1') === null && ls.getItem('gnc_kasse_v1') === null);
    const alt = speicher({ gnc_gruppe_kasse_v1: JSON.stringify({ at: 1765000000000, note: 'Alt' }) });
    const c = kasse(alt, { uhr: { jetzt: 1765000000000 + 49 * 60 * 60 * 1000 } }); c.ctx.kasseHolen();
    ok('B6 Nach 48 Stunden weg', c.ctx.groupOrderNote === '' && alt.getItem('gnc_gruppe_kasse_v1') === null);
    const leer = speicher({ gnc_gruppe_kasse_v1: JSON.stringify({ at: 1765000000000, note: 'Alt' }) });
    const d = kasse(leer, { cart: {} }); d.ctx.kasseHolen();
    ok('B7 Leerer Warenkorb beim Laden: keine Aufschlüsselung an der nächsten Bestellung', d.ctx.groupOrderNote === '' && leer.getItem('gnc_gruppe_kasse_v1') === null);
  });

  abschnitt('C  Einbaustellen');
  {
    const init = HTML.slice(HTML.indexOf('\nloadCart();\n'), HTML.indexOf("window.addEventListener('pageshow'"));
    ok('C1 Seitenstart: kasseHolen nach loadCart und vor dem ersten renderCart', init.indexOf('kasseHolen();') > 0 && init.indexOf('kasseHolen();') < init.indexOf('\nrenderCart();'));
    const oc = funktion(HTML, 'openCart') || '';
    ok('C2 openCart setzt den Stand vor dem Aufbau ein', oc.indexOf('kasseEinsetzen();') > 0 && oc.indexOf('kasseEinsetzen();') < oc.indexOf('renderCart();'));
    ok('C3 Hülle um renderCart merkt den Stand', /const r = inner\.apply\(this, arguments\);[\s\S]{0,900}kasseMerken\(\);[\s\S]{0,300}return r;/.test(HTML));
    const rc = funktion(HTML, 'renderCart') || '';
    ok('C4 Schritt 3 setzt Zahlart und Zeit vor dem Bestellknopf ein', rc.indexOf('kasseAuswahlSetzen();') > 0 && rc.indexOf('kasseAuswahlSetzen();') < rc.indexOf('const updateSubmitButton'));
    const sk = funktion(HTML, 'stelleKasseWieder') || '';
    ok('C5 Rückkehr von SumUp hat Vorrang und prüft den Gutschein mit derselben Funktion', /KASSE_GEMERKT = null/.test(sk) && /gutscheinNeuPruefen\(/.test(sk) && !/voucher-check/.test(sk));
    const ig = funktion(HTML, 'importGroup') || '', dg = funktion(HTML, 'discardGroup') || '';
    ok('C6 Gruppe übernehmen, verwerfen und Rückgängig laufen über gruppeKasseMerken', /gruppeKasseMerken\(/.test(ig) && (dg.match(/gruppeKasseMerken\(/g) || []).length === 2 && !/groupOrderNote = [^;]/.test(ig + dg));
    const at = funktion(HTML, 'addToCart') || '';
    ok('C7 Neuer Artikel vor dem Öffnen: zurück zu Schritt 1', /KASSE_GEMERKT\.step = 'cart'/.test(at));
  }

  abschnitt('D  Gruppe im Browser (E6, D7)');
  const GRUPPE_TEILE = ['groupApi', 'var GRUPPE_NEU_MS', 'var GRUPPE_BEITRAG_KEY', 'var gruppeVersuch', 'var gruppeUhr', 'var gruppeLaeuft',
    'gruppeBeitreten', 'gruppeBeitragId', 'gruppeBeitragWeg', 'var groupSending', 'submitToGroup', 'var groupImporting', 'importGroup'];
  // Netz: Liste von Antworten [status, daten] oder 'weg' (keine Verbindung)
  function gruppe(ls, antworten, o) {
    const log = { netz: [], toast: [], alarm: [], uhren: [], auf: 0, korb: 0 };
    const w = Object.assign({
      GROUP_API: '/g', GROUP_HOST_KEY: 'gnc_group_host_v1', localStorage: ls,
      fetch: async (u, opt) => {
        log.netz.push(JSON.parse(opt.body));
        const a = antworten.length > 1 ? antworten.shift() : antworten[0];
        if (a === 'weg') throw new TypeError('offline');
        return { ok: a[0] < 400, status: a[0], json: async () => a[1] };
      },
      setTimeout: (fn, ms) => { log.uhren.push([fn, ms]); return log.uhren.length; }, clearTimeout: () => {},
      groupJoin: { id: 'ABCDEFGH', host: '', loading: true }, groupHost: null, groupOrderNote: '',
      updateGroupEntryBtn: () => {}, openGroupOverlay: () => { log.auf++; }, closeGroupOverlay: () => {},
      toastNachAufbau: (k) => log.toast.push(k), alert: (k) => log.alarm.push(k), prompt: () => 'Mia', t: (k) => k,
      idemSchluessel: (art) => art + '-' + '00000000-0000-4000-8000-' + String(++gruppe.nr).padStart(12, '0'),
      cart: { burger: { menuId: 'burger', qty: 1 } }, saveCart: () => {}, renderCart: () => {}, updateCartUI: () => {}, openCart: () => { log.korb++; }, closeCart: () => {},
      grpZeilen: () => [{ name: 'Classic', qty: 1 }], cartSubtotal: () => 9, gncBusy: () => {}, withBusy: (b, fn) => fn(),
      document: { getElementById: () => null }, MENU: [{ id: 'burger' }], grpSchluesselOk: () => true, grpMengeOk: () => true,
      gruppeKasseMerken: (n) => { w.groupOrderNote = n; }, firmaCheckout: null, checkoutMode: 'pickup',
    }, o || {});
    const s = sandbox(GRUPPE_TEILE, w);
    return Object.assign(s, { log });
  }
  gruppe.nr = 0;
  await pruefe('D', async () => {
    const offen = { ok: true, group: { id: 'ABCDEFGH', host: 'Büro', status: 'open' } };
    const a = gruppe(speicher(), ['weg', [503, {}], [200, offen]]);
    ok('D1 Bausteine gefunden', !a.fehler, a.fehler);
    await a.ctx.gruppeBeitreten();
    ok('D2 Kein Netz: Gruppe bleibt, Hinweis, neuer Versuch geplant', !!a.ctx.groupJoin && a.log.toast[0] === 'acc.err_network' && a.log.uhren.length === 1, [a.log.toast, a.log.uhren.length]);
    await a.log.uhren[0][0]();
    ok('D3 Serverfehler zählt auch nicht als Absage, kein zweiter Hinweis', !!a.ctx.groupJoin && a.log.toast.length === 1 && a.log.uhren.length === 2);
    await a.log.uhren[1][0]();
    ok('D4 Netz wieder da: Gruppe geladen und gezeigt', a.ctx.groupJoin.host === 'Büro' && a.ctx.groupJoin.loading === false && a.log.uhren.some((u) => { if (u[1] === 700) { u[0](); return true; } return false; }) && a.log.auf === 1);
    const zu = gruppe(speicher(), [[200, { ok: true, group: { status: 'closed' } }]]); await zu.ctx.gruppeBeitreten();
    const weg = gruppe(speicher(), [[404, { error: 'not_found' }]]); await weg.ctx.gruppeBeitreten();
    ok('D5 Echte Absage: geschlossen oder unbekannt beendet die Gruppe', zu.ctx.groupJoin === null && zu.log.toast[0] === 'grp.closed' && weg.ctx.groupJoin === null && weg.log.toast[0] === 'grp.error');
    ok('D6 Zurück im Netz: sofort neuer Versuch', /addEventListener\('online', gruppeBeitreten\)/.test(HTML));
  });
  await pruefe('D Senden', async () => {
    const ls = speicher(), bid = /^[A-Za-z0-9-]{12,60}$/;
    const a = gruppe(ls, ['weg']);
    await a.ctx.submitToGroup();
    ok('D7 Kein Netz beim Senden: verständlicher Hinweis, Auswahl bleibt', a.log.alarm[0] === 'acc.err_network' && !!a.ctx.cart.burger, a.log.alarm);
    const b = gruppe(ls, [[200, { ok: true }]]);   // neu geladen, zweiter Versuch
    await b.ctx.submitToGroup();
    ok('D8 Zweiter Versuch trägt dieselbe Kennung, auch nach dem Neuladen', bid.test(a.log.netz[0].bid) && a.log.netz[0].bid === b.log.netz[0].bid, [a.log.netz[0].bid, b.log.netz[0].bid]);
    ok('D9 Angekommen: Auswahl geleert, Bestätigung', Object.keys(b.ctx.cart).length === 0 && b.ctx.groupJoin.sent === true && b.log.auf === 1);
    b.ctx.cart = { burger: { menuId: 'burger', qty: 1 } };
    await b.ctx.submitToGroup();
    ok('D10 Nächster Beitrag bekommt eine neue Kennung', b.log.netz[1].bid !== b.log.netz[0].bid && bid.test(b.log.netz[1].bid));
    const c = gruppe(ls, ['weg']); await c.ctx.submitToGroup();
    const d = gruppe(ls, ['weg'], { groupJoin: { id: 'ZZZZZZZZ', host: '' } }); await d.ctx.submitToGroup();
    ok('D11 Andere Gruppe, andere Kennung', c.log.netz[0].bid !== d.log.netz[0].bid);
    const voll = gruppe(speicher(), [[409, { error: 'closed' }]]); await voll.ctx.submitToGroup();
    ok('D12 Absage des Servers bleibt eine Absage', voll.log.alarm[0] === 'grp.closed');
  });
  await pruefe('D Übernehmen', async () => {
    const g = { id: 'ABCDEFGH', host: 'Büro', status: 'closed', contributions: [{ person: 'Mia', entries: { burger: { menuId: 'burger', qty: 2 } }, lines: [{ name: 'Classic', qty: 2 }] }] };
    const wirt = () => ({ groupJoin: null, groupHost: { id: 'ABCDEFGH', hostKey: 'k', host: 'Büro' }, cart: {} });
    const a = gruppe(speicher(), [[200, { ok: true, group: g }]], wirt());
    await a.ctx.importGroup();
    ok('D13 Erst schließen, dann genau diesen Stand übernehmen: Kein Beitrag fällt dazwischen', a.log.netz.length === 1 && a.log.netz[0].action === 'close' && a.log.netz[0].hostKey === 'k' && a.ctx.cart.burger.qty === 2 && /Mia: 2× Classic/.test(a.ctx.groupOrderNote) && a.ctx.groupHost === null && a.log.korb === 1, a.log.netz);
    const b = gruppe(speicher(), ['weg', [200, { ok: true, group: g }]], wirt());
    await b.ctx.importGroup();
    ok('D14 Kein Netz: Gruppe bleibt, Hinweis nennt die Verbindung', !!b.ctx.groupHost && b.log.alarm[0] === 'acc.err_network' && !b.ctx.cart.burger);
    await b.ctx.importGroup();
    ok('D15 Zweiter Versuch übernimmt alles genau einmal', b.ctx.cart.burger.qty === 2);
  });

  abschnitt('E  Catering-Anfrage (E2, E7, Z3, A9)');
  const CATERING_TEILE = ['var CATERING_KEY', 'var CATERING_MAX_MS', 'var CATERING_FELDER', 'var CATERING_WAHL', 'cateringMerken', 'cateringVergessen', 'cateringHolen',
    'cfunWaehlen', 'cfunValid', 'cfunWeiter', 'var cfunKnopf', 'cfunZurueck', 'cfunVerlauf', 'cfErfolgHtml', 'sendCateringRequest', 'selectCateringPackage'];
  function catering(ls, o) {
    o = o || {};
    const uhr = o.uhr || { jetzt: Date.UTC(2026, 11, 22, 12) };
    const log = { netz: [], gezeichnet: [] };
    const felder = {}, D = Date;
    ['cf-date', 'cf-guests', 'cf-location', 'cf-package', 'cf-msg', 'cf-name', 'cf-email', 'cf-phone', 'cf-contactpref', 'cfunErr', 'cfunNext', 'cf-consent'].forEach((id) => { felder[id] = feld({ id }); });
    felder['cf-contactpref'].value = 'E-Mail';
    const gruppeVon = (werte, aktiv) => {
      const knoepfe = werte.map((v) => feld({ dataset: { val: v } }));
      if (aktiv !== undefined) knoepfe[aktiv].classList.add('active');
      return feld({ knoepfe, querySelectorAll: () => knoepfe, aktiv: () => knoepfe.filter((k) => k.classList.contains('active')).map((k) => k.dataset.val) });
    };
    felder.cfunGuests = gruppeVon(['30 – 50', '50 – 100', '100 – 150']);
    felder.cfunPackage = gruppeVon(['', 'Classic (21 €/P)', "Grill'n Chill (26 €/P)", 'All-in Flat (32 €/P)'], 0);
    felder.cfunPref = gruppeVon(['E-Mail', 'Telefon', 'WhatsApp'], 0);
    felder.cateringForm = Object.assign(feld({ scrollIntoView() {} }), felder);
    const verlauf = { liste: [o.zustand || null], i: 0, get state() { return this.liste[this.i]; },
      pushState(z) { this.liste = this.liste.slice(0, this.i + 1).concat([z]); this.i++; }, replaceState(z) { this.liste[this.i] = z; },
      back() { if (this.i > 0) { this.i--; w.cfunVerlauf({ state: this.state, stopImmediatePropagation() { log.gestoppt = true; } }); } else log.verlassen = true; } };
    const w = {
      localStorage: ls, history: verlauf, cfunStep: 1, cateringSchluessel: '',
      Date: class extends D { constructor(...a) { super(...(a.length ? a : [uhr.jetzt])); } static now() { return uhr.jetzt; } },
      document: { getElementById: (id) => felder[id] || null, querySelectorAll: () => [], querySelector: () => null },
      window: { matchMedia: () => ({ matches: false }) },
      cfunRender: (f) => log.gezeichnet.push([w.cfunStep, !!f]), t: (k) => (k === 'catering.ok_text' ? 'Vielen Dank, {name}! Wir melden uns.' : k),
      escG: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'),
      zurueckAktiv: () => o.touch !== false, appViewActive: () => !!o.app, currentAppView: 'catering',
      idemSchluessel: (art) => art + '-' + (++catering.nr),
      fetch: async (u, opt) => { const a = o.netz.shift(); log.netz.push([opt.headers['Idempotency-Key'], JSON.parse(opt.body)]); if (a === 'weg') throw new TypeError('offline'); return { ok: a < 400, status: a }; },
      setTimeout: () => 0,
    };
    const s = sandbox(CATERING_TEILE, w);
    const fuelle = () => {
      felder['cf-date'].value = '2027-05-08'; felder['cf-location'].value = 'Bielefeld';
      w.cfunWaehlen('cfunGuests', 'cf-guests', '50 – 100'); w.cfunWaehlen('cfunPref', 'cf-contactpref', 'WhatsApp');
      Object.assign(felder['cf-name'], { value: 'Max M' }); felder['cf-email'].value = 'max@example.org'; felder['cf-msg'].value = 'Hochzeit';
    };
    return Object.assign(s, { felder, log, verlauf, uhr, fuelle });
  }
  catering.nr = 0;
  await pruefe('E', async () => {
    const ls = speicher(), uhr = { jetzt: Date.UTC(2026, 11, 22, 12) }, TAG = 24 * 60 * 60 * 1000;
    const a = catering(ls, { uhr });
    ok('E1 Bausteine gefunden', !a.fehler, a.fehler);
    a.ctx.cateringMerken();
    ok('E2 Unberührtes Formular: nichts gespeichert', ls.getItem('gnc_catering_v1') === null);
    a.fuelle(); a.felder['cf-consent'].checked = true; a.ctx.cfunStep = 3; a.ctx.cateringMerken();
    ok('E3 Einwilligung wird nicht gespeichert', !/consent/.test(ls.getItem('gnc_catering_v1')));
    uhr.jetzt += 6 * TAG;
    const b = catering(ls, { uhr }); b.ctx.cateringHolen();
    ok('E4 Nach 6 Tagen und Neuladen: alle Felder und der Schritt wieder da',
      b.felder['cf-date'].value === '2027-05-08' && b.felder['cf-location'].value === 'Bielefeld' && b.felder['cf-name'].value === 'Max M' && b.felder['cf-msg'].value === 'Hochzeit' && b.ctx.cfunStep === 3);
    ok('E5 Auswahl ist auch sichtbar markiert', b.felder['cf-guests'].value === '50 – 100' && b.felder.cfunGuests.aktiv().join() === '50 – 100' && b.felder.cfunPref.aktiv().join() === 'WhatsApp', [b.felder.cfunGuests.aktiv(), b.felder.cfunPref.aktiv()]);
    ok('E6 Einwilligung muss neu gesetzt werden', b.felder['cf-consent'].checked === false);
    const spaet = catering(ls, { uhr: { jetzt: uhr.jetzt + 8 * TAG } }); spaet.ctx.cateringHolen();
    ok('E7 Nach mehr als 7 Tagen weg, auch aus dem Speicher', spaet.felder['cf-name'].value === '' && ls.getItem('gnc_catering_v1') === null);
    const vorbei = speicher({ gnc_catering_v1: JSON.stringify({ at: uhr.jetzt, step: 3, f: { 'cf-date': '2026-12-23', 'cf-guests': '30 – 50', 'cf-location': 'Bielefeld', 'cf-name': 'Max' } }) });
    const c = catering(vorbei, { uhr }); c.ctx.cateringHolen();
    ok('E8 Datum inzwischen vorbei: Datum leer, zurück zu Schritt 1, Rest bleibt', c.felder['cf-date'].value === '' && c.ctx.cfunStep === 1 && c.felder['cf-name'].value === 'Max');
    const fremd = ['x', '[]', 'null', JSON.stringify({ at: uhr.jetzt, step: 9, f: { 'cf-guests': '<b>9</b>', 'cf-package': 'gratis', 'cf-name': 5 } }), JSON.stringify({ at: uhr.jetzt, step: 2 })].map((x) => { const k = catering(speicher({ gnc_catering_v1: x }), { uhr }); k.ctx.cateringHolen(); return k; });
    ok('E9 Kaputter Inhalt: leeres Formular, kein Absturz', fremd.every((k) => k.felder['cf-guests'].value === '' && k.felder['cf-package'].value === '' && k.ctx.cfunStep === 1));
    a.ctx.cateringVergessen();
    ok('E10 Nach dem Absenden ist der Entwurf weg', ls.getItem('gnc_catering_v1') === null);
  });
  await pruefe('E Senden', async () => {
    const ls = speicher(), a = catering(ls, { netz: ['weg', 422, 200] });
    a.fuelle();
    const erste = await a.ctx.sendCateringRequest({ name: 'Max' });
    a.ctx.cateringMerken();
    ok('E11 Antwort verloren: Fehler gemeldet, Schlüssel bleibt', erste === false && a.log.netz.length === 1 && a.ctx.cateringSchluessel === a.log.netz[0][0]);
    const nach = catering(ls, { netz: [200] }); nach.ctx.cateringHolen();
    await nach.ctx.sendCateringRequest({ name: 'Max' });
    ok('E12 Unverändert noch einmal, auch nach dem Neuladen: gleicher Schlüssel, keine zweite Mail', nach.log.netz[0][0] === a.log.netz[0][0]);
    const zweite = await a.ctx.sendCateringRequest({ name: 'Maximilian' });
    ok('E13 Nach einer Korrektur (422): einmal mit neuem Schlüssel, dann angekommen', zweite === true && a.log.netz.length === 3 && a.log.netz[2][0] !== a.log.netz[1][0] && a.log.netz[2][1].catering.name === 'Maximilian', a.log.netz.map((x) => x[0]));
    const immer = catering(speicher(), { netz: [422, 422, 200] });
    ok('E14 Höchstens ein neuer Versuch, keine Schleife', (await immer.ctx.sendCateringRequest({})) === false && immer.log.netz.length === 2);
    const html = a.ctx.cfErfolgHtml(' <img src=x onerror=alert(1)> Max');
    ok('E15 Name im Danke-Text ist Text, kein HTML', !/<img/.test(html) && /Vielen Dank, &lt;img!/.test(html), html.replace(/\s+/g, ' ').slice(0, 260));
    ok('E16 Sonderzeichen im Namen bleiben, wie sie sind', /Vielen Dank, \$&amp;!/.test(a.ctx.cfErfolgHtml('$& X')));
    const sub = HTML.slice(HTML.indexOf("document.getElementById('cateringForm').addEventListener('submit'"), HTML.indexOf('// Catering-Anfrage per E-Mail über send-email Function'));
    ok('E17 Hinweise im Formular kommen aus den Sprachdateien, der Entwurf wird nach Erfolg gelöscht', !/textContent = '/.test(sub) && !/Vielen Dank/.test(sub) && !/>Anfrage gesendet</.test(sub) && /cateringVergessen\(\)/.test(sub));
  });
  await pruefe('E Zurück', async () => {
    const a = catering(speicher(), { zustand: { appview: 'catering' }, app: true });
    a.fuelle(); a.ctx.cfunWeiter(); a.ctx.cfunWeiter();
    ok('E18 Weiter, weiter: Schritt 3', a.ctx.cfunStep === 3);
    a.verlauf.back();
    ok('E19 Zurück-Geste: Schritt 2, die Ansicht der App bleibt', a.ctx.cfunStep === 2 && a.log.gestoppt === true && a.verlauf.state.appview === 'catering');
    a.ctx.cfunZurueck();
    ok('E20 Knopf „Zurück“ nimmt den Verlaufseintrag mit', a.ctx.cfunStep === 1 && a.verlauf.i === 0);
    a.ctx.cfunVerlauf({ state: null, stopImmediatePropagation() {} });
    ok('E21 Anker-Link oder fremder Eintrag ändert den Schritt nicht', a.ctx.cfunStep === 1);
    // Erst Schritt 2, dann über die Tab-Leiste weg und wieder her: Der Eintrag davor ist eine andere Ansicht
    const b = catering(speicher(), { zustand: { appview: 'menu' }, app: true });
    b.fuelle(); b.ctx.cfunStep = 2; b.verlauf.pushState({ appview: 'catering' });
    b.ctx.cfunWeiter(); b.verlauf.back();
    ok('E22 Neuer Eintrag mitten im Formular: Zurück von 3 auf 2', b.ctx.cfunStep === 2);
    b.ctx.cfunZurueck();
    ok('E23 Knopf „Zurück“ bleibt im Formular', b.ctx.cfunStep === 1 && b.verlauf.state.appview === 'catering');
    const c = catering(speicher(), { touch: false }); c.fuelle(); c.ctx.cfunWeiter();
    ok('E24 Am Desktop keine Verlaufseinträge', c.ctx.cfunStep === 2 && c.verlauf.liste.length === 1);
    c.ctx.cfunZurueck();
    ok('E25 Dort wechselt der Knopf direkt', c.ctx.cfunStep === 1);
    const leer = catering(speicher()); leer.ctx.cfunWeiter();
    ok('E26 Pflichtfelder fehlen: bleibt in Schritt 1', leer.ctx.cfunStep === 1 && leer.verlauf.liste.length === 1);
    const i1 = HTML.indexOf("window.addEventListener('popstate', cfunVerlauf)");
    ok('E27 Reihenfolge: offene Fenster zuerst, dann das Formular, dann die Ansicht der App', i1 > HTML.indexOf('gncOverlayZurueck();\n    // Noch etwas offen') && i1 < HTML.indexOf("setAppView((e.state && e.state.appview) || 'home', { noHistory: true })") && i1 > 0);
    // Neu geladen, während der Warenkorb über Schritt 2 offen war: Sein Eintrag ist eine Kopie von Schritt 2
    const kopie = catering(speicher()); kopie.fuelle(); kopie.ctx.cfunWeiter();
    kopie.verlauf.pushState(Object.assign({}, kopie.verlauf.state, { gncOv: 0 }));
    kopie.ctx.cfunZurueck();
    ok('E29 Knopf „Zurück“ wirkt auch mit doppeltem Eintrag beim ersten Tippen', kopie.ctx.cfunStep === 1 && kopie.verlauf.i === 0, [kopie.ctx.cfunStep, kopie.verlauf.i]);
    const raus = catering(speicher()); raus.fuelle(); raus.ctx.cfunWeiter(); raus.ctx.cfunWeiter();
    delete raus.felder.cfunNext;   // Anfrage gesendet: Danke-Seite statt Formular
    raus.verlauf.back();
    ok('E30 Nach dem Absenden überspringt Zurück die Schritte und bleibt auf der Seite', raus.verlauf.i === 0 && !raus.log.verlassen, raus.verlauf.i);
    const p = catering(speicher()); p.ctx.selectCateringPackage('gnc');
    ok('E28 Paketwahl auf der Seite markiert die Karte im Formular', p.felder['cf-package'].value === "Grill'n Chill (26 €/P)" && p.felder.cfunPackage.aktiv().join() === "Grill'n Chill (26 €/P)", p.felder.cfunPackage.aktiv());
  });

  abschnitt('F  Kundenkonto (E3, Z5, A8)');
  const KONTO_TEILE = ['var ACC_FELDER', 'var accEntwurf', 'var accEntwurfMail', 'var accNeuOffen', 'accEntwurfMerken', 'accEntwurfEinsetzen', 'accEntwurfGespeichert', 'accOffenZeigen',
    'accFeldAktiv', 'accFeldVerlassen', 'refreshAccount', 'updateAccountUI', 'closeAccountOverlay', 'accSaveProfile', 'accSaveBirthday', 'accSaveBiz', 'accClaimStamps'];
  function konto(o) {
    o = o || {};
    const log = { gezeichnet: 0, toast: [], api: [], uhren: [] };
    let felder = {};
    const neu = () => {   // wie renderAccProfile: Felder frisch aus dem Profil
      const p = w.ACCOUNT.profile, mach = (id, v) => { felder[id] = feld({ id, value: v || '', defaultValue: v || '', closest: () => null, isConnected: true }); };
      felder = { accountOverlay: felder.accountOverlay };
      mach('accName', p.name); mach('accPhone', p.phone); mach('accBirthday', p.birthday); mach('accDeliveryNote', p.deliveryNote);
      ['accBizCompany', 'accBizStreet', 'accBizZip', 'accBizCity', 'accAdrLabel', 'accAdrStreet', 'accAdrZip', 'accAdrCity'].forEach((id) => mach(id, ''));
      felder.accBizOn = feld({ id: 'accBizOn', type: 'checkbox', defaultChecked: false, closest: () => null });
      felder.accBizBox = feld({ hidden: true });
      felder.accSaveProfileBtn = feld();
      felder.offen = feld({ hidden: true, dataset: { felder: 'accName accPhone' } });
      w.document.activeElement = null;
      if (w.accEntwurfEinsetzen) w.accEntwurfEinsetzen();
    };
    const w = {
      ACCOUNT: { email: 'mia@example.org', token: 't', profile: { name: 'Mia', phone: '', birthday: '', deliveryNote: '' } },
      document: { activeElement: null, body: { style: {} }, getElementById: (id) => felder[id] || null, querySelectorAll: () => [felder.offen].filter(Boolean) },
      accountLoggedIn: () => !!(w.ACCOUNT && w.ACCOUNT.token && w.ACCOUNT.profile), saveAccount: () => {},
      accountApi: async (a, b) => { log.api.push([a, b]); return o.api(a, b); },
      renderAccount: (s) => { log.gezeichnet++; log.schritt = s; if (w.accountLoggedIn() && !s) neu(); }, renderCart: () => {}, checkoutStep: 'cart',
      withBusy: (b, fn) => fn(), accSavedTick: () => {}, showSavedToast: () => {}, showToast: (x) => log.toast.push(x), flashAccMsg: () => {}, accErrText: () => '', t: (k) => k,
      alVideoStopp: () => {}, accVorherFokus: null, openAccountOverlay: () => {}, accLoginEmail: '', lastCompletedOrder: null,
      setTimeout: (fn, ms) => { log.uhren.push([fn, ms]); return log.uhren.length; }, clearTimeout: () => {},
    };
    felder.accountOverlay = feld({ style: { display: 'flex' } });
    const s = sandbox(KONTO_TEILE, w);
    neu();
    const tippe = (id, v) => { const e = felder[id]; if (e.type === 'checkbox') e.checked = v; else e.value = v; w.accEntwurfMerken({ target: e }); };
    return Object.assign(s, { log, tippe, neu, f: (id) => felder[id] });
  }
  const profil = (mehr) => ({ ok: true, status: 200, d: { profile: Object.assign({ name: 'Mia', phone: '', birthday: '', deliveryNote: '' }, mehr) } });
  await pruefe('F', async () => {
    const a = konto({ api: async () => profil({ phone: '0521' }) });
    ok('F1 Bausteine gefunden', !a.fehler, a.fehler);
    a.tippe('accName', 'Mia Neu'); a.tippe('accBizOn', true); a.tippe('accBizCompany', 'Muster GmbH');
    ok('F2 Hinweis „Noch nicht gespeichert“ erscheint', a.f('offen').hidden === false);
    await a.ctx.refreshAccount();
    ok('F3 Antwort des Servers: Getipptes bleibt, Neues vom Server kommt dazu', a.f('accName').value === 'Mia Neu' && a.f('accPhone').value === '0521' && a.f('accBizCompany').value === 'Muster GmbH' && a.f('accBizOn').checked === true && a.f('accBizBox').hidden === false, [a.f('accName').value, a.f('accPhone').value]);
    ok('F4 Hinweis steht nach dem Neuzeichnen noch da', a.f('offen').hidden === false);
    a.ctx.closeAccountOverlay();
    ok('F5 Schließen mit Ungespeichertem: kurzer Hinweis', a.log.toast[0] === 'acc.unsaved');
    a.neu();
    ok('F6 Wieder geöffnet: Getipptes ist noch da', a.f('accName').value === 'Mia Neu');
    a.tippe('accName', 'Mia'); a.tippe('accBizOn', false); a.tippe('accBizCompany', '');
    ok('F7 Zurück auf den alten Wert: kein Hinweis mehr', a.f('offen').hidden === true && Object.keys(a.ctx.accEntwurf).length === 0, a.ctx.accEntwurf);
    a.ctx.closeAccountOverlay();
    ok('F8 Nichts offen: kein Hinweis beim Schließen', a.log.toast.length === 1);
    a.tippe('accName', 'X'); a.ctx.ACCOUNT = { email: 'ben@example.org', token: 't', profile: { name: 'Ben' } }; a.neu();
    ok('F9 Anderes Konto auf demselben Gerät bekommt die Eingaben nicht', a.f('accName').value === 'Ben' && Object.keys(a.ctx.accEntwurf).length === 0);
  });
  await pruefe('F Fokus', async () => {
    const a = konto({ api: async () => profil({ phone: '0521' }) });
    a.ctx.document.activeElement = a.f('accName');
    await a.ctx.refreshAccount();
    ok('F10 Feld hat den Fokus: nicht neu zeichnen (Tastatur bliebe sonst nicht offen)', a.log.gezeichnet === 0 && a.ctx.ACCOUNT.profile.phone === '0521');
    a.ctx.accFeldVerlassen(); a.ctx.document.activeElement = null; a.log.uhren.pop()[0]();
    ok('F11 Danach wird nachgezogen', a.log.gezeichnet === 1 && a.f('accPhone').value === '0521');
    const b = konto({ api: async () => ({ ok: false, status: 401, d: {} }) });
    b.tippe('accName', 'Mia Neu'); b.ctx.document.activeElement = b.f('accName');
    await b.ctx.refreshAccount();
    ok('F12 Sitzung abgelaufen: Anmeldung zeigen', b.ctx.ACCOUNT === null && b.log.gezeichnet === 1);
    b.ctx.ACCOUNT = { email: 'mia@example.org', token: 'neu', profile: { name: 'Mia' } }; b.neu();
    ok('F13 Nach der neuen Anmeldung ist das Getippte wieder da', b.f('accName').value === 'Mia Neu');
  });
  await pruefe('F Speichern', async () => {
    const a = konto({ api: async (x, d) => profil({ name: d.name }) });
    a.tippe('accName', 'Mia Neu'); a.tippe('accBizCompany', 'Muster GmbH');
    await a.ctx.accSaveProfile(a.f('accSaveProfileBtn'));
    ok('F14 Gespeichert: Entwurf dieser Felder weg, die anderen bleiben', a.f('accName').value === 'Mia Neu' && a.ctx.accEntwurf.accName === undefined && a.f('accBizCompany').value === 'Muster GmbH', a.ctx.accEntwurf);
    let los; const warte = new Promise((r) => { los = r; });
    const b = konto({ api: async (x, d) => { await warte; return profil({ name: d.name }); } });
    b.tippe('accName', 'Mia A'); const p = b.ctx.accSaveProfile(); b.tippe('accName', 'Mia AB'); los(); await p;
    ok('F15 Während des Speicherns weitergetippt: Das Neue bleibt als ungespeichert stehen', b.f('accName').value === 'Mia AB' && b.f('offen').hidden === false, b.f('accName').value);
    const antworten = {}; const c = konto({ api: (x) => new Promise((r) => { antworten[x] = r; }) });
    c.tippe('accName', 'Mia Neu');
    const holen = c.ctx.refreshAccount(), sichern = c.ctx.accSaveProfile();
    antworten.save(profil({ name: 'Mia Neu' })); await sichern;
    antworten.get(profil({ name: 'Mia' })); await holen;
    ok('F16 Alte Antwort nach dem Speichern überschreibt den neuen Stand nicht', c.ctx.ACCOUNT.profile.name === 'Mia Neu' && c.f('accName').value === 'Mia Neu', c.ctx.ACCOUNT.profile.name);
  });
  await pruefe('F Stempel', async () => {
    const a = konto({ api: async () => ({ ok: true, status: 200, d: {} }) });
    a.ctx.lastCompletedOrder = { email: "Pat.O'Brien@example.org" };
    await a.ctx.accClaimStamps();
    ok('F17 Adresse mit Apostroph: Code wird an genau diese Adresse geschickt', a.log.api.length === 1 && a.log.api[0][1].email === "pat.o'brien@example.org", a.log.api);
    ok('F18 Knopf ruft ohne Adresse im Aufruf auf', /data-on-click="accClaimStamps\(\)"/.test(HTML) && !/accClaimStamps\('/.test(HTML));
    const bau = funktion(HTML, 'renderAccProfile') || '';
    const alle = (bau.match(/data-felder="([^"]+)"/g) || []).join(' ');
    ok('F19 Jedes Feld im Konto hat seinen Hinweis', ['accName', 'accPhone', 'accBirthday', 'accDeliveryNote', 'accBizOn', 'accBizCompany', 'accBizStreet', 'accBizZip', 'accBizCity', 'accAdrLabel', 'accAdrStreet', 'accAdrZip', 'accAdrCity'].every((id) => alle.includes(id)), alle);
    ok('F20 Entwurf wird nach dem Zeichnen eingesetzt und beim Tippen gemerkt', /accEntwurfEinsetzen\(\);/.test(bau) && /addEventListener\('input', accEntwurfMerken\)/.test(HTML) && /addEventListener\('focusout', accFeldVerlassen\)/.test(HTML));
    ok('F21 Abmelden löscht den Entwurf', /accEntwurf = \{\}/.test(funktion(HTML, 'accLogout') || ''));
  });

  abschnitt('G  Texte in allen acht Sprachen, Datenschutz');
  {
    const NEU = ['catering.ok_title', 'catering.ok_text', 'catering.err_fast', 'catering.err_fields', 'catering.err_bot', 'acc.unsaved'];
    const holen = (f, k) => { const m = new RegExp('"' + k.replace(/\./g, '\\.') + '":\\s*"((?:[^"\\\\]|\\\\.)*)"').exec(lies(f)); return m && JSON.parse('"' + m[1] + '"'); };
    const DE = NEU.map((k) => holen('i18n.js', k));
    ['', '-en', '-tr', '-it', '-es', '-pt', '-fr', '-nl'].forEach((l) => {
      const f = 'i18n' + l + '.js', werte = NEU.map((k) => holen(f, k));
      ok('G ' + f + ': vollständig, übersetzt, {name} erhalten, ohne Gedankenstrich',
        werte.every((v) => v && !/[–—]/.test(v)) && /\{name\}/.test(werte[1] || '') && (!l || werte.every((v, i) => v !== DE[i])), werte);
    });
    // Der Server hängt jeden neuen Beitrag an. Der Satz nach dem Senden versprach früher ein Ersetzen.
    const DAZU = { '': /kommt dazu/, '-en': /added/, '-tr': /eklenir/, '-it': /si aggiunge/, '-es': /se añade/, '-pt': /junta-se/, '-fr': /s'ajoute/, '-nl': /komt erbij/ };
    const falsch = Object.keys(DAZU).filter((l) => { const v = holen('i18n' + l + '.js', 'grp.sent_again') || ''; return !DAZU[l].test(v) || /[–—]/.test(v); });
    ok('G Gruppe: „kommt dazu“ in allen acht Sprachen, wie der Server es macht', !falsch.length, falsch);
    const ds = HTML.slice(HTML.indexOf('nur für Funktionen, die du selbst angefordert hast'), HTML.indexOf('Diese Daten bleiben auf'));
    ok('G Datenschutzerklärung nennt Kasse, Gruppe und Catering-Entwurf mit Fristen', ds.length > 0 && ds.length < 1500 && /Angaben an der Kasse/.test(ds) && /2 Stunden/.test(ds) && /48 Stunden/.test(ds) && /Catering-Anfrage/.test(ds) && /7 Tage/.test(ds), ds.replace(/\s+/g, ' '));
  }

  console.log('\n' + gruen + ' von ' + gesamt + ' Prüfungen grün.');
  process.exit(gruen === gesamt ? 0 : 1);
})();
