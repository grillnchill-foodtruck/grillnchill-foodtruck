#!/usr/bin/env node
/**
 * werkzeug/geld-bar-statik-test.js
 * ----------------------------------------------------------------------------
 * Bar- und Firmenbestellung ohne Doppel, Warenkorb nach Zurück und im zweiten
 * Tab (Paket 2 „Geld“, Aufgabe 4: Befunde N2, N3, D2, E8).
 *
 *   node werkzeug/geld-bar-statik-test.js
 *
 * Liest index.html und die acht Sprachdateien als Text. Wo es geht, laufen
 * die ECHTEN Funktionen aus index.html in einer Sandbox (vm) mit Attrappen
 * für Netz, Speicher, Uhr und Oberfläche. Geprüft:
 *
 *   A  Anfragekörper und Versand an send-email: gleicher Körper, gleicher
 *      Schlüssel, Frist 20 s, Antworten richtig eingeordnet
 *   B  Barvorgang in gnc_bar_vorgang_v1: Fingerabdruck (mit Termin,
 *      Gesamtprüfung Minor 4, seit der zweiten Nachbesserung ohne Sprache),
 *      30 Minuten, Löschen
 *   C  Ergebnis: Erfolg (auch duplicate, wiedergegeben), Firmenrechnung
 *      abgelehnt, endgültiger Fehler, ungeklärt mit „Nochmal prüfen“;
 *      202 „läuft“ ist kein Erfolg (Gesamtprüfung I1)
 *   D  submitOrder: Barweg über den Vorgang, Sperre respektiert
 *   E  Zustand „Kam deine Bestellung an?“ und Fehlerbox im DOM
 *   F  Warenkorb nach Zurück (pageshow) und bei Änderung in anderem Tab
 *   G  Zweiter Tab: offene Kasse eines anderen Tabs nicht stornieren (E8)
 *   I  Nachbesserung nach der Prüfung: „Kam deine Bestellung an?“ nur für
 *      den gespeicherten Vorgang und den passenden Warenkorb (I1, ein Tab und
 *      zwei Tabs), geänderte Bestellung klärt erst die vorige, Laden mit
 *      offenem Vorgang, 422 beim ersten Versuch (M1), storage-Ereignis (M2),
 *      abgelaufener Vorgang (M8), showOrderError (M9)
 *   K  Gesamtprüfung mit dem echten submitOrder: offener Barvorgang auch vor
 *      Online, Apple Pay und Google Pay klären (C1, Weg 1 und „Nochmal
 *      prüfen“ im Zustand „neu“ als Weg 2), nur geänderter Termin (Minor 4),
 *      ohne nutzbaren Speicher Fehlerbox mit Telefon und E-Mail (Minor 5).
 *      Zweite Nachbesserung: ohne Speicher hält der Tab den Vorgang
 *      („Nochmal prüfen“, gleiche Referenz beim zweiten Tipp), Google Pay
 *      öffnet bei offenem Barvorgang kein Fenster, Apple Pay erst nach der
 *      Klärung, gleicher Termin in anderer Sprache gleicher Abdruck
 *   H  Neue Texte in allen acht Sprachen, ohne Gedankenstrich
 *
 * Alle Werte sind erfunden.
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

/* ---- Quelltext schneiden (übernommen aus geld-browser-statik-test.js) ---- */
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
function funktion(src, name) {
  const re = new RegExp('(^|\\n)((?:async )?function ' + name + '\\s*\\()');
  const m = re.exec(src);
  if (!m) return null;
  const start = m.index + m[1].length;
  const auf = src.indexOf('{', src.indexOf(')', start));
  const ende = klammerEnde(src, auf);
  return ende < 0 ? null : src.slice(start, ende + 1);
}
// var/const/let-Zeile, Objekte über mehrere Zeilen
function varZeile(src, name) {
  const m = new RegExp('^(?:var|const|let) ' + name + '\\b[^\\n]*$', 'm').exec(src);
  if (!m) return null;
  if (/=\s*\{\s*(\/\/[^\n]*)?$/.test(m[0]) || /=\s*\{[^}]*$/.test(m[0])) {
    const auf = src.indexOf('{', m.index);
    const ende = klammerEnde(src, auf);
    return src.slice(m.index, src.indexOf(';', ende) + 1).replace(/^(const|let) /, 'var ');
  }
  return m[0].replace(/^(const|let) /, 'var ');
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
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _m: m,
  };
}
function falscheUhr() {
  let jetzt = 1765000000000, id = 0;
  const timer = new Map();
  const u = {
    jetzt: () => jetzt,
    setTimeout(fn, ms) { const i = ++id; timer.set(i, { fn, bei: jetzt + (ms || 0), takt: 0 }); return i; },
    clearTimeout(i) { timer.delete(i); },
    setInterval(fn, ms) { const i = ++id; timer.set(i, { fn, bei: jetzt + ms, takt: ms }); return i; },
    clearInterval(i) { timer.delete(i); },
    intervalle: () => [...timer.values()].filter((t) => t.takt).map((t) => t.takt),
    async vor(ms) {
      const ziel = jetzt + ms;
      for (;;) {
        let naechster = null, nid = 0;
        for (const [i, t] of timer) if (t.bei <= ziel && (!naechster || t.bei < naechster.bei)) { naechster = t; nid = i; }
        if (!naechster) break;
        jetzt = naechster.bei;
        if (naechster.takt) naechster.bei += naechster.takt; else timer.delete(nid);
        naechster.fn();
        await ruhe(4);
      }
      jetzt = ziel;
      await ruhe(4);
    },
  };
  return u;
}
function antwort(status, daten, kopf) {
  return new Response(daten === undefined ? null : JSON.stringify(daten), { status, headers: Object.assign({ 'Content-Type': 'application/json' }, kopf || {}) });
}
function zeitlimitFehler() { const e = new Error('Zeitlimit'); e.name = 'Zeitlimit'; return e; }
function miniDom() {
  const dom = { fokus: null };
  function knoten(tag) {
    const e = {
      tagName: tag, id: '', className: '', innerHTML: '', kinder: [], parentNode: null, attr: {},
      setAttribute(k, v) { this.attr[k] = String(v); },
      getAttribute(k) { return k in this.attr ? this.attr[k] : null; },
      insertBefore(c, ref) {
        if (c.parentNode) c.remove();
        const i = ref ? this.kinder.indexOf(ref) : -1;
        if (i < 0) this.kinder.push(c); else this.kinder.splice(i, 0, c);
        c.parentNode = this;
        return c;
      },
      appendChild(c) { return this.insertBefore(c, null); },
      remove() { const p = this.parentNode; if (p) { p.kinder.splice(p.kinder.indexOf(this), 1); this.parentNode = null; } },
      get nextSibling() { const p = this.parentNode; return p ? (p.kinder[p.kinder.indexOf(this) + 1] || null) : null; },
      focus() { dom.fokus = this; },
    };
    return e;
  }
  const wurzel = knoten('body');
  const alle = (e, f, out) => { if (f(e)) out.push(e); e.kinder.forEach((k) => alle(k, f, out)); return out; };
  dom.document = {
    createElement: (t) => knoten(t),
    getElementById: (id) => alle(wurzel, (e) => e.id === id, [])[0] || null,
    querySelectorAll: (s) => (s.charAt(0) === '.' ? alle(wurzel, (e) => (' ' + e.className + ' ').indexOf(' ' + s.slice(1) + ' ') >= 0, []) : []),
  };
  dom.mit = (id, eltern) => { const e = knoten('div'); e.id = id; (eltern || wurzel).appendChild(e); return e; };
  return dom;
}

// Bestelldaten wie in submitOrder (erfunden)
function auftragBeispiel(extra) {
  return Object.assign({
    name: 'Erika Probe', phone: '+49 151 00000000', email: 'erika.probe@example.test', note: '',
    mode: 'pickup', payment: 'cash', items: [{ name: 'Kubis', qty: 2, price: 9.5, total: 19, double: false, isMenu: false }],
    subtotal: 19, discount: 0, dealDiscount: 0, loyaltyDiscount: 0, loyaltyApplied: false, loyaltyType: null,
    kontoToken: undefined, deliveryFee: 0, tip: 0, total: 19, isTest: false, testCode: null,
    cartSnapshot: { kubis: { menuId: 'kubis', qty: 2, double: false } }, promo: null, voucherCode: null, app: false,
    firmaCode: undefined, firmaName: undefined, company: null, invoiceAddress: null, vat: null, deliveryAddress: null,
    pickupTime: 'So schnell wie möglich', scheduledFor: null, isPreorder: false, customerOrderNo: 1,
    loyaltyProgress: { spent: 19, goal: 100, earned: 0, applied: false, doppelt: false },
  }, extra || {});
}

