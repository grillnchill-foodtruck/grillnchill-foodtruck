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

  console.log('\n' + gruen + ' von ' + gesamt + ' Prüfungen grün.');
  process.exit(gruen === gesamt ? 0 : 1);
})();