(async function main() {
  /* ======================================================================
     A  Anfragekörper und Versand
     ====================================================================== */
  abschnitt('A  Anfragekörper und Versand an send-email (N2, N3)');
  const A_TEILE = ['var FRISTEN', 'var BAR_BESCHAEFTIGT_MS', 'bestaetigungInhalt', 'bestaetigungSenden', 'barSenden', 'wartezeitAus', 'istZeitlimit'];
  async function sendeLauf(antworten, o) {
    const { code, fehlt } = teile(HTML, A_TEILE);
    if (fehlt.length) return { fehlt };
    let uhr = 1765000000000;
    const aufrufe = [], pausen = [], roh = [];
    const naechste = () => {
      const a = antworten[Math.min(aufrufe.length - 1, antworten.length - 1)];
      return typeof a === 'function' ? a() : Promise.resolve(a);
    };
    const ctx = {
      console: { error() {}, warn() {}, log() {} },
      Date: { now: () => uhr },
      warteMs: (ms) => { pausen.push(ms); uhr += ms; return Promise.resolve(); },
      fetchMitFrist: (url, opt, ms) => { aufrufe.push({ url, opt, ms }); uhr += (o && o.dauer) || 50; return naechste(); },
      fetch: (url, opt) => { roh.push({ url, opt }); aufrufe.push({ url, opt, ms: 0 }); return naechste(); },
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    const v = { reference: 'GNC-1765000000000', body: JSON.stringify(ctx.bestaetigungInhalt(Object.assign(auftragBeispiel(), { reference: 'GNC-1765000000000' }))) };
    const erg = await ctx.barSenden(v);
    return { erg, aufrufe, pausen, roh, v, ctx };
  }
  {
    const gut = () => antwort(200, { sent: 2, type: 'order_confirmation', statusUrl: 'https://example.test/s/GNC-1765000000000?k=abc', abholnr: 7 });
    const beschaeftigt = () => antwort(409, { error: 'Anfrage wird schon bearbeitet', retryAfter: 1 }, { 'Retry-After': '1' });
    let r = await sendeLauf([gut()]);
    ok('A0 bestaetigungInhalt, bestaetigungSenden, barSenden, FRISTEN gefunden', !r.fehlt, r.fehlt);
    if (!r.fehlt) {
      const a = r.aufrufe[0];
      ok('A1 send-email mit Schlüssel bestaetigung-<Referenz> und genau dem gespeicherten Körper',
        r.erg.art === 'ok' && a.url === '/.netlify/functions/send-email' && a.opt.headers['Idempotency-Key'] === 'bestaetigung-GNC-1765000000000' && a.opt.body === r.v.body,
        { art: r.erg.art, url: a.url, k: a.opt.headers['Idempotency-Key'] });
      ok('A2 Frist 20 s (FRISTEN.bestaetigung) über fetchMitFrist, kein ungeschütztes fetch', a.ms === 20000 && r.roh.length === 0, a.ms);
      ok('A3 Antwortdaten kommen mit (Abholnummer, Status-Link)', r.erg.daten && r.erg.daten.abholnr === 7);

      r = await sendeLauf([beschaeftigt(), beschaeftigt(), gut()]);
      ok('A4 409 „wird schon bearbeitet“ zweimal, dann 200: ok nach 3 Aufrufen', r.erg.art === 'ok' && r.aufrufe.length === 3, { art: r.erg.art, n: r.aufrufe.length });
      ok('A5 alle Versuche mit demselben Schlüssel und byte-gleichem Körper',
        r.aufrufe.every((x) => x.opt.headers['Idempotency-Key'] === 'bestaetigung-GNC-1765000000000' && x.opt.body === r.v.body));
      ok('A6 Retry-After abgewartet (je 1 s)', r.pausen.length === 2 && r.pausen.every((p) => p === 1000), r.pausen);

      r = await sendeLauf([beschaeftigt]);
      const gewartet = r.pausen.reduce((x, y) => x + y, 0);
      ok('A7 immer „wird schon bearbeitet“: nach etwa 10 s Schluss, Ergebnis ungeklärt', r.erg.art === 'unklar' && gewartet >= 8000 && gewartet <= 11000, { art: r.erg.art, gewartet });

      r = await sendeLauf([() => Promise.reject(zeitlimitFehler())]);
      ok('A8 Zeitablauf: ungeklärt, keine Wiederholung', r.erg.art === 'unklar' && r.erg.zeit === true && r.aufrufe.length === 1, { art: r.erg.art, n: r.aufrufe.length });
      r = await sendeLauf([() => Promise.reject(new TypeError('Failed to fetch'))]);
      ok('A9 Netzfehler: ungeklärt, keine Wiederholung', r.erg.art === 'unklar' && r.erg.netz === true && r.aufrufe.length === 1);
      for (const s of [500, 502, 503, 504, 408, 425, 429]) {
        r = await sendeLauf([antwort(s, { error: 'x' })]);
        ok('A10 HTTP ' + s + ': ungeklärt, genau ein Aufruf', r.erg.art === 'unklar' && r.aufrufe.length === 1, { art: r.erg.art, n: r.aufrufe.length });
      }
      r = await sendeLauf([antwort(422, { error: 'Idempotency-Key wurde schon für eine andere Anfrage benutzt' })]);
      ok('A11 422 (gleicher Schlüssel, anderer Inhalt): ungeklärt, nicht neu bestellen', r.erg.art === 'unklar' && r.aufrufe.length === 1);
      r = await sendeLauf([antwort(403, { error: 'firma', grund: 'limit', rest: 12.5 })]);
      ok('A12 403 firma: Firmenrechnung abgelehnt', r.erg.art === 'firma' && r.erg.daten.grund === 'limit' && r.erg.daten.rest === 12.5);
      r = await sendeLauf([antwort(400, { error: 'Missing required fields' })]);
      ok('A13 andere 4xx (400): endgültiger Fehler', r.erg.art === 'fehler' && r.aufrufe.length === 1);
      r = await sendeLauf([antwort(403, { error: 'forbidden' })]);
      ok('A14 403 ohne firma: endgültiger Fehler', r.erg.art === 'fehler');
      // Gesamtprüfung I1: 202 „läuft“ heißt im Barweg nicht „angekommen“. Ein
      // zweiter Barversuch neben einem lebenden ersten bekommt 409; 202 kommt
      // praktisch nur bei einem toten Halter, die Bestellung kann fehlen.
      r = await sendeLauf([antwort(202, { sent: 0, duplicate: true, laeuft: true, abholnr: 9 })]);
      const gewartet202 = r.pausen.reduce((x, y) => x + y, 0);
      ok('A15 nur 202 „läuft“: kein Erfolg, sondern wie „beschäftigt“ etwa alle 2 s erneut, nach etwa 10 s ungeklärt',
        r.erg.art === 'unklar' && r.aufrufe.length >= 4 && r.pausen.length >= 3 && r.pausen.every((p) => p === 2000)
        && gewartet202 >= 8000 && gewartet202 <= 11000,
        { art: r.erg.art, n: r.aufrufe.length, pausen: r.pausen });
      ok('A15a alle Versuche nach 202 mit demselben Schlüssel und byte-gleichem Körper',
        r.aufrufe.every((x) => x.opt.headers['Idempotency-Key'] === 'bestaetigung-GNC-1765000000000' && x.opt.body === r.v.body));
      r = await sendeLauf([antwort(202, { sent: 0, duplicate: true, laeuft: true, abholnr: 9 }), antwort(200, { sent: 0, duplicate: true, abholnr: 9 })]);
      ok('A15b erst 202, dann 200 duplicate: angekommen (ok) nach einer Pause von 2 s',
        r.erg.art === 'ok' && r.erg.status === 200 && r.erg.daten.duplicate === true && r.aufrufe.length === 2
        && r.pausen.length === 1 && r.pausen[0] === 2000, { art: r.erg.art, n: r.aufrufe.length, pausen: r.pausen });
      r = await sendeLauf([antwort(200, { sent: 0, duplicate: true, laeuft: true, abholnr: 9 }), antwort(200, { sent: 2, abholnr: 9 })]);
      ok('A15c auch 200 mit laeuft: true zählt als „läuft“, erst die fertige Antwort ist Erfolg',
        r.erg.art === 'ok' && r.erg.daten.sent === 2 && r.aufrufe.length === 2, { art: r.erg.art, n: r.aufrufe.length });
      r = await sendeLauf([antwort(200, { sent: 0, duplicate: true, abholnr: 4 })]);
      ok('A16 200 duplicate: angekommen (ok)', r.erg.art === 'ok' && r.erg.daten.duplicate === true);
      r = await sendeLauf([antwort(200, { sent: 2, abholnr: 5 }, { 'Idempotent-Replayed': 'true' })]);
      ok('A17 wiedergegebene Antwort: angekommen (ok)', r.erg.art === 'ok' && r.erg.daten.abholnr === 5);

      // Anfragekörper: dieselbe Whitelist wie bisher, kein Konto-Token
      const inhalt = r.ctx.bestaetigungInhalt(Object.assign(auftragBeispiel({ kontoToken: 'geheim-token-test', firmaName: 'Firma Test' }), { reference: 'GNC-2' }));
      const FELDER = ['reference', 'name', 'email', 'phone', 'note', 'mode', 'payment', 'items', 'subtotal', 'discount', 'promo', 'loyaltyDiscount',
        'deliveryFee', 'tip', 'total', 'scheduledFor', 'isPreorder', 'customerOrderNo', 'loyaltyProgress', 'pickupTime', 'deliveryAddress',
        'company', 'invoiceAddress', 'vat', 'voucherCode', 'app', 'isTest', 'testCode', 'cartSnapshot', 'loyaltyApplied', 'firmaCode'];
      ok('A18 Anfragekörper: type order_confirmation, alle bisherigen Felder, kein kontoToken',
        inhalt.type === 'order_confirmation' && JSON.stringify(Object.keys(inhalt.order)) === JSON.stringify(FELDER) && !('kontoToken' in inhalt.order),
        Object.keys(inhalt.order));
    }
  }
  {
    // Online-Rückkehr: sendOrderConfirmationEmails wie bisher (ohne Frist, Rückgabe true / false / firmaFehler)
    const { code, fehlt } = teile(HTML, ['bestaetigungInhalt', 'bestaetigungSenden', 'bestaetigungUebernehmen', 'sendOrderConfirmationEmails', 'wartezeitAus', 'istZeitlimit']);
    ok('A19 sendOrderConfirmationEmails und bestaetigungUebernehmen gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const lauf = async (a, auftrag) => {
        const aufrufe = [], log = [];
        const ctx = {
          console: { error() {}, warn() {}, log() {} },
          fetch: (url, opt) => { aufrufe.push({ url, opt }); return Promise.resolve(typeof a === 'function' ? a() : a); },
          fetchMitFrist: () => { log.push('frist'); return Promise.reject(new Error('darf nicht')); },
          abholnrAngekommen: (o) => log.push(['nr', o.abholnr]),
        };
        vm.createContext(ctx);
        vm.runInContext(code, ctx);
        const erg = await ctx.sendOrderConfirmationEmails(auftrag);
        return { erg, aufrufe, log };
      };
      const auftrag = Object.assign(auftragBeispiel({ payment: 'sumup' }), { reference: 'GNC-ON1' });
      let r = await lauf(antwort(200, { sent: 2, statusUrl: 'https://example.test/s/GNC-ON1?k=x', abholnr: 3 }), auftrag);
      ok('A20 Online-Rückkehr: true, Abholnummer und Status-Link übernommen, Schlüssel bestaetigung-<Referenz>, ohne Frist',
        r.erg === true && auftrag.abholnr === 3 && auftrag.statusUrl === 'https://example.test/s/GNC-ON1?k=x'
        && r.aufrufe[0].opt.headers['Idempotency-Key'] === 'bestaetigung-GNC-ON1' && !r.log.includes('frist'));
      r = await lauf(antwort(502, { error: 'E-Mail-Versand fehlgeschlagen' }), Object.assign(auftragBeispiel(), { reference: 'GNC-ON2' }));
      ok('A21 Online-Rückkehr bei 502: false wie bisher', r.erg === false);
      r = await lauf(antwort(403, { error: 'firma', grund: 'domain' }), Object.assign(auftragBeispiel(), { reference: 'GNC-ON3' }));
      ok('A22 Online-Rückkehr bei 403 firma: { firmaFehler } wie bisher', r.erg && r.erg.firmaFehler === 'domain');
      r = await lauf(() => Promise.reject(new TypeError('Failed to fetch')), Object.assign(auftragBeispiel(), { reference: 'GNC-ON4' }));
      ok('A23 Online-Rückkehr bei Netzfehler: false wie bisher', r.erg === false);
      r = await lauf(antwort(200, {}), Object.assign(auftragBeispiel({ email: '' }), { reference: 'GNC-ON5' }));
      ok('A24 ohne E-Mail: true ohne Aufruf wie bisher', r.erg === true && r.aufrufe.length === 0);
    }
  }

  /* ======================================================================
     B  Barvorgang
     ====================================================================== */
  abschnitt('B  Barvorgang in gnc_bar_vorgang_v1 (N2)');
  const B_TEILE = ['var BAR_VORGANG_KEY', 'var BAR_VORGANG_MAX_MS', 'var BAR_OFFEN', 'var BAR_VORGANG_TAB', 'barFingerabdruck', 'barVorgangLesen', 'barVorgangAnlegen', 'barVorgangLoeschen', 'barAuftrag', 'bestaetigungInhalt'];
  function vorgangWelt(o) {
    const { code, fehlt } = teile(HTML, B_TEILE);
    if (fehlt.length) return { fehlt };
    let uhr = 1765000000000;
    const ls = speicher((o && o.speicher) || {});
    const ctx = {
      Date: { now: () => uhr }, JSON, Object, String, Number, localStorage: ls,
      cart: { kubis: { menuId: 'kubis', qty: 2, double: false }, pommes: { menuId: 'pommes', qty: 1, dip: 'ketchup' } },
      checkoutMode: 'pickup', groupOrderNote: '', firmaCheckout: null, testPromoApplied: false, testOrderCode: '',
      coVollerName: (a, b) => [a, b].map((s) => String(s || '').trim()).filter(Boolean).join(' '),
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    const feld = (v) => ({ value: v });
    const form = {
      'co-first': feld('Erika'), 'co-last': feld('Probe'), 'co-phone': feld('+49 151 00000000'), 'co-email': feld('erika.probe@example.test'),
      'co-note': feld('ohne Zwiebeln'), 'co-street': feld(''), 'co-zip': feld(''), 'co-city': feld(''), 'co-company': feld(''),
      'co-inv-street': feld(''), 'co-inv-zip': feld(''), 'co-inv-city': feld(''), 'co-pickup-time': feld('asap'),
    };
    return { ctx, ls, form, vor: (ms) => { uhr += ms; }, jetzt: () => uhr };
  }
  {
    const w = vorgangWelt();
    ok('B0 Bausteine des Barvorgangs gefunden', !w.fehlt, w.fehlt);
    if (!w.fehlt) {
      const fp1 = w.ctx.barFingerabdruck(w.form, 'cash');
      ok('B1 Fingerabdruck: gleiche Bestellung, gleicher Wert', fp1 === w.ctx.barFingerabdruck(w.form, 'cash') && typeof fp1 === 'string' && fp1.length > 0);
      w.form['co-pickup-time'].value = '30';
      w.vor(60 * 1000);
      ok('B2 Abholzeit („in 30 Minuten“ hängt an der Uhr) und Uhrzeit zählen nicht', w.ctx.barFingerabdruck(w.form, 'cash') === fp1);
      w.form['co-pickup-time'].value = 'asap';
      // Reihenfolge der Einträge egal
      const umgedreht = {}; Object.keys(w.ctx.cart).reverse().forEach((k) => { umgedreht[k] = w.ctx.cart[k]; });
      w.ctx.cart = umgedreht;
      ok('B3 Reihenfolge im Warenkorb zählt nicht', w.ctx.barFingerabdruck(w.form, 'cash') === fp1);
      w.ctx.cart = Object.assign({}, w.ctx.cart, { kubis: { menuId: 'kubis', qty: 3, double: false } });
      const fp2 = w.ctx.barFingerabdruck(w.form, 'cash');
      ok('B4 geänderte Menge: anderer Fingerabdruck', fp2 !== fp1);
      w.ctx.cart = Object.assign({}, w.ctx.cart, { kubis: { menuId: 'kubis', qty: 2, double: false } });
      ok('B5 andere Zahlart (Firmenrechnung statt bar): anderer Fingerabdruck', w.ctx.barFingerabdruck(w.form, 'firma') !== w.ctx.barFingerabdruck(w.form, 'cash'));
      w.form['co-phone'].value = '+49 151 11111111';
      ok('B6 andere Telefonnummer: anderer Fingerabdruck', w.ctx.barFingerabdruck(w.form, 'cash') !== fp1);
      w.form['co-phone'].value = '+49 151 00000000';

      const auftrag = Object.assign(auftragBeispiel({ firmaName: 'Firma Test', loyaltyType: 'bonus' }), { reference: 'GNC-1765000000000' });
      const v = w.ctx.barVorgangAnlegen(fp1, auftrag);
      const gesp = JSON.parse(w.ls.getItem('gnc_bar_vorgang_v1') || 'null');
      ok('B7 Vorgang gespeichert: reference, fp, body, at', !!gesp && gesp.reference === 'GNC-1765000000000' && gesp.fp === fp1
        && gesp.at === w.jetzt() && typeof gesp.body === 'string', gesp && Object.keys(gesp));
      ok('B8 body ist genau der Anfragekörper an send-email', gesp && gesp.body === JSON.stringify(w.ctx.bestaetigungInhalt(auftrag)));
      const zurueck = w.ctx.barAuftrag(v);
      ok('B9 Bestelldaten für die Erfolgsseite aus dem Vorgang (Referenz, Summe, Firmenname)', zurueck.reference === 'GNC-1765000000000'
        && zurueck.total === 19 && zurueck.firmaName === 'Firma Test' && zurueck.loyaltyType === 'bonus' && !zurueck.kontoToken);
      w.vor(29 * 60 * 1000);
      ok('B10 nach 29 Minuten noch offen', !!w.ctx.barVorgangLesen() && w.ctx.barVorgangLesen().reference === 'GNC-1765000000000');
      w.vor(2 * 60 * 1000);
      ok('B11 nach 31 Minuten nicht mehr offen', w.ctx.barVorgangLesen() === null);
      w.ctx.barVorgangAnlegen(fp1, Object.assign(auftragBeispiel(), { reference: 'GNC-NEU' }));
      w.ctx.barVorgangLoeschen('GNC-ALT');
      ok('B12 Löschen nur, wenn noch derselbe Vorgang steht', JSON.parse(w.ls.getItem('gnc_bar_vorgang_v1')).reference === 'GNC-NEU');
      w.ctx.barVorgangLoeschen('GNC-NEU');
      ok('B13 Löschen mit passender Referenz', w.ls.getItem('gnc_bar_vorgang_v1') === null);
      w.ls.setItem('gnc_bar_vorgang_v1', '{kaputt');
      ok('B14 kaputter Eintrag zählt nicht als offen', w.ctx.barVorgangLesen() === null);

      // Gesamtprüfung Minor 4: der Vorbestell-Termin gehört zur Bestellung
      const ohne = w.ctx.barFingerabdruck(w.form, 'cash', '');
      const morgen = w.ctx.barFingerabdruck(w.form, 'cash', 'Morgen ab 11:15');
      ok('B15 anderer Vorbestell-Termin: anderer Fingerabdruck', ohne !== morgen);
      ok('B16 gleicher Termin: gleicher Fingerabdruck', morgen === w.ctx.barFingerabdruck(w.form, 'cash', 'Morgen ab 11:15'));
      ok('B17 kein Termin (leer, null, fehlt) zählt gleich', ohne === w.ctx.barFingerabdruck(w.form, 'cash', null) && ohne === w.ctx.barFingerabdruck(w.form, 'cash'));
    }
  }
  {
    // bestellTermin: dieselbe Regel für Bestellung (scheduledFor) und Fingerabdruck
    const { code, fehlt } = teile(HTML, ['bestellTermin']);
    ok('B18 bestellTermin gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const ctx = {
        checkoutMode: 'pickup', firmaCheckout: null,
        t: (k) => ({ 'co.preorder_when': '{day} ab {time}', 'co.today': 'Heute', 'co.firma_termin': 'Firma {day} {time}' }[k] || k),
        formatPreorderWhen: (next, mode) => (next ? 'Morgen ab ' + (mode === 'delivery' ? '11:45' : '11:15') : ''),
        firmaTerminText: () => ctx.__firma || null,
      };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      const T = (os, pay) => ctx.bestellTermin(os, pay);
      ok('B19 geöffnet: kein Termin', T({ mode: 'open', delivery: true }, 'cash') === '');
      ok('B20 Vorbestellung: Termin aus formatPreorderWhen', T({ mode: 'preorder', next: { offset: 1 } }, 'cash') === 'Morgen ab 11:15');
      ctx.checkoutMode = 'delivery';
      ok('B21 Lieferung vor dem Lieferstart: heute ab Lieferstart', T({ mode: 'open', delivery: true, deliveryPreorder: true, deliveryFromStr: '14:30' }, 'cash') === 'Heute ab 14:30');
      ctx.__firma = { day: 'Freitag', time: '12:00' };
      ok('B22 Firmen-Mittag mit Lieferung: fester Termin der Gruppe', T({ mode: 'open', delivery: true }, 'firma') === 'Firma Freitag 12:00'
        && T({ mode: 'open', delivery: true }, 'cash') === '');
    }
    const so = funktion(HTML, 'submitOrder') || '';
    // Zweite Nachbesserung, Punkt 4: der Abdruck nimmt den Termin ohne Sprache
    ok('B23 submitOrder: Fingerabdruck mit bestellTerminWert vor dem Lesen des Vorgangs, scheduledFor und Abdruck aus demselben Bestellstatus',
      /barFingerabdruck\(form, pay, bestellTerminWert\(getOrderingState\(\), pay\)\)/.test(so) && /let scheduledFor = bestellTermin\(os, pay\);/.test(so)
      && /const terminWert = bestellTerminWert\(os, pay\);/.test(so)
      && so.indexOf('bestellTerminWert(getOrderingState(), pay)') >= 0 && so.indexOf('bestellTerminWert(getOrderingState(), pay)') < so.indexOf('barVorgangLesen()')
      && !/barFingerabdruck\(form, pay, bestellTermin\(/.test(so));
  }

  {
    // Zweite Nachbesserung, Punkt 4: Termin ohne Sprache für den Abdruck.
    // bestellTermin liefert übersetzten Text; wechselt der Kunde zwischen zwei
    // Tipps die Sprache, wäre es sonst eine andere Bestellung.
    const { code, fehlt } = teile(HTML, ['bestellTermin', 'bestellTerminWert', 'formatPreorderWhen', 'vorbestellZeit', 'addMinutesToTime', 'parseTime']);
    ok('B24 bestellTerminWert und vorbestellZeit gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const TEXTE = {
        de: { 'co.preorder_when': '{day} ab {time}', 'co.today': 'Heute', 'co.tomorrow': 'Morgen', 'location.fri': 'Freitag', 'co.firma_termin': 'Firma {day} {time}' },
        en: { 'co.preorder_when': '{day} from {time}', 'co.today': 'Today', 'co.tomorrow': 'Tomorrow', 'location.fri': 'Friday', 'co.firma_termin': 'Company {day} {time}' },
      };
      const ctx = {
        Date, String, Number, Math, checkoutMode: 'pickup', firmaCheckout: null, sprache: 'de', lieferStart: null,
        t: (k) => TEXTE[ctx.sprache][k] || k,
        deliveryFromFor: () => ctx.lieferStart,
        firmaTerminText: () => (ctx.firmaCheckout && ctx.firmaCheckout.termin ? { day: ctx.sprache === 'de' ? 'Freitag' : 'Friday', time: ctx.firmaCheckout.termin.lieferZeit } : null),
      };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      const T = (os, pay) => ctx.bestellTermin(os, pay);
      const W = (os, pay) => ctx.bestellTerminWert(os, pay);
      const MORGEN = { offset: 1, dayIdx: 5, open: '11:00' };
      ok('B25 formatPreorderWhen unverändert (Abholung +15 min, Lieferung +45 min, nie vor dem Lieferstart)',
        ctx.formatPreorderWhen(MORGEN, 'pickup') === 'Morgen ab 11:15' && ctx.formatPreorderWhen(MORGEN, 'delivery') === 'Morgen ab 11:45'
        && ctx.formatPreorderWhen({ offset: 3, dayIdx: 5, open: '11:00' }, 'pickup') === 'Freitag ab 11:15' && ctx.formatPreorderWhen(null, 'pickup') === ''
        && (ctx.lieferStart = '14:30', ctx.formatPreorderWhen(MORGEN, 'delivery') === 'Morgen ab 14:30'),
        [ctx.formatPreorderWhen(MORGEN, 'pickup'), ctx.formatPreorderWhen(MORGEN, 'delivery')]);
      ctx.lieferStart = null;
      // Dieselben Termine in zwei Sprachen
      const faelle = [
        ['Vorbestellung Abholung', 'pickup', { mode: 'preorder', next: MORGEN }, 'cash'],
        ['Vorbestellung Lieferung', 'delivery', { mode: 'preorder', next: MORGEN }, 'cash'],
        ['Lieferung vor dem Lieferstart', 'delivery', { mode: 'open', delivery: true, deliveryPreorder: true, deliveryFromStr: '14:30' }, 'cash'],
        ['Firmen-Mittag', 'delivery', { mode: 'open', delivery: true }, 'firma'],
      ];
      ctx.firmaCheckout = { termin: { lieferung: '2026-12-11T11:00:00.000Z', lieferZeit: '12:00', wochentag: 5 } };
      const sprachfest = faelle.map(([name, modus, os, pay]) => {
        ctx.checkoutMode = modus;
        ctx.sprache = 'de'; const tDe = T(os, pay), wDe = W(os, pay);
        ctx.sprache = 'en'; const tEn = T(os, pay), wEn = W(os, pay);
        ctx.sprache = 'de';
        return { name, tDe, tEn, wDe, wEn, ok: tDe !== tEn && !!wDe && wDe === wEn };
      });
      ok('B26 gleicher Termin in zwei Sprachen: bestellTermin unterscheidet sich, bestellTerminWert ist gleich und nicht leer',
        sprachfest.every((x) => x.ok), sprachfest.filter((x) => !x.ok));
      ctx.checkoutMode = 'pickup';
      const wMorgen = W({ mode: 'preorder', next: MORGEN }, 'cash');
      ctx.checkoutMode = 'delivery';
      const wMorgenLief = W({ mode: 'preorder', next: MORGEN }, 'cash');
      ctx.lieferStart = '14:30';
      const wMorgenLiefSpaet = W({ mode: 'preorder', next: MORGEN }, 'cash');
      ctx.lieferStart = null;
      ctx.checkoutMode = 'pickup';
      const wAndererTag = W({ mode: 'preorder', next: { offset: 3, dayIdx: 1, open: '11:00' } }, 'cash');
      const wAndereZeit = W({ mode: 'preorder', next: { offset: 1, dayIdx: 5, open: '12:00' } }, 'cash');
      const werte = [wMorgen, wMorgenLief, wMorgenLiefSpaet, wAndererTag, wAndereZeit];
      ok('B27 anderer Termin (Tag, Öffnung, Lieferstart, Abholung oder Lieferung): anderer Wert', new Set(werte).size === werte.length, werte);
      const leer = [
        [{ mode: 'open', delivery: true }, 'cash', 'pickup'], [{ mode: 'open', delivery: true }, 'cash', 'delivery'],
        [{ mode: 'preorder', next: null }, 'cash', 'pickup'], [{ mode: 'open', delivery: true, deliveryPreorder: true, deliveryFromStr: '14:30' }, 'cash', 'pickup'],
      ].map(([os, pay, modus]) => { ctx.checkoutMode = modus; return { t: T(os, pay), w: W(os, pay) }; });
      ctx.firmaCheckout = null;
      ctx.checkoutMode = 'delivery';
      leer.push({ t: T({ mode: 'open', delivery: true }, 'firma'), w: W({ mode: 'open', delivery: true }, 'firma') });
      ok('B28 kein Termin: bestellTermin und bestellTerminWert beide leer (geöffnet, keine nächste Öffnung, Abholung vor dem Lieferstart, Firma ohne Termin)',
        leer.every((x) => x.t === '' && x.w === ''), leer);
    }
  }

  /* ======================================================================
     C  Ergebnis
     ====================================================================== */
  abschnitt('C  Ergebnis: Erfolg, abgelehnt, ungeklärt (N2, N3)');
  const C_TEILE = ['var FRISTEN', 'var BAR_BESCHAEFTIGT_MS', 'var BAR_VORGANG_KEY', 'var BAR_VORGANG_MAX_MS', 'var BAR_OFFEN', 'var BAR_VORGANG_TAB',
    'bestaetigungInhalt', 'bestaetigungSenden', 'bestaetigungUebernehmen', 'barSenden', 'barAbschicken', 'barErgebnis',
    'barVorgangLesen', 'barVorgangAnlegen', 'barVorgangLoeschen', 'barAuftrag', 'barNochmalPruefen', 'wartezeitAus', 'istZeitlimit',
    'barKorb', 'barOffenGueltig', 'barNeueReferenz', 'wkGleich'];
  function ergebnisWelt(antworten) {
    const { code, fehlt } = teile(HTML, C_TEILE);
    if (fehlt.length) return { fehlt };
    let uhr = 1765000000000;
    const log = [], aufrufe = [];
    const ls = speicher({});
    const ctx = {
      console: { error() {}, warn() {}, log() {} }, Date: { now: () => uhr }, JSON, Object, String, Number,
      localStorage: ls, document: { getElementById: () => null, querySelectorAll: () => [] },
      cart: { kubis: { menuId: 'kubis', qty: 2, double: false } }, checkoutStep: 'details', lastCompletedOrder: null, firmaCheckout: null,
      checkoutBusy: false, checkoutHintT: 0, clearTimeout: () => {}, setCheckoutHint: () => {}, t: (k) => k,
      warteMs: (ms) => { uhr += ms; return Promise.resolve(); },
      fetchMitFrist: (url, opt, ms) => {
        aufrufe.push({ url, opt, ms }); uhr += 50;
        const a = antworten[Math.min(aufrufe.length - 1, antworten.length - 1)];
        return typeof a === 'function' ? a() : Promise.resolve(a);
      },
      releaseCheckout: () => { log.push(['frei']); ctx.checkoutBusy = false; },
      resetCheckoutSubmitLabel: () => log.push(['reset']),
      lockCheckoutForm: () => {}, gncBusy: () => {}, gncIsBusy: () => false,
      commitOrderSuccess: (o, snap) => log.push(['erfolg', o, snap]),
      saveCart: () => { ls.setItem('gnc_cart_v1', JSON.stringify(ctx.cart)); },
      renderCart: () => log.push(['render', ctx.checkoutStep]),
      celebrateOrderSuccess: () => {}, setTimeout: () => 0,
      firmaAbgelehnt: (g, rest) => log.push(['firma', g, rest]),
      showOrderError: () => log.push(['fehlerbox']),
      barUnklarZeigen: (f) => log.push(['unklar', f]),
      barUnklarWeg: () => log.push(['unklarWeg']),
      abholnrAngekommen: () => {},
    };
    vm.createContext(ctx);
    vm.runInContext(code + '\n;this.__offen = () => BAR_OFFEN;', ctx);
    const v = ctx.barVorgangAnlegen('fp-test', Object.assign(auftragBeispiel(), { reference: 'GNC-C1' }));
    return { ctx, log, aufrufe, ls, v, hat: (n) => log.some((l) => l[0] === n), eintrag: (n) => log.find((l) => l[0] === n) };
  }
  {
    let w = ergebnisWelt([antwort(200, { sent: 2, statusUrl: 'https://example.test/s/GNC-C1?k=abc', abholnr: 11 })]);
    ok('C0 barAbschicken, barErgebnis, barNochmalPruefen gefunden', !w.fehlt, w.fehlt);
    if (!w.fehlt) {
      await w.ctx.barAbschicken(w.v);
      const e = w.eintrag('erfolg');
      ok('C1 Erfolg: Bestellung abgeschlossen mit Abholnummer und Status-Link aus der Antwort',
        !!e && e[1].reference === 'GNC-C1' && e[1].abholnr === 11 && e[1].statusUrl === 'https://example.test/s/GNC-C1?k=abc');
      ok('C2 Erfolg: Vorgang gelöscht, Korb leer, Erfolgsseite', w.ls.getItem('gnc_bar_vorgang_v1') === null
        && w.ls.getItem('gnc_cart_v1') === '{}' && w.ctx.checkoutStep === 'success' && w.ctx.lastCompletedOrder.reference === 'GNC-C1');

      // Gesamtprüfung I1: 202 „läuft“ ist im Barweg kein Erfolg
      w = ergebnisWelt([antwort(202, { sent: 0, duplicate: true, laeuft: true, abholnr: 12 })]);
      await w.ctx.barAbschicken(w.v);
      ok('C3 nur 202 „läuft“ bis zum Budgetende: ungeklärt, „Kam deine Bestellung an?“, Vorgang bleibt, kein Erfolg',
        w.hat('unklar') && !w.hat('erfolg') && !!w.ls.getItem('gnc_bar_vorgang_v1') && w.aufrufe.length > 1
        && w.aufrufe.every((a) => a.opt.body === w.v.body), { n: w.aufrufe.length, erfolg: w.hat('erfolg') });
      w = ergebnisWelt([antwort(202, { sent: 0, duplicate: true, laeuft: true, abholnr: 12 }), antwort(200, { sent: 0, duplicate: true, abholnr: 12 })]);
      await w.ctx.barAbschicken(w.v);
      ok('C3b erst 202, dann 200 duplicate: Erfolgsseite mit Abholnummer, Vorgang gelöscht',
        w.hat('erfolg') && w.eintrag('erfolg')[1].abholnr === 12 && w.ls.getItem('gnc_bar_vorgang_v1') === null && w.aufrufe.length === 2,
        { n: w.aufrufe.length });

      w = ergebnisWelt([antwort(200, { sent: 0, duplicate: true, abholnr: 13 })]);
      await w.ctx.barAbschicken(w.v);
      ok('C4 duplicate: Erfolgsseite mit Abholnummer, Vorgang gelöscht', w.hat('erfolg') && w.eintrag('erfolg')[1].abholnr === 13 && w.ls.getItem('gnc_bar_vorgang_v1') === null);

      w = ergebnisWelt([antwort(403, { error: 'firma', grund: 'limit', rest: 5 })]);
      await w.ctx.barAbschicken(w.v);
      ok('C5 Firmenrechnung abgelehnt: Vorgang gelöscht, firmaAbgelehnt wie bisher, kein Erfolg',
        w.ls.getItem('gnc_bar_vorgang_v1') === null && !!w.eintrag('firma') && w.eintrag('firma')[1] === 'limit' && w.eintrag('firma')[2] === 5 && !w.hat('erfolg'));

      w = ergebnisWelt([antwort(400, { error: 'reference' })]);
      await w.ctx.barAbschicken(w.v);
      ok('C6 andere 4xx: Vorgang gelöscht, Fehlerbox, kein „Nochmal prüfen“', w.ls.getItem('gnc_bar_vorgang_v1') === null && w.hat('fehlerbox') && !w.hat('unklar'));

      w = ergebnisWelt([() => Promise.reject(zeitlimitFehler())]);
      await w.ctx.barAbschicken(w.v);
      ok('C7 Zeitablauf: Vorgang bleibt, Zustand „Kam deine Bestellung an?“ mit Fokus, keine Fehlerbox, kein Erfolg',
        !!w.ls.getItem('gnc_bar_vorgang_v1') && w.hat('unklar') && w.eintrag('unklar')[1] === true && !w.hat('fehlerbox') && !w.hat('erfolg'));
      ok('C8 Kasse wieder frei (Knopf entsperrt)', w.hat('frei') && w.ctx.checkoutBusy === false);
      const offen = w.ctx.__offen();
      ok('C9 offener Vorgang für „Nochmal prüfen“ gemerkt', !!offen && offen.unklar === true && offen.vorgang.reference === 'GNC-C1');

      // „Nochmal prüfen“: Server antwortet jetzt (wiedergegebene Antwort)
      w.ctx.fetchMitFrist = (url, opt, ms) => { w.aufrufe.push({ url, opt, ms }); return Promise.resolve(antwort(200, { sent: 2, abholnr: 14 }, { 'Idempotent-Replayed': 'true' })); };
      await w.ctx.barNochmalPruefen(null);
      ok('C10 „Nochmal prüfen“: derselbe Schlüssel und byte-gleicher Körper wie beim ersten Versuch',
        w.aufrufe.length === 2 && w.aufrufe[0].opt.headers['Idempotency-Key'] === w.aufrufe[1].opt.headers['Idempotency-Key']
        && w.aufrufe[0].opt.body === w.aufrufe[1].opt.body && w.aufrufe[1].opt.body === w.v.body);
      ok('C11 danach Erfolgsseite mit Abholnummer aus der Antwort, Vorgang gelöscht',
        w.hat('erfolg') && w.eintrag('erfolg')[1].abholnr === 14 && w.ls.getItem('gnc_bar_vorgang_v1') === null && w.ctx.checkoutStep === 'success');

      w = ergebnisWelt([antwort(503, { error: 'x' })]);
      await w.ctx.barAbschicken(w.v);
      ok('C12 5xx: ungeklärt, Vorgang bleibt', w.hat('unklar') && !!w.ls.getItem('gnc_bar_vorgang_v1'));
      w = ergebnisWelt([antwort(422, { error: 'Idempotency-Key wurde schon für eine andere Anfrage benutzt' })]);
      await w.ctx.barAbschicken(w.v);
      ok('C13 422: ungeklärt statt neu bestellen, Vorgang bleibt', w.hat('unklar') && !!w.ls.getItem('gnc_bar_vorgang_v1') && !w.hat('erfolg'));

      // „Nochmal prüfen“ während schon etwas läuft: nichts Zweites
      w = ergebnisWelt([() => Promise.reject(new TypeError('Failed to fetch'))]);
      await w.ctx.barAbschicken(w.v);
      w.ctx.checkoutBusy = true;
      await w.ctx.barNochmalPruefen(null);
      ok('C14 „Nochmal prüfen“ bei laufender Bestellung: kein zweiter Aufruf', w.aufrufe.length === 1);
    }
  }

  /* ======================================================================
     D  submitOrder
     ====================================================================== */
  abschnitt('D  submitOrder: Barweg über den Vorgang (N2)');
  {
    const so = funktion(HTML, 'submitOrder') || '';
    ok('D0 submitOrder gefunden', !!so);
    ok('D1 Barweg legt keinen Vorgang je Klick mehr an (kein orderWithRef mit neuer Zeit an sendOrderConfirmationEmails)',
      !/sendOrderConfirmationEmails\(/.test(so) && !/Bewusst KEIN Timeout/.test(so));
    const sperre = so.indexOf('zahlungGesperrt()');
    const lesen = so.indexOf('barVorgangLesen()');
    const gutschein = so.indexOf("fetchMitFrist('/voucher-check'");
    const pause = so.indexOf('SHOP_STATUS.paused');
    ok('D2 offener Barvorgang mit gleichem Fingerabdruck wird vor Pause, Bestand und Gutschein-Prüfung erkannt',
      lesen > 0 && /barFingerabdruck\(form, pay, /.test(so) && lesen < pause && lesen < gutschein && /\.fp === barFp/.test(so), { lesen, pause, gutschein });
    ok('D3 Sperre (ungeklärte Online-Zahlung) gilt auch für bar und Firmenrechnung, vor jedem Weg',
      sperre > 0 && sperre < so.indexOf('checkoutBusy = true') && sperre < lesen && sperre < so.indexOf('barAbschicken('));
    // Gesamtprüfung C1: der offene Barvorgang wird für JEDE Zahlart gelesen, auch online
    ok('D4 gleicher Vorgang: denselben gespeicherten Körper noch einmal senden; offener Vorgang auch vor einer Online-Zahlung gelesen',
      /const offenBar = barVorgangLesen\(\);\s*if \(offenBar\) \{\s*if \(barFp && offenBar\.fp === barFp\) return barAbschicken\(offenBar\);/.test(so)
      && !/if \(barFp\) \{\s*const offen/.test(so));
    ok('D5 neuer Vorgang mit neuer Referenz und gespeichertem Körper (Abdruck mit dem Termin des Körpers, ohne Sprache)',
      /barVorgangAnlegen\(barFingerabdruck\(form, pay, terminWert\), \{ \.\.\.orderData, reference: 'GNC-' \+ Date\.now\(\) \}\)/.test(so)
      && /return barAbschicken\(vorgang, true\)/.test(so));
    const fr = varZeile(HTML, 'FRISTEN') || '';
    let F = {};
    try { F = vm.runInNewContext(fr.replace(/^var FRISTEN\s*=\s*/, '(').replace(/;\s*$/, ')')) || {}; } catch (e) { F = {}; }
    ok('D6 FRISTEN.bestaetigung = 20 s, übrige Fristen unverändert', F.bestaetigung === 20000 && F.kasse === 20000 && F.status === 15000, F);
    ok('D7 Barvorgang im Speicher unter gnc_bar_vorgang_v1', /const BAR_VORGANG_KEY = 'gnc_bar_vorgang_v1';/.test(HTML));
    const aufrufer = [...HTML.matchAll(/sendOrderConfirmationEmails\(/g)].length;
    ok('D8 sendOrderConfirmationEmails nur noch für die Online-Rückkehr (Definition und ein Aufruf)', aufrufer === 2, aufrufer);
  }

  /* ======================================================================
     E  Zustand „Kam deine Bestellung an?“ und Fehlerbox
     ====================================================================== */
  abschnitt('E  Zustand „Kam deine Bestellung an?“ und Fehlerbox (N3)');
  {
    const { code, fehlt } = teile(HTML, ['var BAR_OFFEN', 'barUnklarZeigen', 'barUnklarWeg', 'showOrderError', 'zahlungKontaktHtml', 'checkoutSubmitBtn',
      'var BAR_VORGANG_KEY', 'var BAR_VORGANG_MAX_MS', 'var BAR_VORGANG_TAB', 'barVorgangLesen', 'barVorgangAnlegen', 'barKorb', 'barOffenGueltig', 'wkGleich', 'bestaetigungInhalt']);
    ok('E0 barUnklarZeigen, barUnklarWeg, showOrderError gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const dom = miniDom();
      const footer = dom.mit('cartFooter');
      const minWarn = dom.mit('coMinWarn', footer);
      dom.mit('summe', footer);
      const knopf = dom.mit('coSubmit', footer);
      // Der Zustand gilt nur für den gespeicherten Vorgang mit passendem Warenkorb (I1)
      const ctx = {
        document: dom.document, checkoutStep: 'details', window: {},
        t: (k) => '[' + k + ']<b>',
        escG: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
        Date: { now: () => 1765000000000 }, JSON, Object, localStorage: speicher({}),
        cart: { kubis: { menuId: 'kubis', qty: 2, double: false } },
      };
      vm.createContext(ctx);
      vm.runInContext(code + '\n;this.__setze = (o) => { BAR_OFFEN = o; };', ctx);
      ctx.barVorgangAnlegen('fp-e', Object.assign(auftragBeispiel(), { reference: 'GNC-E1' }));
      ctx.__setze({ vorgang: { reference: 'GNC-E1' }, auftrag: {}, unklar: true });
      ctx.barUnklarZeigen(true);
      const box = dom.document.getElementById('barUnklar');
      const h = box ? box.innerHTML : '';
      ok('E1 Zustand mit Titel, Text, Knopf „Nochmal prüfen“ (barNochmalPruefen), Telefon und E-Mail',
        /\[co\.order_unsure_title\]/.test(h) && /\[co\.order_unsure\]/.test(h) && /\[co\.order_check_again\]/.test(h)
        && /data-on-click="barNochmalPruefen\(this\)"/.test(h) && /href="tel:\+4915118540604"/.test(h) && /href="mailto:info@grillnchill-foodtruck\.de"/.test(h), h);
      ok('E2 Texte escaped, kein style=-Attribut', !/<b>/.test(h) && !/style=/.test(h));
      const pos = (e) => footer.kinder.indexOf(e);
      ok('E3 über Summe und Bestellknopf (nach coMinWarn)', !!box && box.parentNode === footer && pos(box) === pos(minWarn) + 1 && pos(box) < pos(knopf), footer.kinder.map((k) => k.id));
      ok('E4 Fokus auf dem Zustand, als Meldung vorgelesen (role alert)', dom.fokus === box && box.getAttribute('role') === 'alert');
      ctx.barUnklarZeigen(false);
      ok('E5 erneuter Aufbau: Zustand steht nur einmal da', footer.kinder.filter((k) => k.id === 'barUnklar').length === 1);
      ctx.barUnklarWeg();
      ok('E6 barUnklarWeg entfernt den Zustand', !dom.document.getElementById('barUnklar'));
      ctx.__setze({ vorgang: { reference: 'GNC-E1' }, auftrag: {}, unklar: true });
      ctx.checkoutStep = 'cart';
      ctx.barUnklarZeigen(false);
      ok('E7 nur in Schritt 3 (Kasse)', !dom.document.getElementById('barUnklar'));

      ctx.checkoutStep = 'details';
      ctx.showOrderError({ reference: 'GNC-E2' });
      const fb = dom.document.querySelectorAll('.order-error-box')[0];
      const fh = fb ? fb.innerHTML : '';
      ok('E8 Fehlerbox übersetzt (co.order_failed_call), mit Telefon und E-Mail, ohne „klick erneut“ und ohne style=',
        /\[co\.order_failed_call\]/.test(fh) && /href="tel:\+4915118540604"/.test(fh) && /href="mailto:info@grillnchill-foodtruck\.de"/.test(fh)
        && !/klick erneut|style=/.test(fh), fh);
      ctx.showOrderError({ reference: 'GNC-E2' });
      ok('E9 Fehlerbox stapelt sich nicht', dom.document.querySelectorAll('.order-error-box').length === 1);
    }
    const so = funktion(HTML, 'showOrderError') || '';
    ok('E10 showOrderError: kein fest deutscher Text mehr', !/Bitte klick erneut|konnte nicht übermittelt/.test(so));
    const rc = /renderCart = function \(\) \{[\s\S]*?\};/.exec(HTML);
    ok('E11 Zustand übersteht den Neuaufbau des Warenkorbs (renderCart)', !!rc && /barUnklarZeigen\(false\)/.test(rc[0]));
    ok('E12 Titel im Zustand hervorgehoben (CSS .zahl-titel)', /\.zahl-pruef \.zahl-titel\s*\{/.test(HTML));
  }

  /* ======================================================================
     F  Warenkorb nach Zurück und im zweiten Tab
     ====================================================================== */
  abschnitt('F  Warenkorb nach Zurück (D2) und bei Änderung in anderem Tab (E8)');
  {
    const ps = /window\.addEventListener\('pageshow', \(e\) => \{([\s\S]*?)\n\}\);/.exec(HTML);
    const p = ps ? ps[1] : '';
    ok('F1 pageshow (persisted) lädt den Warenkorb neu, vor der Zahlungsprüfung', /if \(e\.persisted\) \{ try \{ warenkorbAbgleichen\(\); \}/.test(p)
      && p.indexOf('warenkorbAbgleichen()') < p.indexOf('handlePaymentReturn()'));
    ok('F2 pageshow: Knopf entsperren, handlePaymentReturn und gncNativeResync bleiben', /resetCheckoutSubmitLabel\(\)/.test(p)
      && /if \(e\.persisted\) \{ try \{ handlePaymentReturn\(\); \}/.test(p) && /gncNativeResync\(\)/.test(p));
    // Der Listener ist seit der Nachbesserung eine benannte Funktion (vm-Test in I/M2)
    const s = funktion(HTML, 'tabSpeicherGeaendert') || '';
    ok('F3 storage-Listener vorhanden', !!s && /\nwindow\.addEventListener\('storage', tabSpeicherGeaendert\);/.test(HTML));
    ok('F4 gnc_cart_v1 aus anderem Tab: Warenkorb neu laden', /e\.key === CART_STORE_KEY[\s\S]{0,80}warenkorbAbgleichen\(\)/.test(s));
    ok('F5 gnc_pending_v1 aus anderem Tab: nur zahlungPruefungAnstossen(), nie handlePaymentReturn()',
      /e\.key === PENDING_STORE_KEY/.test(s) && /zahlungPruefungAnstossen\(\)/.test(s) && !/handlePaymentReturn\(/.test(s));
    ok('F6 Vorgang im anderen Tab abgeschlossen: Erfolgsseite wie bei D2 (nur für genau diesen Vorgang, M2)',
      /var neu = !e\.newValue && wkNeuereBestellung\(\);/.test(s) && /if \(neu && alt && alt\.reference === neu\.ref\) warenkorbAbgleichen\(\{ bestellt: true \}\)/.test(s));
    const lc = funktion(HTML, 'saveCart') || '';
    ok('F7 saveCart merkt den Stand der Seite', /wkStandMerken\(\)/.test(lc));
    ok('F8 loadCart merkt den Stand der Seite', /wkStandMerken\(\)/.test(funktion(HTML, 'loadCart') || ''));

    const F_TEILE = ['var WK_STAND', 'var WK_MAX_MENGE', 'wkEintragOk', 'korbAusSpeicher', 'wkStandMerken', 'wkNeuereBestellung', 'wkBestellungAus',
      'wkGleich', 'warenkorbAbgleichen', 'wkNeuZeichnen'];
    function abgleichWelt(o) {
      const { code, fehlt } = teile(HTML, F_TEILE);
      if (fehlt.length) return { fehlt };
      let uhr = 1765000000000;
      const log = [];
      const ls = speicher(o.speicher || {});
      const ctx = {
        Date: { now: () => uhr }, JSON, Object, String, Number, Array, Math,
        localStorage: ls, CART_STORE_KEY: 'gnc_cart_v1', ACTIVE_ORDER_KEY: 'gnc_active_order_v1',
        MENU: [{ id: 'kubis' }, { id: 'pommes' }, { id: 'cola' }],
        cart: o.cart || {}, checkoutStep: o.schritt || 'details', checkoutBusy: !!o.busy, lastCompletedOrder: null, KASSE_W: null,
        zahlungLaeuftJetzt: () => !!o.laeuft,
        getActiveOrder: () => { try { const a = JSON.parse(ls.getItem('gnc_active_order_v1') || 'null'); return a && a.ref && a.k ? a : null; } catch (e) { return null; } },
        renderMenu: () => log.push('menu'),
        renderCart: () => { log.push('render'); if (!Object.keys(ctx.cart).length && ctx.checkoutStep !== 'success') ctx.checkoutStep = 'cart'; },
        updateCartUI: () => log.push('ui'),
        kasseWidgetAufraeumen: () => log.push('widgetWeg'),
      };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      vm.runInContext('wkStandMerken()', ctx);
      return { ctx, ls, log, vor: (ms) => { uhr += ms; }, jetzt: () => uhr };
    }
    const KORB = { kubis: { menuId: 'kubis', qty: 2, double: false } };
    const aktiv = (ref, at, nr) => JSON.stringify({ ref, k: 'abc123', mode: 'pickup', at, nr });
    let w = abgleichWelt({ cart: Object.assign({}, KORB), speicher: { gnc_cart_v1: JSON.stringify(KORB) } });
    ok('F9 Bausteine des Abgleichs gefunden', !w.fehlt, w.fehlt);
    if (!w.fehlt) {
      // Kasse mit Artikeln, inzwischen anderswo bestellt (Rückkehr von SumUp in neuer Seite, anderer Tab)
      w.vor(60000);
      w.ls.setItem('gnc_active_order_v1', aktiv('GNC-F1', w.jetzt(), 23));
      w.ls.setItem('gnc_cart_v1', '{}');
      w.vor(1000);
      let geaendert = w.ctx.warenkorbAbgleichen();
      ok('F10 Korb im Speicher leer, jüngere Bestellung: Erfolgsseite statt Kasse mit alten Artikeln',
        geaendert === true && Object.keys(w.ctx.cart).length === 0 && w.ctx.checkoutStep === 'success'
        && w.ctx.lastCompletedOrder && w.ctx.lastCompletedOrder.reference === 'GNC-F1' && w.ctx.lastCompletedOrder.abholnr === 23
        && /\/s\/GNC-F1\?k=abc123$/.test(w.ctx.lastCompletedOrder.statusUrl), w.ctx.lastCompletedOrder);
      ok('F11 neu gezeichnet (Karte, Warenkorb, Zähler)', w.log.includes('menu') && w.log.includes('render') && w.log.includes('ui'));
      w.log.length = 0;
      ok('F12 zweiter Abgleich ändert nichts mehr', w.ctx.warenkorbAbgleichen() === false && w.log.length === 0);

      // Korb leer, aber keine jüngere Bestellung (z. B. im anderen Tab geleert)
      w = abgleichWelt({ cart: Object.assign({}, KORB), speicher: { gnc_cart_v1: JSON.stringify(KORB), gnc_active_order_v1: aktiv('GNC-ALT', 1764990000000, 5) } });
      w.ls.setItem('gnc_cart_v1', '{}');
      geaendert = w.ctx.warenkorbAbgleichen();
      ok('F13 Korb leer ohne jüngere Bestellung: leerer Korb, keine Kasse, keine Erfolgsseite',
        geaendert && Object.keys(w.ctx.cart).length === 0 && w.ctx.checkoutStep !== 'details' && w.ctx.checkoutStep !== 'success');

      // Anderer Inhalt: neu laden, zurück zu Schritt 1
      w = abgleichWelt({ cart: Object.assign({}, KORB), speicher: { gnc_cart_v1: JSON.stringify(KORB) } });
      const NEU = Object.assign({}, KORB, { cola: { menuId: 'cola', qty: 1 } });
      w.ls.setItem('gnc_cart_v1', JSON.stringify(NEU));
      w.ctx.warenkorbAbgleichen();
      ok('F14 anderer Inhalt: Warenkorb aus dem Speicher, Abhol-/Lieferwahl neu bestätigen (Schritt 1)',
        JSON.stringify(w.ctx.cart) === JSON.stringify(NEU) && w.ctx.checkoutStep === 'cart');
      // Gleicher Inhalt in anderer Reihenfolge: nichts tun
      w = abgleichWelt({ cart: { kubis: KORB.kubis, cola: { menuId: 'cola', qty: 1 } }, speicher: {} });
      w.ls.setItem('gnc_cart_v1', JSON.stringify({ cola: { menuId: 'cola', qty: 1 }, kubis: KORB.kubis }));
      ok('F15 gleicher Inhalt, andere Reihenfolge: nichts neu aufbauen', w.ctx.warenkorbAbgleichen() === false && w.ctx.checkoutStep === 'details');
      // Eigene Bestellung läuft: nicht dazwischenfunken
      w = abgleichWelt({ cart: Object.assign({}, KORB), busy: true, speicher: { gnc_cart_v1: '{}' } });
      ok('F16 eigene Bestellung läuft (checkoutBusy): Warenkorb bleibt', w.ctx.warenkorbAbgleichen() === false && Object.keys(w.ctx.cart).length === 1);
      w = abgleichWelt({ cart: Object.assign({}, KORB), laeuft: true, speicher: { gnc_cart_v1: '{}' } });
      ok('F17 eigene Zahlung läuft: Warenkorb bleibt', w.ctx.warenkorbAbgleichen() === false && Object.keys(w.ctx.cart).length === 1);
      // Vorgang im anderen Tab bezahlt abgeschlossen, Korb dort noch nicht geleert
      w = abgleichWelt({ cart: Object.assign({}, KORB), speicher: { gnc_cart_v1: JSON.stringify(KORB) } });
      w.vor(5000);
      w.ls.setItem('gnc_active_order_v1', aktiv('GNC-F18', w.jetzt(), 31));
      w.ctx.warenkorbAbgleichen({ bestellt: true });
      ok('F18 bestellt-Meldung (gnc_pending_v1 weg, jüngere Bestellung): Erfolgsseite, Korb leer',
        w.ctx.checkoutStep === 'success' && Object.keys(w.ctx.cart).length === 0 && w.ctx.lastCompletedOrder.reference === 'GNC-F18');
      // Ältere Bestellung als der Stand der Seite: keine Erfolgsseite
      w = abgleichWelt({ cart: Object.assign({}, KORB), speicher: { gnc_cart_v1: JSON.stringify(KORB) } });
      w.ls.setItem('gnc_active_order_v1', aktiv('GNC-F19', w.jetzt() - 60000, 2));
      w.ctx.warenkorbAbgleichen({ bestellt: true });
      ok('F19 Bestellung älter als der Stand der Seite: keine Erfolgsseite, Korb bleibt', w.ctx.checkoutStep === 'details' && Object.keys(w.ctx.cart).length === 1);
      // Dieselbe laufende Bestellung wie beim Stand der Seite (nur aufgefrischt): keine Erfolgsseite
      w = abgleichWelt({ cart: Object.assign({}, KORB), speicher: { gnc_cart_v1: JSON.stringify(KORB), gnc_active_order_v1: aktiv('GNC-F20', 1764999000000, 2) } });
      vm.runInContext('wkStandMerken()', w.ctx);
      w.vor(5000);
      w.ls.setItem('gnc_active_order_v1', aktiv('GNC-F20', w.jetzt(), 3));
      w.ls.setItem('gnc_cart_v1', '{}');
      w.ctx.warenkorbAbgleichen();
      ok('F20 Bestellung, die die Seite schon kannte (nur Abholnummer nachgetragen): leerer Korb statt Erfolgsseite', w.ctx.checkoutStep !== 'success' && Object.keys(w.ctx.cart).length === 0);
    }
    // Erfolgsseite kommt ohne Zahlart und Adresse aus (Daten aus gnc_active_order_v1)
    const rcf = funktion(HTML, 'renderCart') || '';
    ok('F21 Erfolgsseite: Zeile Zahlart nur mit bekannter Zahlart', /\$\{o\.payment \? `<div class="success-row"><span class="label">\$\{t\('co\.s_payment'\)\}/.test(rcf));
    ok('F22 Erfolgsseite: Lieferadresse nur, wenn bekannt', /if \(isDelivery && o\.deliveryAddress\)/.test(rcf));
    ok('F23 Erfolgsseite aus anderem Tab: keine geratene Abholzeit (ohneDetails)', /\$\{o\.ohneDetails \? '' : `<p class="success-when">/.test(rcf)
      && /ohneDetails: true/.test(funktion(HTML, 'wkBestellungAus') || ''));
  }

  /* ======================================================================
     G  Zweiter Tab: offene Kasse eines anderen Tabs (E8)
     ====================================================================== */
  abschnitt('G  Offene Kasse eines anderen Tabs nicht stornieren (E8)');
  const D_TEILE = ['var FRISTEN', 'var ZAHLUNG_PRUEFUNG', 'var zahlungPruefLauf', 'var zahlungPrueftSichtbar', 'var ZAHLUNG_TAKT_MS',
    'handlePaymentReturn', 'zahlungRueckkehrPruefen', 'zahlungsUrteil', 'zahlungGesperrt', 'zahlungPruefungSperren',
    'zahlungPruefungUngeklaert', 'zahlungTaktStarten', 'zahlungPruefungTakt', 'zahlungPruefungBeenden', 'zahlungJetztPruefen',
    'vorgangStornieren', 'pendingAendern', 'istZeitlimit',
    'var ZAHLUNG_ALT', 'var ZAHLUNG_SPERRE_MAX_MS', 'pendingZeitstempel', 'pendingZuAlt', 'zahlungAltSetzen', 'zahlungUnklarZeigen',
    'var ZAHLUNG_FREMD_MS', 'var KASSE_TAB_KEY', 'vorgangFremdUndJung', 'kasseTabMerken'];
  function rueckkehrWelt(o) {
    const { code, fehlt } = teile(HTML, D_TEILE);
    if (fehlt.length) return { fehlt };
    const uhr = falscheUhr();
    const log = [], anfragen = [];
    const ls = speicher(o.speicher || {});
    const ss = speicher(o.sitzung || {});
    const ctx = {
      console: { error() {}, warn() {}, log() {} },
      Promise, JSON, String, Number, Object, Array, URLSearchParams, encodeURIComponent,
      Date: { now: () => uhr.jetzt() },
      setTimeout: uhr.setTimeout, clearTimeout: uhr.clearTimeout, setInterval: uhr.setInterval, clearInterval: uhr.clearInterval,
      SUMUP_ENDPOINT: '/.netlify/functions/sumup-checkout', PENDING_STORE_KEY: 'gnc_pending_v1',
      localStorage: ls, sessionStorage: ss,
      window: { location: { search: o.suche || '', pathname: '/' }, history: { replaceState: () => log.push(['url']) } },
      document: { hidden: false, getElementById: () => null },
      t: (k) => k, gncAppSuche: () => '',
      cart: { a: { qty: 1 } }, checkoutStep: 'cart', lastCompletedOrder: null,
      resetCheckoutSubmitLabel: () => log.push(['reset']),
      gncWaitOverlay: (a) => log.push(['ebene', a]),
      gncWaitHide: () => log.push(['ebeneWeg']),
      gncBusy: () => {}, gncIsBusy: () => false,
      stelleKasseWieder: () => { log.push(['wieder']); ctx.checkoutStep = 'details'; },
      openCart: (x) => log.push(['korbAuf', x]),
      zahlungPruefungZeigen: () => log.push(['pruefZeigen']),
      zahlungAltZeigen: () => log.push(['altZeigen']),
      renderCart: () => log.push(['render']),
      flashCartNotice: (x) => log.push(['notice', x]),
      sendOrderConfirmationEmails: () => { log.push(['mail']); return Promise.resolve(true); },
      commitOrderSuccess: () => log.push(['erfolg']),
      saveCart: () => {}, celebrateOrderSuccess: () => {},
      zahlungPruefBoxSync: () => log.push(['box']),
      fetchMitFrist: (url, opt, ms) => { anfragen.push({ url, opt, ms }); return o.netz(url, opt, ms); },
    };
    ctx.window.document = ctx.document;
    vm.createContext(ctx);
    vm.runInContext(code + '\n;this.__sperre = () => zahlungGesperrt(); this.__zustand = () => ZAHLUNG_PRUEFUNG;', ctx);
    return { ctx, uhr, log, anfragen, ls, ss, hat: (n) => log.some((l) => l[0] === n), zahl: (n) => log.filter((l) => l[0] === n).length,
      storno: () => anfragen.filter((a) => /sumup-checkout/.test(a.url) && /cancelOnly/.test((a.opt && a.opt.body) || '')).length };
  }
  const MIN = 60000, JETZT0 = 1765000000000;
  const P = (ref, extra) => JSON.stringify(Object.assign({ reference: ref, checkoutId: 'ck-' + ref, order: { reference: ref, total: 21.5, email: 'erika@example.test' }, cartSnapshot: { a: { qty: 1 } } }, extra || {}));
  const netz = (status) => (url) => {
    if (/sumup-status/.test(url)) return Promise.resolve(antwort(200, { status: typeof status === 'function' ? status() : status }));
    if (/sumup-checkout/.test(url)) return Promise.resolve(antwort(200, { ok: true, cancelled: true, bezahlt: false, unklar: false }));
    if (/order-status/.test(url)) return Promise.resolve(antwort(200, {}));
    return Promise.resolve(antwort(404, {}));
  };
  {
    // Tab B lädt neu, Tab A hat seit 2 Minuten eine offene Kasse (PENDING)
    const w = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-G1', { seit: JETZT0 - 2 * MIN }) }, netz: netz('PENDING') });
    ok('G0 Bausteine gefunden (vorgangFremdUndJung, kasseTabMerken, ZAHLUNG_FREMD_MS, KASSE_TAB_KEY)', !w.fehlt, w.fehlt);
    if (!w.fehlt) {
      await w.ctx.handlePaymentReturn();
      await ruhe(); await w.uhr.vor(500);
      const p = JSON.parse(w.ls.getItem('gnc_pending_v1') || 'null');
      ok('G1 anderer Tab, 2 Minuten alt, PENDING: kein Storno (cancelOnly) an den Server', w.storno() === 0, w.anfragen.map((a) => a.url));
      ok('G2 Vorgang bleibt unverändert liegen (kein Merker zurueck)', !!p && p.reference === 'GNC-G1' && !p.zurueck);
      ok('G3 nichts anzeigen: keine Warte-Ebene, Warenkorb bleibt zu, Kasse nicht wiederhergestellt', !w.hat('ebene') && !w.hat('korbAuf') && !w.hat('wieder'));
      ok('G4 keine Sperre danach (wie PENDING mit Merker)', !w.ctx.__sperre());

      // Älter als 15 Minuten: wie bisher (Rückzieher, Storno)
      const w2 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-G2', { seit: JETZT0 - 20 * MIN }) }, netz: netz('PENDING') });
      await w2.ctx.handlePaymentReturn();
      await ruhe(); await w2.uhr.vor(500);
      ok('G5 älter als 15 Minuten: Rückzieher wie bisher (Storno, Kasse wieder offen)', w2.storno() === 1 && w2.hat('wieder') && w2.hat('korbAuf'));

      // Derselbe Tab (Merker in sessionStorage): Rückkehr ohne bfcache bleibt ein Rückzieher
      const w3 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-G3', { seit: JETZT0 - 2 * MIN }) }, sitzung: { gnc_kasse_tab_v1: 'GNC-G3' }, netz: netz('PENDING') });
      await w3.ctx.handlePaymentReturn();
      await ruhe(); await w3.uhr.vor(500);
      ok('G6 eigener Tab (Kasse hier angelegt), 2 Minuten alt: Rückzieher wie bisher', w3.storno() === 1 && w3.hat('wieder'));

      // Rückkehr von SumUp (?payment=return): immer der eigene Vorgang
      const w4 = rueckkehrWelt({ suche: '?payment=return&ref=GNC-G4', speicher: { gnc_pending_v1: P('GNC-G4', { seit: JETZT0 - 2 * MIN }) }, netz: netz('PENDING') });
      await w4.ctx.handlePaymentReturn();
      await ruhe(); await w4.uhr.vor(500);
      ok('G7 Rückkehr mit ?payment=return: Rückzieher wie bisher', w4.storno() === 1);

      // Fremder junger Vorgang, PAID: abschließen wie bisher
      const w5 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-G5', { seit: JETZT0 - 2 * MIN }) }, netz: netz('PAID') });
      await w5.ctx.handlePaymentReturn();
      await ruhe(); await w5.uhr.vor(500);
      ok('G8 anderer Tab, bezahlt: Bestellung abgeschlossen wie bisher', w5.zahl('erfolg') === 1 && !w5.ls.getItem('gnc_pending_v1'));

      // Fremder junger Vorgang, Status unklar: still gesperrt, Takt prüft leise; dann PENDING → kein Storno
      let st = 'NETZ';
      const w6 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-G6', { seit: JETZT0 - 2 * MIN }) }, netz: (url) => {
        if (/sumup-status/.test(url)) return st === 'NETZ' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(antwort(200, { status: st }));
        return netz('PENDING')(url);
      } });
      await w6.ctx.handlePaymentReturn();
      await ruhe();
      ok('G9 anderer Tab, Status unklar: gesperrt, aber still (kein Warenkorb, keine Warte-Ebene)', w6.ctx.__sperre() && !w6.hat('korbAuf') && !w6.hat('ebene'));
      st = 'PENDING';
      await w6.uhr.vor(15000);
      ok('G10 Takt findet PENDING: kein Storno, Sperre endet', w6.storno() === 0 && !w6.ctx.__sperre() && !!w6.ls.getItem('gnc_pending_v1'));

      // Kasse merkt sich den Tab
      vm.runInContext('kasseTabMerken("GNC-G11")', w.ctx);
      ok('G11 kasseTabMerken schreibt die Referenz in sessionStorage (gnc_kasse_tab_v1)', w.ss.getItem('gnc_kasse_tab_v1') === 'GNC-G11');
      w.ctx.sessionStorage = undefined;
      ok('G12 ohne sessionStorage: im Zweifel fremd (nicht stornieren)', vm.runInContext('vorgangFremdUndJung(' + JSON.stringify({ reference: 'GNC-G11', seit: JETZT0 }) + ')', w.ctx) === true);
    }
    const so = (funktion(HTML, 'submitOrder') || '') + '\n' + (funktion(HTML, 'kasseWidgetRueckfall') || '');
    const merken = [...so.matchAll(/localStorage\.setItem\(PENDING_STORE_KEY, JSON\.stringify\(\{[\s\S]*?\}\)\);\s*kasseTabMerken\((data|d)\.reference\);/g)].length;
    ok('G13 jede neue Kasse (Weiterleitung, Widget, Apple Pay, Google Pay, Rückfall) merkt sich den Tab', merken === 5, merken);
  }

  /* ======================================================================
     I  Nachbesserung: Zustand an Vorgang und Warenkorb gebunden (I1),
        422 beim ersten Versuch (M1), storage (M2), Ablauf (M8), M9
     ====================================================================== */
  abschnitt('I  Nachbesserung: „Kam deine Bestellung an?“ an Vorgang und Warenkorb gebunden (I1, M1, M2, M8, M9)');
  const I_TEILE = ['var FRISTEN', 'var BAR_BESCHAEFTIGT_MS', 'var BAR_VORGANG_KEY', 'var BAR_VORGANG_MAX_MS', 'var BAR_OFFEN', 'var BAR_VORGANG_TAB',
    'bestaetigungInhalt', 'bestaetigungSenden', 'bestaetigungUebernehmen', 'barSenden', 'barAbschicken', 'barErgebnis',
    'barVorgangLesen', 'barVorgangAnlegen', 'barVorgangLoeschen', 'barAuftrag', 'barNochmalPruefen', 'barUnklarZeigen', 'barUnklarWeg',
    'wartezeitAus', 'istZeitlimit', 'wkGleich', 'zahlungKontaktHtml', 'checkoutSubmitBtn', 'showOrderError',
    // neu in der Nachbesserung
    'barKorb', 'barOffenGueltig', 'barVorigeKlaeren', 'barNeueReferenz', 'barOffenBeimLaden'];
  const KORB_I = { kubis: { menuId: 'kubis', qty: 2, double: false } };
  const KORB_I3 = { kubis: { menuId: 'kubis', qty: 3, double: false } };
  const NETZ = () => Promise.reject(new TypeError('Failed to fetch'));
  // Echte Bar-Funktionen in einer Sandbox mit kleinem DOM. Fehlende Bausteine
  // bleiben leer (I0 meldet sie), damit die Verhaltensfälle trotzdem laufen.
  function barWelt(antworten) {
    const { code, fehlt } = teile(HTML, I_TEILE);
    let uhr = 1765000000000;
    const log = [], aufrufe = [];
    const ls = speicher({});
    const dom = miniDom();
    const footer = dom.mit('cartFooter');
    dom.mit('coMinWarn', footer); dom.mit('summe', footer); dom.mit('coSubmit', footer);
    const ctx = {
      console: { error() {}, warn() {}, log() {} }, Date: { now: () => uhr }, JSON, Object, String, Number, Math,
      localStorage: ls, document: dom.document, window: {},
      cart: JSON.parse(JSON.stringify(KORB_I)), checkoutStep: 'details', lastCompletedOrder: null, firmaCheckout: null,
      checkoutBusy: false, checkoutHintT: 0, clearTimeout: () => {}, setCheckoutHint: () => {}, setTimeout: () => 0,
      t: (k) => '[' + k + ']', escG: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
      warteMs: (ms) => { uhr += ms; return Promise.resolve(); },
      fetchMitFrist: (url, opt, ms) => {
        aufrufe.push({ url, opt, ms }); uhr += 50;
        const a = antworten[Math.min(aufrufe.length - 1, antworten.length - 1)];
        return typeof a === 'function' ? a() : Promise.resolve(a);
      },
      releaseCheckout: () => { log.push(['frei']); ctx.checkoutBusy = false; },
      resetCheckoutSubmitLabel: () => { log.push(['reset']); ctx.checkoutBusy = false; },
      lockCheckoutForm: () => {}, gncBusy: () => {},
      commitOrderSuccess: (o, snap) => log.push(['erfolg', o, snap]),
      saveCart: () => { ls.setItem('gnc_cart_v1', JSON.stringify(ctx.cart)); },
      // wie der renderCart-Wrapper: der Zustand wird bei jedem Neuaufbau geprüft
      renderCart: () => { log.push(['render', ctx.checkoutStep]); ctx.barUnklarZeigen(false); },
      celebrateOrderSuccess: () => {},
      firmaAbgelehnt: (g, rest) => log.push(['firma', g, rest]),
      abholnrAngekommen: () => {},
      triggerCheckoutSubmit: () => log.push(['submit']),
    };
    vm.createContext(ctx);
    vm.runInContext(code + '\n;this.__offen = () => BAR_OFFEN; this.__setze = (x) => { BAR_OFFEN = x; };', ctx);
    const box = () => dom.document.getElementById('barUnklar');
    const vorgang = () => JSON.parse(ls.getItem('gnc_bar_vorgang_v1') || 'null');
    const anlegen = (ref) => ctx.barVorgangAnlegen('fp-alt', Object.assign(auftragBeispiel(), { reference: ref || 'GNC-1765000000001' }));
    return { ctx, log, aufrufe, ls, dom, fehlt, box, vorgang, anlegen, vor: (ms) => { uhr += ms; },
      hat: (n) => log.some((l) => l[0] === n), zahl: (n) => log.filter((l) => l[0] === n).length, eintrag: (n) => log.find((l) => l[0] === n) };
  }
  // Verhaltensfall: Fehler (z. B. fehlende Funktion) zählt als rot statt Abbruch
  async function fall(name, f) {
    try { await f(); } catch (e) { ok(name, false, 'Ausnahme: ' + (e && e.message)); }
  }
  {
    const w0 = barWelt([]);
    ok('I0 neue Bausteine vorhanden (barKorb, barOffenGueltig, barVorigeKlaeren, barNeueReferenz, barOffenBeimLaden, BAR_VORGANG_TAB)', !w0.fehlt.length, w0.fehlt);

    // I1 ein Tab: ungeklärt, dann Warenkorb geändert
    await fall('I1-I3 ein Tab', async () => {
      const w = barWelt([NETZ]);
      const v = w.anlegen();
      await w.ctx.barAbschicken(v);
      ok('I1 Ausgang: Netzfehler, „Kam deine Bestellung an?“ steht', !!w.box() && !!w.ctx.__offen());
      w.ctx.cart = JSON.parse(JSON.stringify(KORB_I3));
      w.ctx.renderCart();
      ok('I2 Warenkorb geändert, wieder an der Kasse: keine alte Box, Zustand verworfen', !w.box() && w.ctx.__offen() === null,
        { box: !!w.box(), offen: w.ctx.__offen() && w.ctx.__offen().vorgang.reference });
      const vorher = w.aufrufe.length;
      await w.ctx.barNochmalPruefen(null);
      ok('I3 „Nochmal prüfen“ danach: kein alter Körper, kein Erfolg, geänderter Korb bleibt',
        w.aufrufe.length === vorher && !w.hat('erfolg') && w.ctx.cart.kubis.qty === 3, { aufrufe: w.aufrufe.length - vorher, erfolg: w.zahl('erfolg') });
    });

    // I1 zwei Tabs: Tab B hat den Vorgang abgeschickt und gelöscht
    await fall('I4-I6 zwei Tabs', async () => {
      const w = barWelt([NETZ, antwort(200, { sent: 0, duplicate: true, abholnr: 9 })]);
      const v = w.anlegen();
      await w.ctx.barAbschicken(v);
      w.ls.removeItem('gnc_bar_vorgang_v1');         // Tab B: angekommen, Vorgang gelöscht
      w.ctx.checkoutStep = 'success'; w.ctx.renderCart();
      // Nächste Bestellung in Tab A, sogar mit demselben Warenkorb
      w.ctx.checkoutStep = 'details'; w.ctx.cart = JSON.parse(JSON.stringify(KORB_I)); w.ctx.renderCart();
      ok('I4 Vorgang im anderen Tab erledigt: bei der nächsten Bestellung keine Box', !w.box() && w.ctx.__offen() === null);
      const vorher = w.aufrufe.length;
      await w.ctx.barNochmalPruefen(null);
      ok('I5 kein zweites commitOrderSuccess, kein Aufruf mit dem alten Körper', w.zahl('erfolg') === 0 && w.aufrufe.length === vorher,
        { erfolg: w.zahl('erfolg'), aufrufe: w.aufrufe.length - vorher });
      // Anderer Tab hat inzwischen einen neuen Vorgang angelegt
      const w2 = barWelt([NETZ]);
      await w2.ctx.barAbschicken(w2.anlegen('GNC-1765000000002'));
      w2.anlegen('GNC-1765000000003');
      w2.ctx.renderCart();
      ok('I6 im Speicher steht ein anderer Vorgang: keine Box für den alten', !w2.box() && w2.ctx.__offen() === null);
    });

    // Geänderte Bestellung bei offenem Vorgang: erst die vorige klären
    await fall('I7 vorige kam an', async () => {
      const w = barWelt([NETZ, antwort(200, { sent: 0, duplicate: true, abholnr: 21 })]);
      const v = w.anlegen();
      await w.ctx.barAbschicken(v);
      w.ctx.cart = JSON.parse(JSON.stringify(KORB_I3)); w.ctx.renderCart();
      w.ctx.checkoutBusy = true;   // wie in submitOrder
      const weiter = await w.ctx.barVorigeKlaeren(v);
      const e = w.eintrag('erfolg');
      ok('I7 vorige kam an: nichts Neues senden, Erfolgsseite der vorigen (gleicher Schlüssel, gleicher Körper) mit Hinweis',
        weiter === false && w.aufrufe.length === 2 && w.aufrufe[1].opt.headers['Idempotency-Key'] === 'bestaetigung-' + v.reference
        && w.aufrufe[1].opt.body === v.body && !!e && e[1].reference === v.reference && e[1].abholnr === 21
        && w.ctx.lastCompletedOrder && w.ctx.lastCompletedOrder.voriger === true && w.ctx.checkoutStep === 'success'
        && !w.vorgang() && w.ctx.checkoutBusy === false,
        { weiter, n: w.aufrufe.length, schritt: w.ctx.checkoutStep, voriger: w.ctx.lastCompletedOrder && w.ctx.lastCompletedOrder.voriger });
    });
    await fall('I8 vorige abgelehnt', async () => {
      for (const [name, a] of [['400', antwort(400, { error: 'reference' })], ['403 firma', antwort(403, { error: 'firma', grund: 'limit', rest: 3 })]]) {
        const w = barWelt([NETZ, a]);
        const v = w.anlegen();
        await w.ctx.barAbschicken(v);
        w.ctx.cart = JSON.parse(JSON.stringify(KORB_I3)); w.ctx.renderCart();
        w.ctx.checkoutBusy = true;
        const weiter = await w.ctx.barVorigeKlaeren(v);
        ok('I8 vorige sicher nicht angekommen (' + name + '): Vorgang gelöscht, weiter mit der neuen Bestellung, keine Meldung zur vorigen',
          weiter === true && !w.vorgang() && !w.hat('erfolg') && !w.hat('firma') && !w.dom.document.querySelectorAll('.order-error-box').length
          && w.ctx.checkoutBusy === true && w.ctx.__offen() === null && !w.box(),
          { weiter, vorgang: !!w.vorgang(), busy: w.ctx.checkoutBusy });
      }
    });
    await fall('I9-I11 vorige weiter ungeklärt', async () => {
      const w = barWelt([NETZ]);
      const v = w.anlegen();
      await w.ctx.barAbschicken(v);
      w.ctx.cart = JSON.parse(JSON.stringify(KORB_I3)); w.ctx.renderCart();
      w.ctx.checkoutBusy = true;
      const weiter = await w.ctx.barVorigeKlaeren(v);
      const h = w.box() ? w.box().innerHTML : '';
      ok('I9 vorige weiter ungeklärt: nichts Neues senden, Box mit Hinweis auf die vorige Bestellung, Vorgang bleibt',
        weiter === false && w.aufrufe.length === 2 && /\[co\.order_unsure_changed\]/.test(h) && /\[co\.order_unsure_title\]/.test(h)
        && !!w.vorgang() && w.vorgang().reference === v.reference && w.ctx.checkoutBusy === false && !w.hat('erfolg'), { weiter, h });
      w.ctx.renderCart();
      ok('I10 Box übersteht den Neuaufbau (gleicher geänderter Warenkorb)', !!w.box());
      const vorher = w.aufrufe.length;
      await w.ctx.barNochmalPruefen(null);
      ok('I11 „Nochmal prüfen“ dort läuft über „Bestellen“ (erst die vorige klären), kein direkter alter Körper',
        w.hat('submit') && w.aufrufe.length === vorher && !w.hat('erfolg'));
      w.ctx.cart = JSON.parse(JSON.stringify(KORB_I)); w.ctx.renderCart();
      ok('I12 Warenkorb noch einmal geändert: Box weg', !w.box() && w.ctx.__offen() === null);
    });
    {
      const so = funktion(HTML, 'submitOrder') || '';
      const klaeren = so.indexOf('barVorigeKlaeren(offenBar)');
      ok('I13 submitOrder: andere Bestellung bei offenem Vorgang klärt erst die vorige, vor Pause, Bestand und Gutschein; danach verfällt ein Wallet-Wunsch',
        /if \(barFp && offenBar\.fp === barFp\) return barAbschicken\(offenBar\);[\s\S]{0,700}if \(!\(await barVorigeKlaeren\(offenBar\)\)\) \{ GP\.token = null; return; \}/.test(so)
        && klaeren > 0 && klaeren < so.indexOf('SHOP_STATUS.paused'), klaeren);
      const rc = funktion(HTML, 'renderCart') || '';
      ok('I14 Erfolgsseite nennt, dass die vorige Bestellung angekommen ist und die Änderung nicht rausging',
        /o\.voriger \?[\s\S]{0,240}t\('co\.order_earlier_arrived'\)/.test(rc));
    }

    // Laden der Seite mit offenem Vorgang (Prüfer-Minor 3)
    await fall('I15-I16 Laden', async () => {
      const w = barWelt([]);
      w.anlegen();
      w.ctx.barOffenBeimLaden();
      w.ctx.renderCart();
      ok('I15 Laden mit offenem Vorgang und passendem Korb: Box in Schritt 3, nichts gesendet', !!w.box() && w.aufrufe.length === 0
        && w.ctx.__offen() && w.ctx.__offen().unklar === true);
      const w2 = barWelt([]);
      w2.anlegen();
      w2.ctx.cart = JSON.parse(JSON.stringify(KORB_I3));
      w2.ctx.barOffenBeimLaden();
      w2.ctx.renderCart();
      ok('I16 Laden mit offenem Vorgang, anderer Korb: keine Box', !w2.box() && !w2.ctx.__offen());
      const init = HTML.slice(HTML.indexOf('   INIT\n'));
      ok('I17 beim Start nach loadCart() und vor dem ersten renderCart()', /\nloadCart\(\);\n(?:[^\n]*\n){0,6}barOffenBeimLaden\(\);/.test(init)
        && init.indexOf('\nbarOffenBeimLaden();') < init.indexOf('\nrenderCart();'));
    });

    // M1: 422 beim allerersten Versuch eines frischen Vorgangs
    await fall('M1', async () => {
      const w = barWelt([antwort(422, { error: 'Idempotency-Key wurde schon für eine andere Anfrage benutzt' }),
        antwort(200, { sent: 2, abholnr: 8, statusUrl: 'https://example.test/s/x?k=1' })]);
      const v = w.anlegen('GNC-1765000000005');
      await w.ctx.barAbschicken(v, true);
      const b2 = w.aufrufe[1] && JSON.parse(w.aufrufe[1].opt.body);
      const ref2 = b2 && b2.order.reference;
      ok('M1a erster Versuch 422: einmal mit neuer Referenz GNC-<ms> und neuem Schlüssel, Körper sonst gleich',
        w.aufrufe.length === 2 && /^GNC-\d{12,14}$/.test(ref2 || '') && ref2 !== v.reference
        && w.aufrufe[1].opt.headers['Idempotency-Key'] === 'bestaetigung-' + ref2
        && w.aufrufe[1].opt.body === v.body.replace(v.reference, ref2), { n: w.aufrufe.length, ref2 });
      ok('M1b danach Erfolgsseite der neuen Referenz, Vorgang gelöscht', w.hat('erfolg') && w.eintrag('erfolg')[1].reference === ref2 && !w.vorgang());
      const w2 = barWelt([antwort(422, { error: 'x' })]);
      const v2 = w2.anlegen('GNC-1765000000006');
      await w2.ctx.barAbschicken(v2);
      ok('M1c 422 bei einer Wiederholung (nicht erster Versuch): keine neue Referenz, ungeklärt', w2.aufrufe.length === 1 && !!w2.box()
        && w2.vorgang().reference === 'GNC-1765000000006');
      const w3 = barWelt([antwort(422, { error: 'x' })]);
      const v3 = w3.anlegen('GNC-1765000000007');
      await w3.ctx.barAbschicken(v3, true);
      const ref3 = w3.aufrufe[1] && JSON.parse(w3.aufrufe[1].opt.body).order.reference;
      ok('M1d nur einmal: zweites 422 ungeklärt, gespeichert ist der Vorgang mit der neuen Referenz (byte-gleich wie gesendet)',
        w3.aufrufe.length === 2 && !!w3.box() && !!w3.vorgang() && w3.vorgang().reference === ref3 && w3.vorgang().body === w3.aufrufe[1].opt.body,
        { n: w3.aufrufe.length });
      const so = funktion(HTML, 'submitOrder') || '';
      ok('M1e submitOrder schickt den frischen Vorgang als ersten Versuch (barAbschicken(vorgang, true))', /return barAbschicken\(vorgang, true\);/.test(so));
    });

    // M8: abgelaufener Vorgang verschwindet aus dem Speicher
    await fall('M8', async () => {
      const w = vorgangWelt();
      w.ctx.barVorgangAnlegen('fp-x', Object.assign(auftragBeispiel(), { reference: 'GNC-1765000000008' }));
      w.vor(29 * 60 * 1000);
      ok('M8a nach 29 Minuten bleibt er', !!w.ctx.barVorgangLesen() && !!w.ls.getItem('gnc_bar_vorgang_v1'));
      w.vor(2 * 60 * 1000);
      ok('M8b nach 31 Minuten: nicht mehr offen und aus dem Speicher entfernt (Name, Telefon, Adresse)',
        w.ctx.barVorgangLesen() === null && w.ls.getItem('gnc_bar_vorgang_v1') === null);
    });

    // M2: storage-Ereignis, Zweig „bestellt“ an den verschwundenen Vorgang gebunden
    await fall('M2', async () => {
      const ab = HTML.indexOf("window.addEventListener('storage', ");
      let quelle = '';
      if (ab >= 0) {
        const rest = HTML.slice(ab + "window.addEventListener('storage', ".length);
        if (/^function\s*\(/.test(rest)) {
          const start = ab + "window.addEventListener('storage', ".length;
          const auf = HTML.indexOf('{', start);
          quelle = 'var __h = ' + HTML.slice(start, klammerEnde(HTML, auf) + 1) + ';';
        } else {
          const name = (/^([A-Za-z_$][\w$]*)\)/.exec(rest) || [])[1];
          quelle = (name && funktion(HTML, name)) ? funktion(HTML, name) + '\nvar __h = ' + name + ';' : '';
        }
      }
      ok('M2 storage-Listener gefunden', !!quelle);
      const log = [];
      const ls = speicher({});
      const ctx = {
        console: { error: (...a) => log.push(['fehler', a.join(' ')]) }, JSON, localStorage: ls,
        CART_STORE_KEY: 'gnc_cart_v1', PENDING_STORE_KEY: 'gnc_pending_v1', BAR_VORGANG_KEY: 'gnc_bar_vorgang_v1',
        warenkorbAbgleichen: (o) => log.push(['abgleich', o || null]),
        zahlungPruefungAnstossen: () => log.push(['anstoss']), zahlungPruefBoxSync: () => log.push(['box']),
        wkNeuereBestellung: () => ({ ref: 'GNC-NEU', k: 'abc', at: 2 }),
        barUnklarZeigen: (f) => log.push(['barSync', f]),
      };
      vm.createContext(ctx);
      vm.runInContext(quelle, ctx);
      const bestellt = () => log.some((l) => l[0] === 'abgleich' && l[1] && l[1].bestellt === true);
      ctx.__h({ key: 'gnc_pending_v1', oldValue: JSON.stringify({ reference: 'GNC-FREMD' }), newValue: null, storageArea: ls });
      ok('M2a Vorgang weg, die jüngere Bestellung ist eine andere: keine Erfolgsseite', !bestellt() && log.some((l) => l[0] === 'anstoss'), log);
      log.length = 0;
      ctx.__h({ key: 'gnc_pending_v1', oldValue: JSON.stringify({ reference: 'GNC-NEU' }), newValue: null, storageArea: ls });
      ok('M2b verschwundener Vorgang ist die jüngere Bestellung: Erfolgsseite', bestellt(), log);
      log.length = 0;
      ctx.__h({ key: 'gnc_pending_v1', oldValue: '{kaputt', newValue: null, storageArea: ls });
      ctx.__h({ key: 'gnc_pending_v1', oldValue: null, newValue: null, storageArea: ls });
      ok('M2c alter Wert kaputt oder leer: keine Erfolgsseite, kein Fehler', !bestellt() && !log.some((l) => l[0] === 'fehler'), log);
      log.length = 0;
      ctx.__h({ key: 'gnc_bar_vorgang_v1', oldValue: '{"reference":"GNC-1"}', newValue: null, storageArea: ls });
      ok('M2d Barvorgang im anderen Tab geändert: „Kam deine Bestellung an?“ wird neu geprüft', log.some((l) => l[0] === 'barSync'), log);
    });

    // I1 zwei Tabs: Erfolgszweig des Abgleichs verwirft BAR_OFFEN
    await fall('I18', async () => {
      const { code, fehlt } = teile(HTML, ['var WK_STAND', 'var WK_MAX_MENGE', 'var BAR_OFFEN', 'wkEintragOk', 'korbAusSpeicher', 'wkStandMerken',
        'wkNeuereBestellung', 'wkBestellungAus', 'wkGleich', 'warenkorbAbgleichen', 'wkNeuZeichnen']);
      let uhr = 1765000000000;
      const ls = speicher({ gnc_cart_v1: JSON.stringify(KORB_I) });
      const ctx = {
        Date: { now: () => uhr }, JSON, Object, String, Number, Array, Math, localStorage: ls,
        CART_STORE_KEY: 'gnc_cart_v1', MENU: [{ id: 'kubis' }], cart: JSON.parse(JSON.stringify(KORB_I)),
        checkoutStep: 'details', checkoutBusy: false, lastCompletedOrder: null, KASSE_W: null, zahlungLaeuftJetzt: () => false,
        getActiveOrder: () => { try { const a = JSON.parse(ls.getItem('gnc_active_order_v1') || 'null'); return a && a.ref && a.k ? a : null; } catch (e) { return null; } },
        renderMenu: () => {}, renderCart: () => {}, updateCartUI: () => {},
      };
      vm.createContext(ctx);
      vm.runInContext(code + '\n;wkStandMerken(); this.__offen = () => BAR_OFFEN; this.__setze = (x) => { BAR_OFFEN = x; };', ctx);
      ctx.__setze({ vorgang: { reference: 'GNC-ALT' }, auftrag: {}, unklar: true });
      uhr += 5000;
      ls.setItem('gnc_active_order_v1', JSON.stringify({ ref: 'GNC-ALT', k: 'abc', mode: 'pickup', at: uhr, nr: 4 }));
      ls.setItem('gnc_cart_v1', '{}');
      uhr += 1000;
      ctx.warenkorbAbgleichen();
      ok('I18 Erfolgsseite aus dem anderen Tab: BAR_OFFEN verworfen', !fehlt.length && ctx.checkoutStep === 'success' && ctx.__offen() === null,
        { fehlt, schritt: ctx.checkoutStep, offen: !!ctx.__offen() });
    });

    // M9: toter Parameter in showOrderError
    ok('M9 showOrderError(orderData) ohne toten Parameter, Aufruf angepasst', /\nfunction showOrderError\(orderData\) \{/.test(HTML)
      && /showOrderError\(auftrag\)/.test(funktion(HTML, 'barErgebnis') || '') && !/showOrderError\(null/.test(HTML));
  }

  /* ======================================================================
     K  Gesamtprüfung: offener Barvorgang vor einer Online-Zahlung (C1),
        Termin im Fingerabdruck (Minor 4), ohne nutzbaren Speicher (Minor 5)
        Das ECHTE submitOrder läuft in der Sandbox; Netz, Kasse und
        Oberfläche sind Attrappen. send-email und sumup-checkout landen in
        einer gemeinsamen Liste, damit die Reihenfolge prüfbar ist.
     ====================================================================== */
  abschnitt('K  Gesamtprüfung: Barvorgang vor Online-Zahlung klären (C1), Termin im Abdruck (Minor 4), ohne Speicher (Minor 5); zweite Nachbesserung: Tab-Kopie, Wallet nach der Klärung, Termin ohne Sprache');
  const K_TEILE = I_TEILE.concat(['submitOrder', 'triggerCheckoutSubmit', 'barFingerabdruck', 'bestellTermin', 'barOhneSpeicherZeigen',
    'bestellTerminWert', 'googlePayKaufen', 'applePayKaufen']);
  function kasseWelt(o) {
    o = o || {};
    const { code, fehlt } = teile(HTML, K_TEILE);
    let uhr = 1765000000000;
    const log = [], aufrufe = [];
    const mailAntworten = o.mail || [];
    let ls = speicher({});
    const dom = miniDom();
    const footer = dom.mit('cartFooter');
    dom.mit('coMinWarn', footer); dom.mit('summe', footer); dom.mit('coSubmit', footer);
    const feld = (v) => ({ value: v });
    const form = {
      'co-first': feld('Erika'), 'co-last': feld('Probe'), 'co-phone': feld('+49 151 00000000'), 'co-email': feld('erika.probe@example.test'),
      'co-note': feld(''), 'co-street': feld(''), 'co-zip': feld(''), 'co-city': feld(''), 'co-company': feld(''),
      'co-inv-street': feld(''), 'co-inv-zip': feld(''), 'co-inv-city': feld(''),
      'co-pickup-time': { value: 'asap', selectedIndex: 0, options: [{ text: 'So schnell wie möglich' }] },
      zahlart: o.pay || 'cash',
      querySelector(sel) { return /name="pay"/.test(sel) ? { value: form.zahlart } : null; },
    };
    const holeId = dom.document.getElementById;
    dom.document.getElementById = (id) => (id === 'checkoutForm' ? form : holeId(id));
    dom.document.querySelector = (sel) => (/name="pay"/.test(sel) ? { value: form.zahlart } : null);
    let os = { mode: 'open', pickup: true, delivery: true };
    const ctx = {
      console: { error() {}, warn() {}, log() {} }, Date: { now: () => uhr }, JSON, Object, String, Number, Math, Array, Promise,
      document: dom.document, navigator: { onLine: true }, window: { location: { href: '/', pathname: '/' } },
      cart: JSON.parse(JSON.stringify(KORB_I)), checkoutStep: 'details', checkoutMode: 'pickup', lastCompletedOrder: null,
      checkoutBusy: false, checkoutHintT: 0, groupOrderNote: '', firmaCheckout: null, testPromoApplied: false, testOrderCode: '',
      APPLEPAY_WUNSCH: false, GOOGLEPAY_WUNSCH: false, AP_LAUF: null,
      GP: { token: null, laeuft: false, betrag: 0, client: { loadPaymentData: () => { log.push(['gpFenster']); return Promise.resolve({ probe: 'gp-token-erfunden' }); } } },
      gpKonfig: () => ({ modus: 'an', merchantId: 'm-test', gatewayMerchantId: 'g-test' }), gpKarte: () => ({ type: 'CARD', parameters: {} }), cartGrandTotal: () => 19,
      SHOP_STATUS: { paused: false }, voucherApplied: null, promoApplied: false, ACCOUNT: { email: '' }, loyaltyKind: null,
      deliveryZone: null, deliveryDistance: null, tipPercent: 0, TEST_TOTAL: 1, PROMO_MIN_ORDER: 0, PROMO_CODE: 'X', LOYALTY_GOAL_EUR: 100,
      TEST_MODE_NO_BACKEND: false, APP_FORCED: false, PENDING_STORE_KEY: 'gnc_pending_v1', MENU: [{ id: 'kubis', name: 'Kubis' }],
      SK: { trinkgeldBetrag: () => 0, gesamtbetrag: (x) => x.warenwert + x.liefergebuehr + x.trinkgeld },
      clearTimeout: () => {}, setTimeout: () => 0,
      t: (k) => '[' + k + ']', escG: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
      warteMs: (ms) => { uhr += ms; return Promise.resolve(); },
      fetchMitFrist: (url, opt, ms) => {
        aufrufe.push({ art: 'mail', url, opt, ms }); uhr += 50;
        const a = mailAntworten.length ? mailAntworten.shift() : antwort(200, { sent: 2, abholnr: 5 });
        return typeof a === 'function' ? a() : Promise.resolve(a);
      },
      kasseAnfragen: (schluessel, inhalt) => {
        const anfrage = JSON.parse(inhalt);
        aufrufe.push({ art: 'kasse', anfrage });
        return Promise.resolve({ art: 'ok', daten: { reference: anfrage.reference, id: 'ck-k', zahlweg: anfrage.zahlweg, hosted_checkout_url: 'https://checkout.example/ck-k' } });
      },
      zahlungGesperrt: () => false, zahlungPruefungZeigen: () => log.push(['pruefZeigen']), validateCheckoutForm: () => true,
      gncBusy: () => {}, lockCheckoutForm: () => {}, setCheckoutHint: () => {}, flashCartNotice: (x) => log.push(['hinweis', x]),
      releaseCheckout: () => { ctx.checkoutBusy = false; log.push(['frei']); },
      resetCheckoutSubmitLabel: () => { ctx.checkoutBusy = false; log.push(['reset']); },
      isSoldOut: () => false, coVollerName: (a, b) => [a, b].map((s) => String(s || '').trim()).filter(Boolean).join(' '),
      firmaGewaehlt: () => true, getOrderingState: () => os,
      formatPreorderWhen: (next) => (next ? 'Morgen ab 11:15' : ''), firmaTerminText: () => null,
      // Uhrzeit wie vorbestellZeit: Öffnung plus 15 bzw. 45 Minuten (das Original prüft B25)
      vorbestellZeit: (next, mode) => {
        const [h, m] = String(next.open || '11:00').split(':').map(Number);
        const z = h * 60 + m + (mode === 'delivery' ? 45 : 15);
        return String(Math.floor(z / 60)).padStart(2, '0') + ':' + String(z % 60).padStart(2, '0');
      },
      accountLoggedIn: () => false, renderCart: () => { log.push(['render', ctx.checkoutStep]); ctx.barUnklarZeigen(false); },
      promoActive: () => false, cartSubtotal: () => 19, dealDiscount: () => 0, promoDiscountFor: () => 0, voucherDiscount: () => 0, loyaltyDiscount: () => 0,
      entryUnitPrice: () => 9.5, sideOption: () => ({ label: '' }), drinkName: () => '', dipShortName: () => '', splitVat: () => null,
      promoTierPercent: () => 0, istInApp: () => false, buildVatSummary: () => null, getCustomerOrderCount: () => 0,
      getLoyalty: () => ({ spent: 0 }), stempelFaktorJetzt: () => 1,
      googlePayBereit: () => true, applePayBereit: () => false, direktZahlungAktiv: () => false, kasseSdkLaden: () => Promise.resolve(false),
      idemSchluessel: (p) => p + '-test-schluessel-0001', buildOrderDescription: () => 'Bestellung',
      handlePaymentReturn: () => log.push(['rueckkehr']), zahlungUnklarZeigen: () => log.push(['zahlUnklar']), kasseTabMerken: () => {},
      applePayZahlen: () => log.push(['applepay']), googlePayZahlen: (d) => { log.push(['googlepay', d && d.zahlweg]); ctx.GP.token = null; },
      kasseWidgetZeigen: () => log.push(['widget']), zahlungFehlerBox: () => log.push(['zahlFehlerBox']),
      commitOrderSuccess: (x, snap) => log.push(['erfolg', x, snap]), saveCart: () => { try { ctx.localStorage.setItem('gnc_cart_v1', JSON.stringify(ctx.cart)); } catch (e) {} },
      celebrateOrderSuccess: () => {}, firmaAbgelehnt: (g) => log.push(['firma', g]), abholnrAngekommen: () => {},
    };
    Object.defineProperty(ctx, 'localStorage', { get: () => { if (!ls) throw new Error('SecurityError'); return ls; }, configurable: true });
    vm.createContext(ctx);
    vm.runInContext(code + '\n;this.__offen = () => BAR_OFFEN; this.__tabWeg = () => { BAR_VORGANG_TAB = null; };', ctx);
    const bestellen = () => ctx.submitOrder({ preventDefault() {}, target: form });
    const box = () => dom.document.getElementById('barUnklar');
    const vorgang = () => { try { return JSON.parse(ls.getItem('gnc_bar_vorgang_v1') || 'null'); } catch (e) { return null; } };
    return { ctx, log, aufrufe, form, dom, fehlt, box, vorgang, bestellen,
      ohneSpeicher: (art) => { if (art === 'weg') ls = null; else ls.setItem = () => { throw new Error('QuotaExceededError'); }; },
      setzeOs: (x) => { os = x; }, os: () => os, vor: (ms) => { uhr += ms; },
      mails: () => aufrufe.filter((a) => a.art === 'mail'), kassen: () => aufrufe.filter((a) => a.art === 'kasse'),
      hat: (n) => log.some((l) => l[0] === n), eintrag: (n) => log.find((l) => l[0] === n) };
  }
  // Ausgang für C1: Barbestellung, Antwort verloren (Netzfehler), „Kam deine Bestellung an?“
  async function barUngeklaert(w) {
    await w.bestellen();
    const v = w.vorgang();
    return { ref: v && v.reference, body: v && v.body };
  }
  {
    const w0 = kasseWelt();
    ok('K0 Bausteine gefunden (submitOrder, triggerCheckoutSubmit, barFingerabdruck, bestellTermin, barOhneSpeicherZeigen, bestellTerminWert, googlePayKaufen, applePayKaufen)', !w0.fehlt.length, w0.fehlt);

    // C1 Weg 1: Barbestellung ungeklärt, Kunde wechselt auf Online und tippt „Bestellen“
    await fall('K1', async () => {
      const w = kasseWelt({ mail: [NETZ, NETZ] });
      const alt = await barUngeklaert(w);
      ok('K1a Ausgang: Barvorgang gespeichert, „Kam deine Bestellung an?“ steht', !!alt.ref && !!w.box(), alt);
      w.form.zahlart = 'sumup';
      await w.bestellen();
      const m = w.mails();
      ok('K1 Online-Zahlung bei ungeklärter Barbestellung: zuerst send-email mit dem gespeicherten Körper und Schlüssel, keine Kasse',
        m.length === 2 && m[1].opt.headers['Idempotency-Key'] === 'bestaetigung-' + alt.ref && m[1].opt.body === alt.body
        && w.kassen().length === 0 && w.aufrufe[w.aufrufe.length - 1].art === 'mail',
        { arten: w.aufrufe.map((a) => a.art), schluessel: m[1] && m[1].opt.headers['Idempotency-Key'] });
      ok('K1b weiter ungeklärt: Box mit Hinweis auf die vorige Bestellung, Vorgang bleibt, Knopf frei, keine Weiterleitung',
        !!w.box() && w.box().getAttribute('data-art') === 'neu' && !!w.vorgang() && w.vorgang().reference === alt.ref
        && w.ctx.checkoutBusy === false && w.ctx.window.location.href === '/', { box: !!w.box(), href: w.ctx.window.location.href });
    });
    await fall('K2', async () => {
      const w = kasseWelt({ mail: [NETZ, antwort(200, { sent: 0, duplicate: true, abholnr: 21 })] });
      const alt = await barUngeklaert(w);
      w.form.zahlart = 'sumup';
      await w.bestellen();
      ok('K2 vorige Barbestellung kam an: deren Erfolgsseite mit Hinweis, keine Online-Kasse, Vorgang gelöscht',
        w.kassen().length === 0 && w.ctx.checkoutStep === 'success' && !!w.ctx.lastCompletedOrder && w.ctx.lastCompletedOrder.reference === alt.ref
        && w.ctx.lastCompletedOrder.voriger === true && w.ctx.lastCompletedOrder.abholnr === 21 && !w.vorgang() && w.ctx.window.location.href === '/',
        { kassen: w.kassen().length, schritt: w.ctx.checkoutStep });
    });
    await fall('K3', async () => {
      for (const [name, a] of [['400', antwort(400, { error: 'reference' })], ['403 firma', antwort(403, { error: 'firma', grund: 'limit', rest: 2 })]]) {
        const w = kasseWelt({ mail: [NETZ, a] });
        const alt = await barUngeklaert(w);
        w.form.zahlart = 'sumup';
        await w.bestellen();
        const arten = w.aufrufe.map((x) => x.art);
        ok('K3 vorige sicher nicht angekommen (' + name + '): erst send-email, dann genau eine Online-Kasse und Weiterleitung, Vorgang gelöscht',
          JSON.stringify(arten) === JSON.stringify(['mail', 'mail', 'kasse']) && w.mails()[1].opt.body === alt.body
          && w.kassen()[0].anfrage.order.payment === 'sumup' && w.ctx.window.location.href === 'https://checkout.example/ck-k'
          && !w.vorgang() && !w.hat('erfolg') && !w.hat('firma'), { arten, href: w.ctx.window.location.href });
      }
    });
    // Google Pay: Der Wunsch (Token) verfällt, wenn nicht bezahlt wird
    await fall('K4', async () => {
      const w = kasseWelt({ mail: [NETZ, NETZ] });
      await barUngeklaert(w);
      w.form.zahlart = 'sumup';
      w.ctx.GOOGLEPAY_WUNSCH = true; w.ctx.GP.token = { probe: 'gp-token-erfunden' };
      await w.bestellen();
      ok('K4 Google Pay bei ungeklärter Barbestellung: keine Kasse, Token verworfen, kein Google-Pay-Abschluss',
        w.kassen().length === 0 && w.ctx.GP.token === null && !w.hat('googlepay') && !!w.box(), { kassen: w.kassen().length, token: w.ctx.GP.token });
      const w2 = kasseWelt({ mail: [NETZ, antwort(400, { error: 'reference' })] });
      await barUngeklaert(w2);
      w2.form.zahlart = 'sumup';
      w2.ctx.GOOGLEPAY_WUNSCH = true; w2.ctx.GP.token = { probe: 'gp-token-erfunden' };
      await w2.bestellen();
      ok('K4b Google Pay, vorige abgelehnt: danach Kasse für Google Pay mit dem Token des Kunden',
        w2.kassen().length === 1 && w2.kassen()[0].anfrage.zahlweg === 'googlepay' && w2.hat('googlepay'),
        { arten: w2.aufrufe.map((a) => a.art), zahlweg: w2.kassen()[0] && w2.kassen()[0].anfrage.zahlweg });
    });
    // C1 Weg 2: Zustand „neu“ (geänderte Bestellung), dann Online gewählt und „Nochmal prüfen“
    async function weg2(antwortDanach) {
      const w = kasseWelt({ mail: [NETZ, NETZ, antwortDanach] });
      const alt = await barUngeklaert(w);
      w.ctx.cart = JSON.parse(JSON.stringify(KORB_I3));
      w.ctx.renderCart();
      await w.bestellen();                       // bar, geänderter Korb: vorige bleibt ungeklärt
      const neuBox = !!w.box() && w.box().getAttribute('data-art') === 'neu';
      w.form.zahlart = 'sumup';
      await w.ctx.barNochmalPruefen(null);
      await ruhe(20);
      return { w, alt, neuBox };
    }
    await fall('K5', async () => {
      let { w, alt, neuBox } = await weg2(NETZ);
      ok('K5a Ausgang Weg 2: Box „Das betrifft deine vorige Bestellung“ (neu)', neuBox);
      ok('K5 Weg 2, weiter ungeklärt: „Nochmal prüfen“ mit Online gewählt schickt nur die vorige (gleicher Körper), keine Kasse',
        w.mails().length === 3 && w.mails()[2].opt.body === alt.body && w.kassen().length === 0 && !!w.box() && !!w.vorgang(),
        { arten: w.aufrufe.map((a) => a.art) });
      ({ w, alt } = await weg2(antwort(200, { sent: 0, duplicate: true, abholnr: 22 })));
      ok('K5b Weg 2, vorige kam an: Erfolgsseite der vorigen, keine Kasse',
        w.kassen().length === 0 && w.ctx.checkoutStep === 'success' && w.ctx.lastCompletedOrder && w.ctx.lastCompletedOrder.reference === alt.ref,
        { arten: w.aufrufe.map((a) => a.art), schritt: w.ctx.checkoutStep });
      ({ w, alt } = await weg2(antwort(400, { error: 'reference' })));
      const arten = w.aufrufe.map((a) => a.art);
      ok('K5c Weg 2, vorige abgelehnt: erst send-email, dann die Online-Kasse für den geänderten Korb',
        JSON.stringify(arten) === JSON.stringify(['mail', 'mail', 'mail', 'kasse']) && w.kassen()[0].anfrage.order.cartSnapshot.kubis.qty === 3,
        { arten });
    });

    // Minor 4: nur der Vorbestell-Termin ist anders
    await fall('K6', async () => {
      const w = kasseWelt({ mail: [NETZ, NETZ] });
      const alt = await barUngeklaert(w);
      await w.bestellen();
      ok('K6a gleicher Termin: gleicher Vorgang (Box „gleich“)', w.mails().length === 2 && w.mails()[1].opt.body === alt.body
        && !!w.box() && w.box().getAttribute('data-art') === 'gleich');
      const w2 = kasseWelt({ mail: [NETZ, NETZ] });
      const alt2 = await barUngeklaert(w2);
      w2.setzeOs({ mode: 'preorder', pickup: true, delivery: true, next: { offset: 1, dayIdx: 5, open: '11:00' } });
      await w2.bestellen();
      ok('K6 nur der Termin geändert: erst die vorige klären (gleicher Körper), nicht still den alten Körper als diese Bestellung',
        w2.mails().length === 2 && w2.mails()[1].opt.body === alt2.body && !!w2.box() && w2.box().getAttribute('data-art') === 'neu',
        { art: w2.box() && w2.box().getAttribute('data-art') });
      const w3 = kasseWelt({ mail: [NETZ] });
      w3.setzeOs({ mode: 'preorder', pickup: true, delivery: true, next: { offset: 1, dayIdx: 5, open: '11:00' } });
      await w3.bestellen();
      const v3 = w3.vorgang();
      // Zweite Nachbesserung, Punkt 4: Abdruck mit dem Termin ohne Sprache (bestellTerminWert), Körper mit dem Text
      const wert3 = w3.ctx.bestellTerminWert ? w3.ctx.bestellTerminWert(w3.os(), 'cash') : null;
      ok('K6b gespeicherter Abdruck passt zum Termin im Körper (Wert ohne Sprache)', !!v3 && JSON.parse(v3.body).order.scheduledFor === 'Morgen ab 11:15'
        && !!wert3 && v3.fp === w3.ctx.barFingerabdruck(w3.form, 'cash', wert3) && v3.fp !== w3.ctx.barFingerabdruck(w3.form, 'cash', ''), { wert3 });
    });

    // Minor 5, seit der zweiten Nachbesserung (Punkt 2) mit Tab-Kopie: Scheitert
    // das Speichern, hält dieser Tab den Vorgang. „Nochmal prüfen“ und ein
    // zweiter Tipp auf „Bestellen“ nutzen ihn, es gibt keine neue Referenz.
    await fall('K7', async () => {
      for (const art of ['voll', 'weg']) {
        const w = kasseWelt({ mail: [NETZ, NETZ, antwort(200, { sent: 0, duplicate: true, abholnr: 23 })] });
        w.ohneSpeicher(art);
        await w.bestellen();
        const m1 = w.mails();
        const ref1 = m1[0] ? JSON.parse(m1[0].opt.body).order.reference : null;
        const h = w.box() ? w.box().innerHTML : '';
        ok('K7 ohne nutzbaren Speicher (' + art + '), ungeklärt: „Kam deine Bestellung an?“ mit „Nochmal prüfen“ und Hinweis, die Seite offen zu lassen; keine Fehlerbox',
          !!w.box() && /\[co\.order_unsure_title\]/.test(h) && /barNochmalPruefen/.test(h) && /\[co\.order_unsure_tab\]/.test(h)
          && /href="tel:\+4915118540604"/.test(h) && !w.dom.document.querySelectorAll('.order-error-box').length && w.ctx.checkoutBusy === false, h);
        await w.bestellen();   // zweiter Tipp auf „Bestellen“, dieselbe Bestellung
        const m2 = w.mails();
        ok('K7a … zweiter Tipp auf „Bestellen“ (' + art + '): gleiche Referenz, gleicher Schlüssel, byte-gleicher Körper',
          m2.length === 2 && !!ref1 && m2[1].opt.body === m2[0].opt.body && m2[1].opt.headers['Idempotency-Key'] === 'bestaetigung-' + ref1 && !!w.box(),
          { n: m2.length, schluessel: m2.map((x) => x.opt.headers['Idempotency-Key']) });
        await w.ctx.barNochmalPruefen(null);
        await ruhe(20);
        const m3 = w.mails();
        ok('K7b … „Nochmal prüfen“ (' + art + '): derselbe Körper, angekommen → Erfolgsseite mit Abholnummer, Tab-Kopie gelöscht',
          m3.length === 3 && m3[2].opt.body === m3[0].opt.body && w.ctx.checkoutStep === 'success' && !!w.ctx.lastCompletedOrder
          && w.ctx.lastCompletedOrder.reference === ref1 && w.ctx.lastCompletedOrder.abholnr === 23 && w.ctx.barVorgangLesen() === null,
          { n: m3.length, schritt: w.ctx.checkoutStep });
      }
      const w = kasseWelt({ mail: [antwort(200, { sent: 2, abholnr: 6 })] });
      w.ohneSpeicher('voll');
      await w.bestellen();
      ok('K7c ohne Speicher, aber angekommen: normale Erfolgsseite, keine Fehlerbox, keine Tab-Kopie mehr',
        w.ctx.checkoutStep === 'success' && !w.dom.document.querySelectorAll('.order-error-box').length && w.ctx.barVorgangLesen() === null);
      const w2 = kasseWelt({ mail: [NETZ] });
      await w2.bestellen();
      ok('K7d mit Speicher: wie bisher „Kam deine Bestellung an?“, ohne Tab-Hinweis, keine Fehlerbox',
        !!w2.box() && !/co\.order_unsure_tab/.test(w2.box().innerHTML) && !w2.dom.document.querySelectorAll('.order-error-box').length);
      const w3 = kasseWelt({ mail: [NETZ] });
      w3.ohneSpeicher('voll');
      await w3.bestellen();
      const vorher = w3.ctx.barVorgangLesen();
      w3.vor(31 * 60 * 1000);
      ok('K7e Tab-Kopie gilt wie der gespeicherte Vorgang 30 Minuten', !!vorher && vorher.ohneSpeicher === true && w3.ctx.barVorgangLesen() === null);
      // Box aus Minor 5 bleibt, wenn auch die Tab-Kopie nicht hilft
      const w4 = kasseWelt();
      w4.ohneSpeicher('voll');
      const v4 = w4.ctx.barVorgangAnlegen('fp-tab', Object.assign(auftragBeispiel(), { reference: 'GNC-1765000000077' }));
      w4.ctx.__tabWeg();
      w4.ctx.barErgebnis({ art: 'unklar' }, v4, w4.ctx.barAuftrag(v4));
      const fb = w4.dom.document.querySelectorAll('.order-error-box')[0];
      const h4 = fb ? fb.innerHTML : '';
      ok('K7f ohne Speicher und ohne Tab-Kopie: Fehlerbox aus Minor 5 (nicht noch einmal bestellen, Telefon, E-Mail), kein „Nochmal prüfen“',
        !!fb && /\[co\.order_unsure_nostore\]/.test(h4) && /href="tel:\+4915118540604"/.test(h4) && /href="mailto:info@grillnchill-foodtruck\.de"/.test(h4)
        && !/barNochmalPruefen/.test(h4) && !w4.box() && fb.getAttribute('role') === 'alert', h4);
    });

    // Zweite Nachbesserung, Punkt 4: gleicher Termin, andere Sprache
    await fall('K8', async () => {
      const w = kasseWelt({ mail: [NETZ, NETZ] });
      w.setzeOs({ mode: 'preorder', pickup: true, delivery: true, next: { offset: 1, dayIdx: 5, open: '11:00' } });
      const alt = await barUngeklaert(w);
      // Der Kunde stellt auf Englisch um: derselbe Termin heißt jetzt anders
      w.ctx.formatPreorderWhen = (next) => (next ? 'Tomorrow from 11:15' : '');
      await w.bestellen();
      ok('K8 gleicher Termin, andere Sprache: gleicher Abdruck, also derselbe Vorgang (gleicher Körper, Box „gleich“)',
        w.mails().length === 2 && w.mails()[1].opt.body === alt.body && !!w.box() && w.box().getAttribute('data-art') === 'gleich',
        { n: w.mails().length, art: w.box() && w.box().getAttribute('data-art') });
      const w2 = kasseWelt({ mail: [NETZ, NETZ] });
      w2.setzeOs({ mode: 'preorder', pickup: true, delivery: true, next: { offset: 1, dayIdx: 5, open: '11:00' } });
      const alt2 = await barUngeklaert(w2);
      w2.setzeOs({ mode: 'preorder', pickup: true, delivery: true, next: { offset: 1, dayIdx: 5, open: '12:00' } });
      await w2.bestellen();
      ok('K8b anderer Termin (gleiche Sprache): weiter erst die vorige klären (Box „neu“)',
        w2.mails().length === 2 && w2.mails()[1].opt.body === alt2.body && !!w2.box() && w2.box().getAttribute('data-art') === 'neu');
    });

    // Zweite Nachbesserung, Punkt 3: Wallet erst nach der Klärung
    await fall('K9', async () => {
      const w = kasseWelt({ mail: [NETZ, NETZ] });
      const alt = await barUngeklaert(w);
      w.form.zahlart = 'sumup';
      w.ctx.googlePayKaufen();
      await ruhe(30);
      ok('K9 Google Pay bei offenem Barvorgang: kein Google-Pay-Fenster, erst send-email der vorigen (gleicher Körper), keine Kasse, Box „neu“',
        !w.hat('gpFenster') && w.mails().length === 2 && w.mails()[1].opt.body === alt.body && w.kassen().length === 0
        && w.ctx.GP.token === null && !!w.box() && w.box().getAttribute('data-art') === 'neu',
        { fenster: w.hat('gpFenster'), arten: w.aufrufe.map((a) => a.art) });
      const w2 = kasseWelt({ mail: [NETZ, antwort(400, { error: 'reference' })] });
      await barUngeklaert(w2);
      w2.form.zahlart = 'sumup';
      w2.ctx.googlePayKaufen();
      await ruhe(30);
      const arten2 = w2.aufrufe.map((a) => a.art);
      ok('K9b … vorige abgelehnt: danach der normale Online-Weg (Kasse mit Weiterleitung), kein Google-Pay-Fenster',
        !w2.hat('gpFenster') && JSON.stringify(arten2) === JSON.stringify(['mail', 'mail', 'kasse']) && w2.kassen()[0].anfrage.zahlweg === 'weiterleitung'
        && !w2.hat('googlepay') && w2.ctx.window.location.href === 'https://checkout.example/ck-k',
        { fenster: w2.hat('gpFenster'), arten: arten2, zahlweg: w2.kassen()[0] && w2.kassen()[0].anfrage.zahlweg });
      const w3 = kasseWelt();
      w3.form.zahlart = 'sumup';
      w3.ctx.googlePayKaufen();
      await ruhe(30);
      ok('K9c ohne offenen Barvorgang: Google-Pay-Fenster wie bisher, danach Kasse für Google Pay',
        w3.hat('gpFenster') && w3.kassen().length === 1 && w3.kassen()[0].anfrage.zahlweg === 'googlepay' && w3.hat('googlepay'),
        { arten: w3.aufrufe.map((a) => a.art) });
    });
    await fall('K10', async () => {
      // Apple Pay (apWunsch): das Blatt öffnet erst nach der Kasse, die Kasse erst nach der Klärung
      const apple = async (antwortDanach) => {
        const w = kasseWelt({ mail: [NETZ, antwortDanach] });
        const alt = await barUngeklaert(w);
        w.form.zahlart = 'sumup';
        w.ctx.applePayBereit = () => true;
        w.ctx.applePayKaufen();
        await ruhe(30);
        return { w, alt };
      };
      let { w, alt } = await apple(NETZ);
      ok('K10 Apple Pay bei offenem Barvorgang, weiter ungeklärt: erst send-email der vorigen, keine Kasse, kein Apple-Pay-Blatt',
        w.mails().length === 2 && w.mails()[1].opt.body === alt.body && w.kassen().length === 0 && !w.hat('applepay') && !!w.box() && w.ctx.APPLEPAY_WUNSCH === false,
        { arten: w.aufrufe.map((a) => a.art), blatt: w.hat('applepay') });
      ({ w, alt } = await apple(antwort(200, { sent: 0, duplicate: true, abholnr: 24 })));
      ok('K10b … vorige kam an: deren Erfolgsseite, keine Kasse, kein Apple-Pay-Blatt',
        w.kassen().length === 0 && !w.hat('applepay') && w.ctx.checkoutStep === 'success' && w.ctx.lastCompletedOrder.reference === alt.ref);
      ({ w, alt } = await apple(antwort(400, { error: 'reference' })));
      const arten = w.aufrufe.map((a) => a.art);
      ok('K10c … vorige abgelehnt: erst send-email, dann Kasse für Apple Pay, erst danach das Apple-Pay-Blatt',
        JSON.stringify(arten) === JSON.stringify(['mail', 'mail', 'kasse']) && w.kassen()[0].anfrage.zahlweg === 'applepay' && w.hat('applepay'),
        { arten, blatt: w.hat('applepay') });
    });
  }

  /* ======================================================================
     H  Texte
     ====================================================================== */
  abschnitt('H  Neue Texte in allen acht Sprachen');
  {
    const SPRACHEN = { 'i18n.js': 'de', 'i18n-en.js': 'en', 'i18n-fr.js': 'fr', 'i18n-es.js': 'es', 'i18n-it.js': 'it', 'i18n-nl.js': 'nl', 'i18n-pt.js': 'pt', 'i18n-tr.js': 'tr' };
    const leer = () => null;
    const elementAttrappe = { getAttribute: leer, setAttribute() {}, appendChild() {}, style: {} };
    const ctx = {
      console, navigator: { language: 'de', userAgent: '' }, localStorage: { getItem: leer, setItem() {} },
      document: { addEventListener() {}, querySelectorAll: () => [], querySelector: leer, getElementById: leer, createElement: () => elementAttrappe, documentElement: elementAttrappe, head: elementAttrappe },
      window: { addEventListener() {} }, setTimeout, clearTimeout,
    };
    vm.createContext(ctx);
    for (const f of Object.keys(SPRACHEN)) vm.runInContext(lies(f), ctx, { filename: f });
    const I = vm.runInContext('I18N', ctx);
    const NEU = ['co.order_unsure_title', 'co.order_unsure', 'co.order_check_again', 'co.order_failed_call',
      'co.order_unsure_changed', 'co.order_earlier_arrived', 'co.order_unsure_nostore', 'co.order_unsure_tab'];
    const fehlt = [], strich = [];
    for (const l of Object.values(SPRACHEN)) {
      for (const k of NEU) {
        const v = I[l] && I[l][k];
        if (!v || !String(v).trim()) fehlt.push(l + ':' + k);
        else if (/[–—]/.test(v)) strich.push(l + ':' + k);
      }
    }
    ok('H1 alle neuen Schlüssel in allen acht Sprachen', fehlt.length === 0, fehlt);
    ok('H2 kein Gedankenstrich in den neuen Texten', strich.length === 0, strich);
    const de = I.de || {};
    ok('H3 deutsche Texte wie vorgegeben',
      de['co.order_unsure_title'] === 'Kam deine Bestellung an?'
      && de['co.order_unsure'] === 'Wir wissen noch nicht sicher, ob deine Bestellung angekommen ist. Tipp auf „Nochmal prüfen“. Du bestellst dadurch nicht doppelt.'
      && de['co.order_check_again'] === 'Nochmal prüfen'
      && de['co.order_failed_call'] === 'Ruf uns an oder schreib uns, dann kümmern wir uns.',
      NEU.map((k) => de[k]));
    ok('H6 deutsche Texte der Nachbesserung (vorige Bestellung)',
      de['co.order_unsure_changed'] === 'Das betrifft deine vorige Bestellung. Deine Änderung schicken wir erst, wenn das geklärt ist.'
      && de['co.order_earlier_arrived'] === 'Deine vorige Bestellung ist angekommen. Deine Änderung haben wir nicht geschickt. Ruf uns an, wenn du noch etwas ändern willst.',
      [de['co.order_unsure_changed'], de['co.order_earlier_arrived']]);
    ok('H7 deutscher Text ohne nutzbaren Speicher (Gesamtprüfung Minor 5)',
      de['co.order_unsure_nostore'] === 'Wir wissen nicht sicher, ob deine Bestellung angekommen ist. Bestell bitte nicht noch einmal, sondern ruf uns an oder schreib uns.',
      de['co.order_unsure_nostore']);
    ok('H8 deutscher Hinweis zur Tab-Kopie ohne Speicher (zweite Nachbesserung, Punkt 2)',
      de['co.order_unsure_tab'] === 'Lass diese Seite dafür offen. Lädst du sie neu, ruf uns lieber an, statt noch einmal zu bestellen.',
      de['co.order_unsure_tab']);
    const unsure = Object.values(SPRACHEN).filter((l) => {
      const knopf = (I[l] || {})['co.order_check_again'] || '';
      return !knopf || !((I[l] || {})['co.order_unsure'] || '').includes(knopf);
    });
    ok('H4 Text nennt den Knopf in jeder Sprache wörtlich', unsure.length === 0, unsure);
    const quellen = ['barUnklarZeigen', 'showOrderError', 'barErgebnis', 'submitOrder', 'warenkorbAbgleichen', 'barOhneSpeicherZeigen', 'bestellTermin']
      .map((n) => funktion(HTML, n) || '').join('\n');
    const benutzt = [...new Set([...quellen.matchAll(/\bt\('([a-z0-9_.]+)'\)/g)].map((m) => m[1]))];
    const unbekannt = benutzt.filter((k) => !de[k] || Object.values(SPRACHEN).some((l) => !(I[l] || {})[k]));
    ok('H5 alle benutzten Schlüssel existieren in allen Sprachen (' + benutzt.length + ')', unbekannt.length === 0, unbekannt);
  }

  console.log('\n' + gruen + ' von ' + gesamt + ' grün');
  process.exit(gruen === gesamt ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
