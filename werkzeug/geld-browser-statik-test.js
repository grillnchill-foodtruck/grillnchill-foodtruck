#!/usr/bin/env node
/**
 * werkzeug/geld-browser-statik-test.js
 * ----------------------------------------------------------------------------
 * Online-Zahlung im Browser (Paket 2 „Geld“, Aufgabe 3): kein Kunde zahlt
 * doppelt, keine Zahlung endet stumm (Befunde D1, N1, N3, N4, D8, Z1).
 *
 *   node werkzeug/geld-browser-statik-test.js
 *
 * Liest index.html, gutschein-shop.js und die acht Sprachdateien als Text.
 * Wo es geht, laufen die ECHTEN Funktionen aus index.html in einer Sandbox
 * (vm) mit Attrappen für Netz, Speicher, Uhr und Oberfläche. Geprüft:
 *
 *   A  Fehlerbox der Online-Zahlung: kein err.message im HTML, Texte übersetzt
 *   B  kasseAnfragen: ein Schlüssel für alle Versuche, „wird schon
 *      bearbeitet“ mit Retry-After bis etwa 10 s, vorheriger_bezahlt und
 *      vorheriger_unklar ohne Wiederholung, sonst höchstens 3 Versuche
 *   C  Widget-Rückfall schickt einen Idempotency-Key und behandelt
 *      vorheriger_bezahlt / vorheriger_unklar
 *   D  handlePaymentReturn: Sperre während der Prüfung, Urteil unknown führt
 *      in den Prüfzustand (nicht stumm), Hintergrund-Takt, „Status prüfen“,
 *      nie zwei Abschlüsse, Rückzieher löscht erst nach Bestätigung
 *   E  fetchMitFrist: Zeitlimit erkennbar, Antwort vollständig gelesen
 *   F  Zeitgrenzen: kein ungeschützter Aufruf der Zahlungs-Endpunkte
 *   G  Zurück-Geste während laufender Zahlung (Z1)
 *   H  Bestellen gesperrt im Prüfzustand, online und bar
 *   I  Burger-Pass und Gutschein-Shop: vorheriger_bezahlt / vorheriger_unklar
 *   J  Neue Texte in allen acht Sprachen, ohne Gedankenstrich
 *
 * Alle Werte sind erfunden. Echte Zahlungen gibt es nicht.
 * ----------------------------------------------------------------------------
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const W = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(W, f), 'utf8');
const HTML = lies('index.html');
const GS = lies('gutschein-shop.js');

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
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    _m: m,
  };
}
// Uhr, die nur auf Zuruf weiterläuft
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
// Kleines DOM: Knoten mit id, Kindern, insertBefore, remove, focus
function miniDom() {
  const dom = { fokus: null, schliessen: null };
  function knoten(tag) {
    const e = {
      tagName: tag, id: '', className: '', innerHTML: '', kinder: [], parentNode: null, attr: {}, scrollTop: 0,
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); },
        toggle(c, an) { if (an === undefined) an = !this._s.has(c); if (an) this._s.add(c); else this._s.delete(c); return an; },
      },
      setAttribute(k, v) { this.attr[k] = String(v); },
      getAttribute(k) { return k in this.attr ? this.attr[k] : null; },
      removeAttribute(k) { delete this.attr[k]; },
      insertBefore(c, ref) {
        if (c.parentNode) c.remove();
        const i = ref ? this.kinder.indexOf(ref) : -1;
        if (i < 0) this.kinder.push(c); else this.kinder.splice(i, 0, c);
        c.parentNode = this;
        return c;
      },
      appendChild(c) { return this.insertBefore(c, null); },
      remove() { const p = this.parentNode; if (p) { p.kinder.splice(p.kinder.indexOf(this), 1); this.parentNode = null; } },
      get firstChild() { return this.kinder[0] || null; },
      get nextSibling() { const p = this.parentNode; return p ? (p.kinder[p.kinder.indexOf(this) + 1] || null) : null; },
      focus() { dom.fokus = this; },
    };
    return e;
  }
  const wurzel = knoten('body');
  const suche = (e, id) => { if (id && e.id === id) return e; for (const k of e.kinder) { const f = suche(k, id); if (f) return f; } return null; };
  dom.document = {
    createElement: (t) => knoten(t),
    getElementById: (id) => suche(wurzel, id),
    querySelector: (s) => (s === '.cart-drawer .cart-close' ? dom.schliessen : null),
    querySelectorAll: () => [],
  };
  dom.mit = (id, eltern) => { const e = knoten('div'); e.id = id; (eltern || wurzel).appendChild(e); return e; };
  return dom;
}

(async function main() {
  /* ======================================================================
     A  Fehlerbox der Online-Zahlung
     ====================================================================== */
  abschnitt('A  Fehlerbox der Online-Zahlung (N4)');
  {
    // Alle innerHTML-Zuweisungen: kein .message eines Fehlers im HTML
    function innerHtmlStellen(src) {
      const funde = [];
      const re = /\.innerHTML\s*\+?=\s*/g;
      let m;
      while ((m = re.exec(src))) {
        let i = m.index + m[0].length, rhs;
        if (src[i] === '`') { const e = vorlageEnde(src, i); rhs = src.slice(i, e + 1); }
        else { const e = src.indexOf(';', i); rhs = src.slice(i, e); }
        funde.push(rhs);
      }
      return funde;
    }
    const roh = (rhs) => /\b(err|e|error|fehler)\??\.message\b/.test(rhs);
    const html = innerHtmlStellen(HTML).filter(roh);
    ok('A1 index.html: kein err.message in einer innerHTML-Zuweisung', html.length === 0, html.map((s) => s.slice(0, 80)));
    const gs = innerHtmlStellen(GS).filter(roh);
    ok('A2 gutschein-shop.js: kein err.message in einer innerHTML-Zuweisung', gs.length === 0);
    const box = funktion(HTML, 'zahlungFehlerBox');
    ok('A3 Fehlerbox als eigene Funktion zahlungFehlerBox', !!box);
    ok('A4 Fehlerbox: Überschrift co.pay_unavailable, Knopf und Anruf übersetzt',
      !!box && /t\('co\.pay_unavailable'\)/.test(box) && /t\('co\.pay_switch_cash'\)/.test(box) && /t\('co\.pay_or_call'\)/.test(box));
    ok('A5 Fehlerbox: kein fest deutscher Text mehr', !/aktuell nicht verfügbar|Stattdessen vor Ort bezahlen|oder ruf uns an/.test(box || ''));
    const so = funktion(HTML, 'submitOrder') || '';
    ok('A6 submitOrder: Text co.net_timeout bei Zeitablauf oder offline, sonst co.submit_error',
      /co\.net_timeout/.test(so) && /co\.submit_error/.test(so) && /zahlungFehlerBox\(/.test(so));
    ok('A7 submitOrder: Rohfehler nur in console.error', !/zahlungFehlerBox\([^)]*message/.test(so) && /console\.error\(/.test(so));

    // Die Box wirklich bauen: Text aus t(), Rohfehler kommt nicht vor
    if (box) {
      const knoten = [];
      const el = () => ({ style: {}, classList: { add() {} }, setAttribute() {}, children: [], appendChild(c) { this.children.push(c); }, insertBefore(c) { knoten.push(c); }, remove() {}, parentNode: null });
      const ctx = {
        t: (k) => '[' + k + ']', escG: (x) => String(x).replace(/</g, '&lt;'),
        document: { createElement: () => { const e = el(); knoten.push(e); return e; }, querySelectorAll: () => [], getElementById: () => el() },
      };
      vm.createContext(ctx);
      vm.runInContext(box, ctx);
      const anker = el(); anker.parentNode = el();
      ctx.zahlungFehlerBox(anker, '<b>Text</b>');
      const html = knoten.map((k) => k.innerHTML || '').join(' ');
      ok('A8 zahlungFehlerBox: übergebener Text escaped, Überschrift übersetzt', /&lt;b>Text&lt;\/b>/.test(html) && /\[co\.pay_unavailable\]/.test(html), html.slice(0, 200));
    } else ok('A8 zahlungFehlerBox: übergebener Text escaped, Überschrift übersetzt', false);
  }

  /* ======================================================================
     B  kasseAnfragen
     ====================================================================== */
  abschnitt('B  Kasse anlegen: ein Schlüssel, Wiederholung bei „wird schon bearbeitet“ (N4, D1)');
  async function kasseLauf(antworten) {
    const { code, fehlt } = teile(HTML, ['var FRISTEN', 'var KASSE_BESCHAEFTIGT_MS', 'kasseAnfragen', 'wartezeitAus', 'istZeitlimit']);
    if (fehlt.length) return { fehlt };
    let uhr = 1765000000000;
    const aufrufe = [], pausen = [];
    const ctx = {
      console: { error() {}, warn() {}, log() {} },
      SUMUP_ENDPOINT: '/.netlify/functions/sumup-checkout',
      navigator: { onLine: true },
      Date: { now: () => uhr },
      warteMs: (ms) => { pausen.push(ms); uhr += ms; return Promise.resolve(); },
      fetchMitFrist: (url, o, ms) => {
        aufrufe.push({ url, o, ms });
        uhr += 50;
        const a = antworten[Math.min(aufrufe.length - 1, antworten.length - 1)];
        return typeof a === 'function' ? a() : Promise.resolve(a);
      },
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    const erg = await ctx.kasseAnfragen('kasse-test-1', '{"a":1}');
    return { erg, aufrufe, pausen, uhr };
  }
  {
    const beschaeftigt = () => antwort(409, { error: 'Anfrage wird schon bearbeitet', retryAfter: 1 }, { 'Retry-After': '1' });
    const gut = () => antwort(200, { id: 'ck-1', hosted_checkout_url: 'https://pay.example.test/ck-1', reference: 'GNC-1' });
    let r = await kasseLauf([beschaeftigt(), beschaeftigt(), gut()]);
    ok('B0 kasseAnfragen, wartezeitAus, istZeitlimit, FRISTEN gefunden', !r.fehlt, r.fehlt);
    if (!r.fehlt) {
      ok('B1 409 „wird schon bearbeitet“ zweimal, dann 200: Ergebnis ok nach 3 Aufrufen', r.erg.art === 'ok' && r.aufrufe.length === 3, { art: r.erg.art, n: r.aufrufe.length });
      ok('B2 alle Aufrufe mit demselben Idempotency-Key und Inhalt',
        r.aufrufe.every((a) => a.o.headers['Idempotency-Key'] === 'kasse-test-1' && a.o.body === '{"a":1}'));
      ok('B3 Retry-After beachtet (2 × 1 s gewartet)', r.pausen.length === 2 && r.pausen.every((p) => p === 1000), r.pausen);
      ok('B4 Frist je Versuch 20 s', r.aufrufe.every((a) => a.ms === 20000), r.aufrufe.map((a) => a.ms));

      r = await kasseLauf([antwort(409, { error: 'vorheriger_bezahlt', reference: 'GNC-ALT' })]);
      ok('B5 409 vorheriger_bezahlt: sofort „bezahlt“, keine Wiederholung', r.erg.art === 'bezahlt' && r.aufrufe.length === 1 && r.erg.daten.reference === 'GNC-ALT');
      r = await kasseLauf([antwort(503, { error: 'vorheriger_unklar' })]);
      ok('B6 503 vorheriger_unklar: sofort „unklar“, keine Wiederholung', r.erg.art === 'unklar' && r.aufrufe.length === 1);
      r = await kasseLauf([() => antwort(500, { error: 'SumUp returned error', hint: 'Interna' })]);
      ok('B7 andere Fehler: höchstens 3 Versuche, dann „fehler“ ohne Zeitlimit', r.erg.art === 'fehler' && r.aufrufe.length === 3 && !r.erg.zeit);
      r = await kasseLauf([() => Promise.reject(zeitlimitFehler())]);
      ok('B8 Zeitlimit in jedem Versuch: 3 Versuche, „fehler“ mit zeit', r.erg.art === 'fehler' && r.aufrufe.length === 3 && r.erg.zeit === true);
      r = await kasseLauf([() => Promise.reject(new TypeError('Failed to fetch'))]);
      ok('B9 Netzfehler: „fehler“ mit netz', r.erg.art === 'fehler' && r.erg.netz === true);
      r = await kasseLauf([beschaeftigt]);   // jede Antwort frisch: ein Response-Inhalt lässt sich nur einmal lesen
      const gewartet = r.pausen.filter((p) => p >= 1000).reduce((a, b) => a + b, 0);
      ok('B10 immer „wird schon bearbeitet“: hört nach etwa 10 s auf, meldet zeit', r.erg.art === 'fehler' && r.erg.zeit === true && gewartet <= 11000 && gewartet >= 8000, { gewartet, n: r.aufrufe.length });
      r = await kasseLauf([antwort(409, { error: 'Anfrage wird schon bearbeitet', retryAfter: 2 }), gut()]);
      ok('B11 retryAfter aus dem Inhalt, wenn der Kopf fehlt (2 s)', r.erg.art === 'ok' && r.pausen[0] === 2000, r.pausen);
    }
  }

  /* ======================================================================
     C  Widget-Rückfall
     ====================================================================== */
  abschnitt('C  Widget-Rückfall mit Idempotency-Key (D8)');
  async function rueckfallLauf(antworten) {
    const { code, fehlt } = teile(HTML, ['var FRISTEN', 'var KASSE_BESCHAEFTIGT_MS', 'kasseAnfragen', 'wartezeitAus', 'istZeitlimit', 'idemSchluessel', 'kasseWidgetRueckfall']);
    if (fehlt.length) return { fehlt };
    const aufrufe = [], log = [];
    const ls = speicher();
    const ctx = {
      console: { error() {}, warn() {}, log() {} },
      SUMUP_ENDPOINT: '/.netlify/functions/sumup-checkout', PENDING_STORE_KEY: 'gnc_pending_v1',
      navigator: { onLine: true }, Date, crypto: { randomUUID: () => 'uuid-' + Math.random().toString(36).slice(2) },
      localStorage: ls, window: { location: { href: '/' } },
      warteMs: () => Promise.resolve(),
      setTimeout: () => 0, clearTimeout: () => {},
      t: (k) => k,
      KASSE_W: null,
      kasseWidgetHinweis: (x) => log.push(['hinweis', x]),
      kasseWidgetAufraeumen: () => { log.push(['aufraeumen']); ctx.KASSE_W = null; },
      kasseWidgetSchliessen: () => { log.push(['schliessen']); ctx.KASSE_W = null; },
      flashCartNotice: (x) => log.push(['notice', x]),
      handlePaymentReturn: (o) => { log.push(['rueckkehr', o]); return Promise.resolve(); },
      zahlungUnklarZeigen: () => log.push(['unklar']),
      fetchMitFrist: (url, o, ms) => { aufrufe.push({ url, o, ms }); const a = antworten[Math.min(aufrufe.length - 1, antworten.length - 1)]; return Promise.resolve(typeof a === 'function' ? a() : a); },
    };
    ctx.window.crypto = ctx.crypto;
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    ctx.KASSE_W = { ref: 'GNC-W1', checkoutId: 'ck-w1', anfrage: { zahlweg: 'widget', amount: 12, reference: 'GNC-W1', order: { total: 12 } },
                    auftrag: { name: 'Erika Test', reference: 'GNC-W1' }, korb: { a: 1 }, karte: null };
    await ctx.kasseWidgetRueckfall();
    await ruhe();
    return { aufrufe, log, ls, ctx };
  }
  {
    let r = await rueckfallLauf([antwort(200, { id: 'ck-h2', hosted_checkout_url: 'https://pay.example.test/h2', reference: 'GNC-H2' })]);
    ok('C0 kasseWidgetRueckfall gefunden', !r.fehlt, r.fehlt);
    if (!r.fehlt) {
      const k = r.aufrufe[0] && r.aufrufe[0].o.headers['Idempotency-Key'];
      const body = r.aufrufe[0] ? JSON.parse(r.aufrufe[0].o.body) : {};
      ok('C1 Rückfall schickt Idempotency-Key aus idemSchluessel(\'kasse\')', typeof k === 'string' && /^kasse-/.test(k), k);
      ok('C2 Rückfall: zahlweg weiterleitung, supersedes = Widget-Kasse', body.zahlweg === 'weiterleitung' && body.supersedes && body.supersedes.reference === 'GNC-W1' && body.supersedes.checkoutId === 'ck-w1');
      ok('C3 Rückfall: Weiterleitung zur gehosteten Seite, neuer Vorgang gespeichert',
        r.ctx.window.location.href === 'https://pay.example.test/h2' && JSON.parse(r.ls.getItem('gnc_pending_v1')).reference === 'GNC-H2');

      r = await rueckfallLauf([antwort(409, { error: 'Anfrage wird schon bearbeitet', retryAfter: 1 }, { 'Retry-After': '1' }),
        antwort(200, { id: 'ck-h3', hosted_checkout_url: 'https://pay.example.test/h3', reference: 'GNC-H3' })]);
      ok('C4 Rückfall wiederholt mit demselben Schlüssel', r.aufrufe.length === 2 && r.aufrufe[0].o.headers['Idempotency-Key'] === r.aufrufe[1].o.headers['Idempotency-Key']);

      r = await rueckfallLauf([antwort(409, { error: 'vorheriger_bezahlt', reference: 'GNC-W1' })]);
      const rk = r.log.find((l) => l[0] === 'rueckkehr');
      ok('C5 vorheriger_bezahlt: Bestellung abschließen (handlePaymentReturn nachBezahlt), keine Weiterleitung',
        !!rk && rk[1] && rk[1].nachBezahlt === true && r.ctx.window.location.href === '/' && r.aufrufe.length === 1);
      r = await rueckfallLauf([antwort(503, { error: 'vorheriger_unklar' })]);
      ok('C6 vorheriger_unklar: Prüfzustand, keine Weiterleitung, kein zweiter Aufruf',
        r.log.some((l) => l[0] === 'unklar') && r.ctx.window.location.href === '/' && r.aufrufe.length === 1);
      r = await rueckfallLauf([() => Promise.reject(zeitlimitFehler())]);
      ok('C7 Zeitlimit: Hinweis co.net_timeout statt Rohfehler', r.log.some((l) => l[0] === 'notice' && l[1] === 'co.net_timeout'));
    }
  }

  /* ======================================================================
     D  handlePaymentReturn und Prüfzustand
     ====================================================================== */
  abschnitt('D  Rückkehr von SumUp: Sperre, Prüfzustand, Rückzieher (N1, D1)');
  const D_TEILE = ['var FRISTEN', 'var ZAHLUNG_PRUEFUNG', 'var zahlungPruefLauf', 'var zahlungPrueftSichtbar', 'var ZAHLUNG_TAKT_MS',
    'handlePaymentReturn', 'zahlungRueckkehrPruefen', 'zahlungsUrteil', 'zahlungGesperrt', 'zahlungPruefungSperren',
    'zahlungPruefungUngeklaert', 'zahlungTaktStarten', 'zahlungPruefungTakt', 'zahlungPruefungBeenden', 'zahlungJetztPruefen',
    'vorgangStornieren', 'pendingAendern', 'istZeitlimit',
    // Nachbesserung: Zeitstempel, 24-Stunden-Grenze, Hinweis statt Sperre
    'var ZAHLUNG_ALT', 'var ZAHLUNG_SPERRE_MAX_MS', 'pendingZeitstempel', 'pendingZuAlt', 'zahlungAltSetzen', 'zahlungUnklarZeigen',
    // Aufgabe 4 (E8): Kasse eines anderen Tabs erkennen
    'var ZAHLUNG_FREMD_MS', 'var KASSE_TAB_KEY', 'vorgangFremdUndJung', 'kasseTabMerken'];
  function rueckkehrWelt(o) {
    const { code, fehlt } = teile(HTML, D_TEILE);
    if (fehlt.length) return { fehlt };
    const mehr = teile(HTML, o.mehr || []).code;   // fehlt hier etwas, zeigt es das Verhalten
    const uhr = falscheUhr();
    const log = [];
    const anfragen = [];
    const ls = speicher(o.speicher || {});
    const ctx = {
      console: { error() {}, warn() {}, log() {} },
      Promise, JSON, String, Number, Object, Array, URLSearchParams, encodeURIComponent,
      Date: { now: () => uhr.jetzt() },
      setTimeout: uhr.setTimeout, clearTimeout: uhr.clearTimeout, setInterval: uhr.setInterval, clearInterval: uhr.clearInterval,
      SUMUP_ENDPOINT: '/.netlify/functions/sumup-checkout', PENDING_STORE_KEY: 'gnc_pending_v1',
      localStorage: ls,
      window: { location: { search: o.suche || '', pathname: '/' }, history: { replaceState: () => log.push(['url']) } },
      document: { hidden: false, getElementById: () => null },
      t: (k) => k,
      gncAppSuche: () => '',
      cart: o.cart || { a: { qty: 1 } }, checkoutStep: 'cart', lastCompletedOrder: null,
      cartItemCount: () => Object.values(ctx.cart).reduce((z, x) => z + x.qty, 0),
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
      saveCart: () => {},
      celebrateOrderSuccess: () => {},
      zahlungPruefBoxSync: () => log.push(['box']),
      fetchMitFrist: (url, opt, ms) => {
        anfragen.push({ url, opt, ms });
        return o.netz(url, opt, ms);
      },
    };
    ctx.window.document = ctx.document;
    vm.createContext(ctx);
    vm.runInContext(code + '\n' + mehr + '\n;this.__sperre = () => zahlungGesperrt(); this.__zustand = () => ZAHLUNG_PRUEFUNG; this.__alt = () => ZAHLUNG_ALT;'
      + 'this.__unbekannt = () => (typeof ZAHLUNG_UNBEKANNT === "undefined" ? null : ZAHLUNG_UNBEKANNT);', ctx);
    return { ctx, uhr, log, anfragen, ls, hat: (n) => log.some((l) => l[0] === n), zahl: (n) => log.filter((l) => l[0] === n).length };
  }
  const P = (ref, extra) => JSON.stringify(Object.assign({ reference: ref, checkoutId: 'ck-' + ref, order: { reference: ref, total: 21.5, email: 'erika@example.test' }, cartSnapshot: { a: { qty: 1 } } }, extra || {}));
  const nie = () => new Promise(() => {});
  {
    // D1/D2: sumup-status hängt → nach 12 s Prüfzustand; „Status prüfen“ mit PAID → Erfolg
    let status = 'HAENGT';
    const w = rueckkehrWelt({
      suche: '?payment=return&ref=GNC-D1', speicher: { gnc_pending_v1: P('GNC-D1') },
      netz: (url) => {
        if (/sumup-status/.test(url)) return status === 'HAENGT' ? nie() : Promise.resolve(antwort(200, { status }));
        if (/order-status/.test(url)) return Promise.resolve(antwort(200, { statusUrl: '/status.html?ref=GNC-D1' }));
        return Promise.resolve(antwort(200, {}));
      },
    });
    ok('D0 Funktionen des Prüfzustands gefunden', !w.fehlt, w.fehlt);
    if (!w.fehlt) {
      const lauf = w.ctx.handlePaymentReturn();
      await ruhe();
      ok('D1 Sperre gilt schon während der ersten Prüfung', w.ctx.__sperre() === true);
      ok('D2 Warte-Ebene „wird geprüft“ sichtbar', w.hat('ebene'));
      const st = w.anfragen.find((a) => /sumup-status/.test(a.url));
      ok('D3 sumup-status mit Frist 15 s', !!st && st.ms === 15000, st && st.ms);
      await w.uhr.vor(11000);
      ok('D4 nach 11 s noch kein Urteil, Sperre bleibt', w.ctx.__sperre() === true && !w.ctx.__zustand().ungeklaert);
      await w.uhr.vor(1500);
      await lauf;
      const z = w.ctx.__zustand();
      ok('D5 nach 12 s ohne Antwort: Prüfzustand (unknown), nicht stumm', !!z && z.ungeklaert === true);
      ok('D6 Prüfzustand: Kasse wiederhergestellt und Warenkorb geöffnet', w.hat('wieder') && (w.hat('korbAuf') || w.hat('render')));
      await w.uhr.vor(300);
      ok('D7 Warte-Ebene weg, Bestellen gesperrt, Vorgang bleibt gespeichert',
        w.hat('ebeneWeg') && w.ctx.__sperre() && !!w.ls.getItem('gnc_pending_v1'));
      ok('D8 Hintergrund-Takt alle 15 s', w.uhr.intervalle().includes(15000), w.uhr.intervalle());
      ok('D9 nichts abgeschlossen, keine Mail', !w.hat('erfolg') && !w.hat('mail'));

      status = 'PAID';
      const a = w.ctx.zahlungJetztPruefen(null);
      const b = w.ctx.handlePaymentReturn({ leise: true });   // Takt zur selben Zeit
      await Promise.resolve(a); await b; await ruhe();
      ok('D10 „Status prüfen“ mit PAID: Erfolg genau einmal', w.zahl('erfolg') === 1 && w.zahl('mail') === 1, { erfolg: w.zahl('erfolg') });
      ok('D11 danach: Korb leer, Schritt success, Vorgang gelöscht, Sperre aufgehoben, Takt aus',
        Object.keys(w.ctx.cart).length === 0 && w.ctx.checkoutStep === 'success' && !w.ls.getItem('gnc_pending_v1')
        && !w.ctx.__sperre() && w.uhr.intervalle().length === 0);
    }
  }
  if (!teile(HTML, D_TEILE).fehlt.length) {
    // D12: Takt prüft im Hintergrund, nach 3 Minuten Schluss, Sperre bleibt
    let status = 'NETZ';
    const w = rueckkehrWelt({
      suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-D12') },
      netz: (url) => (/sumup-status/.test(url)
        ? (status === 'NETZ' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(antwort(200, { status })))
        : Promise.resolve(antwort(200, {}))),
    });
    await w.ctx.handlePaymentReturn();
    await ruhe();
    ok('D12 Netzfehler bei sumup-status: sofort Prüfzustand', !!w.ctx.__zustand() && w.ctx.__zustand().ungeklaert);
    const vorher = w.anfragen.filter((a) => /sumup-status/.test(a.url)).length;
    await w.uhr.vor(15000);
    const nach1 = w.anfragen.filter((a) => /sumup-status/.test(a.url)).length;
    ok('D13 Takt nach 15 s prüft erneut (leise, ohne Warte-Ebene)', nach1 === vorher + 1 && w.zahl('ebene') === 1);
    await w.uhr.vor(200000);
    const nachEnde = w.anfragen.filter((a) => /sumup-status/.test(a.url)).length;
    ok('D14 Takt endet nach 3 Minuten (höchstens 12 Prüfungen), Sperre bleibt', nachEnde - vorher <= 12 && nachEnde - vorher >= 11 && w.ctx.__sperre() && w.uhr.intervalle().length === 0, nachEnde - vorher);
    status = 'FAILED';
    await w.ctx.zahlungJetztPruefen(null);
    await ruhe();
    ok('D15 FAILED: Sperre aufgehoben, Vorgang gelöscht, Hinweis „nicht abgeschlossen“',
      !w.ctx.__sperre() && !w.ls.getItem('gnc_pending_v1') && w.log.some((l) => l[0] === 'notice' && l[1] === 'co.pay_not_completed'));
  }
  if (!teile(HTML, D_TEILE).fehlt.length) {
    // D16: Rückzieher (PENDING), cancelOnly unklar → Vorgang bleibt, Kasse wieder offen
    let storno = { ok: true, cancelled: false, bezahlt: false, unklar: true };
    let status = 'PENDING';
    const w = rueckkehrWelt({
      suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-D16') },
      netz: (url, opt) => {
        if (/sumup-status/.test(url)) return Promise.resolve(antwort(200, { status }));
        if (/sumup-checkout/.test(url)) return Promise.resolve(antwort(200, storno));
        if (/order-status/.test(url)) return Promise.resolve(antwort(200, {}));
        return Promise.resolve(antwort(404, {}));
      },
    });
    await w.ctx.handlePaymentReturn();
    await ruhe(); await w.uhr.vor(300);
    const storn = w.anfragen.filter((a) => /sumup-checkout/.test(a.url));
    const sb = storn[0] ? JSON.parse(storn[0].opt.body) : {};
    ok('D16 Rückzieher: cancelOnly mit supersedes des Vorgangs', sb.cancelOnly === true && sb.supersedes && sb.supersedes.reference === 'GNC-D16');
    const p = JSON.parse(w.ls.getItem('gnc_pending_v1') || 'null');
    ok('D17 cancelOnly unklar: gnc_pending_v1 bleibt (mit Merker zurueck)', !!p && p.reference === 'GNC-D16' && p.zurueck === true);
    ok('D18 Kasse sofort wiederhergestellt und offen, Bestellen frei', w.hat('wieder') && w.hat('korbAuf') && !w.ctx.__sperre());

    // Nächstes Laden ohne ?payment=: SumUp meldet wieder PENDING → still bleiben
    const w2 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: w.ls.getItem('gnc_pending_v1') }, netz: (url) => {
      if (/sumup-status/.test(url)) return Promise.resolve(antwort(200, { status: 'PENDING' }));
      if (/sumup-checkout/.test(url)) return Promise.resolve(antwort(200, { ok: true, cancelled: true, bezahlt: false, unklar: false }));
      return Promise.resolve(antwort(200, {}));
    } });
    await w2.ctx.handlePaymentReturn();
    await ruhe(); await w2.uhr.vor(300);
    ok('D19 nächstes Laden, wieder PENDING, schon zurück gewesen: Warenkorb bleibt zu, keine Warte-Ebene', !w2.hat('korbAuf') && !w2.hat('ebene') && !w2.hat('wieder'));
    ok('D20 Storno erneut versucht; cancelled: true → gnc_pending_v1 gelöscht', !w2.ls.getItem('gnc_pending_v1') && w2.anfragen.some((a) => /sumup-checkout/.test(a.url)));

    // Rückzieher, aber der Server meldet beim Stornieren „bezahlt“ → abschließen
    status = 'PENDING';
    storno = { ok: true, cancelled: false, bezahlt: true, unklar: false };
    const w3 = rueckkehrWelt({ suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-D21') }, netz: (url) => {
      if (/sumup-status/.test(url)) { const s = status; status = 'PAID'; return Promise.resolve(antwort(200, { status: s })); }
      if (/sumup-checkout/.test(url)) return Promise.resolve(antwort(200, storno));
      return Promise.resolve(antwort(200, {}));
    } });
    await w3.ctx.handlePaymentReturn();
    await ruhe(); await w3.uhr.vor(500); await ruhe();
    ok('D21 Storno meldet bezahlt: Bestellung wird abgeschlossen (Hinweis co.pay_paid_before)',
      w3.zahl('erfolg') === 1 && w3.log.some((l) => l[0] === 'ebene' && l[1] === 'co.pay_paid_before'));

    // Netzfehler beim Storno: Vorgang bleibt
    const w4 = rueckkehrWelt({ suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-D22') }, netz: (url) => {
      if (/sumup-status/.test(url)) return Promise.resolve(antwort(200, { status: 'PENDING' }));
      if (/sumup-checkout/.test(url)) return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(antwort(200, {}));
    } });
    await w4.ctx.handlePaymentReturn();
    await ruhe(); await w4.uhr.vor(300);
    ok('D22 Netzfehler beim Storno: gnc_pending_v1 bleibt', !!w4.ls.getItem('gnc_pending_v1'));

    // Selbstheilung beim Laden (kein ?payment=), erste Prüfung läuft: gesperrt
    const w5 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-D23') }, netz: () => nie() });
    w5.ctx.handlePaymentReturn();
    await ruhe();
    ok('D23 Selbstheilung beim Laden: Bestellen gesperrt, solange die erste Prüfung läuft', w5.ctx.__sperre() === true);
    // Kein offener Vorgang: keine Sperre
    const w6 = rueckkehrWelt({ suche: '', speicher: {}, netz: () => nie() });
    await w6.ctx.handlePaymentReturn();
    ok('D24 ohne offenen Vorgang: keine Sperre, keine Abfrage', !w6.ctx.__sperre() && w6.anfragen.length === 0);

    // Zweiter Tab legt während des Prüfzustands einen neuen Vorgang an: der Takt
    // beendet die Prüfung und fasst den fremden Vorgang nicht an (kein Storno)
    const w7 = rueckkehrWelt({ suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-D25') }, netz: (url) => {
      if (/sumup-status/.test(url)) return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(antwort(200, { ok: true, cancelled: true }));
    } });
    await w7.ctx.handlePaymentReturn();
    await ruhe();
    const vorTab = w7.anfragen.length;
    w7.ls.setItem('gnc_pending_v1', P('GNC-NEU', { zurueck: false }));
    await w7.uhr.vor(15000);
    ok('D27 anderer Tab mit neuem Vorgang: Prüfzustand endet, keine Abfrage, kein Storno',
      !w7.ctx.__sperre() && w7.anfragen.length === vorTab && JSON.parse(w7.ls.getItem('gnc_pending_v1')).reference === 'GNC-NEU'
      && w7.uhr.intervalle().length === 0, { sperre: w7.ctx.__sperre(), n: w7.anfragen.length - vorTab });
    // Leiser Aufruf ohne Prüfzustand (z. B. künftig aus einem storage-Ereignis): nichts tun
    const w8 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-D28') }, netz: () => Promise.resolve(antwort(200, { status: 'PENDING' })) });
    await w8.ctx.handlePaymentReturn({ leise: true });
    await ruhe();
    ok('D28 leise ohne Prüfzustand: keine Sperre, keine Abfrage, kein Storno', !w8.ctx.__sperre() && w8.anfragen.length === 0);
  }
  {
    const hpr = funktion(HTML, 'zahlungRueckkehrPruefen') || '';
    ok('D25 kein Sicherheitsnetz mehr, das nur die Warte-Ebene ausblendet (setTimeout(gncWaitHide, 12000))', !/setTimeout\(gncWaitHide,\s*12000\)/.test(HTML));
    const unk = /if \(verdict === 'unknown'\) \{([\s\S]*?)\n  \}/.exec(hpr);
    ok('D26 Zweig unknown endet im Prüfzustand, nicht mit stummem return', !!unk && /zahlungPruefungUngeklaert\(/.test(unk[1]), unk && unk[1].trim().slice(0, 120));
  }

  /* ======================================================================
     E  fetchMitFrist
     ====================================================================== */
  abschnitt('E  fetchMitFrist (N3)');
  {
    const { code, fehlt } = teile(HTML, ['fetchMitFrist', 'istZeitlimit']);
    ok('E0 fetchMitFrist und istZeitlimit gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      let abgebrochen = false;
      const ctx = { AbortController, Response, Promise, Object, Error, setTimeout, clearTimeout, fetch: null };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      ctx.fetch = (url, o) => new Promise((_, nein) => { o.signal.addEventListener('abort', () => { abgebrochen = true; nein(new Error('AbortError')); }); });
      let fehler = null;
      const t0 = Date.now();
      try { await ctx.fetchMitFrist('/x', {}, 40); } catch (e) { fehler = e; }
      ok('E1 keine Antwort: Fehler mit name Zeitlimit, istZeitlimit erkennt ihn', !!fehler && fehler.name === 'Zeitlimit' && ctx.istZeitlimit(fehler));
      ok('E2 Aufruf wird abgebrochen (AbortController), nach der Frist', abgebrochen && Date.now() - t0 >= 35);
      ctx.fetch = () => Promise.resolve(antwort(409, { error: 'x', retryAfter: 1 }, { 'Retry-After': '1' }));
      const r = await ctx.fetchMitFrist('/x', {}, 1000);
      const d = await r.json();
      ok('E3 Antwort: Status, Kopfzeilen und Inhalt bleiben lesbar', r.status === 409 && !r.ok && r.headers.get('Retry-After') === '1' && d.error === 'x');
      // Kopf kommt, Inhalt hängt: Frist gilt bis die Antwort gelesen ist
      ctx.fetch = (u, o) => Promise.resolve({ status: 200, statusText: 'OK', headers: new Headers(), text: () => new Promise((_, nein) => o.signal.addEventListener('abort', () => nein(new Error('AbortError')))) });
      fehler = null;
      try { await ctx.fetchMitFrist('/x', {}, 40); } catch (e) { fehler = e; }
      ok('E4 Inhalt hängt: ebenfalls Zeitlimit', !!fehler && ctx.istZeitlimit(fehler));
      ctx.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
      fehler = null;
      try { await ctx.fetchMitFrist('/x', {}, 1000); } catch (e) { fehler = e; }
      ok('E5 Netzfehler bleibt Netzfehler (kein Zeitlimit)', !!fehler && !ctx.istZeitlimit(fehler) && fehler instanceof TypeError);
      ctx.fetch = () => Promise.resolve(new Response(null, { status: 204 }));
      const r204 = await ctx.fetchMitFrist('/x', {}, 1000);
      ok('E6 Antwort ohne Inhalt (204) geht durch', r204.status === 204);
    }
  }

  /* ======================================================================
     F  Zeitgrenzen
     ====================================================================== */
  abschnitt('F  Zeitgrenzen der Zahlungs-Aufrufe (N3)');
  {
    const fr = varZeile(HTML, 'FRISTEN') || '';
    let F = {};
    try { F = vm.runInNewContext(fr.replace(/^var FRISTEN\s*=\s*/, '(').replace(/;\s*$/, ')')) || {}; } catch (e) { F = {}; }
    ok('F1 FRISTEN: Kasse 20 s, Status 15 s, Bestellstatus 10 s, Wallet 25 s, Gutschein-Prüfung 10 s, Burger-Pass 20 s',
      F.kasse === 20000 && F.status === 15000 && F.bestellstatus === 10000 && F.wallet === 25000 && F.gutschein === 10000 && F.pass === 20000, F);
    // Kein fetch( mehr an die Zahlungs-Endpunkte (nur über fetchMitFrist).
    // order-status und voucher-check nur im Zahlungsweg: Die Gutschein-Eingabe
    // und die Bestellverfolgung der App gehören nicht zu dieser Aufgabe.
    const roh = [];
    const re = /(^|[^\w.])fetch\(\s*([^,)]*)/g;
    const zahlweg = ['submitOrder', 'zahlungRueckkehrPruefen', 'zahlungsUrteil', 'stelleKasseWieder', 'walletVerarbeiten', 'kasseWidgetPruefen']
      .map((n) => funktion(HTML, n) || '').join('\n');
    let m;
    while ((m = re.exec(HTML))) {
      if (/SUMUP_ENDPOINT|sumup-status|burger-pass/.test(m[2])) roh.push(m[2].slice(0, 60));
    }
    while ((m = re.exec(zahlweg))) {
      if (/order-status|voucher-check/.test(m[2])) roh.push(m[2].slice(0, 60));
    }
    ok('F2 index.html: kein ungeschützter fetch an sumup-checkout, sumup-status, burger-pass; order-status und voucher-check im Zahlungsweg', roh.length === 0, roh);
    const mitFrist = (ziel, frist) => new RegExp('fetchMitFrist\\(\\s*' + ziel + '[\\s\\S]{0,700}?FRISTEN\\.' + frist + '\\)').test(HTML);
    ok('F3 sumup-status mit FRISTEN.status', mitFrist("'/\\.netlify/functions/sumup-status", 'status'));
    ok('F4 order-status mit FRISTEN.bestellstatus', mitFrist("'/\\.netlify/functions/order-status", 'bestellstatus'));
    ok('F5 voucher-check vor dem Bestellen mit FRISTEN.gutschein', mitFrist("'/voucher-check'", 'gutschein'));
    ok('F6 Wallet-Zahlung mit FRISTEN.wallet', /fetchMitFrist\(SUMUP_ENDPOINT,[\s\S]{0,400}?aktion: aktion[\s\S]{0,200}?FRISTEN\.wallet\)/.test(HTML));
    ok('F7 burger-pass mit FRISTEN.pass', mitFrist("'/burger-pass'", 'pass'));
    const so = funktion(HTML, 'submitOrder') || '';
    const vc = /fetchMitFrist\('\/voucher-check'[\s\S]*?\} catch \(e\) \{([^}]*)\}/.exec(so);
    ok('F8 voucher-check: Zeitablauf wie Netzfehler (Gutschein gilt wie geprüft, weiter)', !!vc && !/return|releaseCheckout/.test(vc[1]), vc && vc[1]);
    const wv = funktion(HTML, 'walletVerarbeiten') || '';
    ok('F9 Wallet: Zeitlimit liefert ZEITLIMIT (nicht „nochmal zahlen“)', /istZeitlimit\(e\)\)?\s*return 'ZEITLIMIT'/.test(wv));
    const ape = funktion(HTML, 'applePayEnde') || '', gpz = funktion(HTML, 'googlePayZahlen') || '';
    ok('F10 Apple Pay und Google Pay: ZEITLIMIT führt in den Prüfzustand', /ZEITLIMIT[\s\S]{0,200}zahlungUnklarZeigen\(\)/.test(ape) && /ZEITLIMIT[\s\S]{0,200}zahlungUnklarZeigen\(\)/.test(gpz));
    ok('F11 Wallet-Weg legt den Vorgang vor dem Aufruf in gnc_pending_v1 ab',
      /zahlweg: 'applepay',[^}]*\}\)\);[\s\S]{0,120}applePayZahlen\(/.test(so) && /zahlweg: 'googlepay',[^}]*\}\)\);[\s\S]{0,120}googlePayZahlen\(/.test(so));
    ok('F12 gutschein-shop.js: giftcard-checkout mit Frist 20 s', /holeMitFrist\(API \+ 'giftcard-checkout'[\s\S]{0,300}?20000\)/.test(GS));
  }

  /* ======================================================================
     G  Zurück-Geste
     ====================================================================== */
  abschnitt('G  Zurück-Geste während laufender Zahlung (Z1)');
  {
    const { code, fehlt } = teile(HTML, ['gncOverlayZurueck', 'zahlungLaeuftJetzt', 'zahlungLaeuftHinweis']);
    ok('G0 gncOverlayZurueck, zahlungLaeuftJetzt, zahlungLaeuftHinweis gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const welt = (z) => {
        const log = [];
        const ctx = Object.assign({
          CART_STEP_ORDER: ['cart', 'options', 'details'], checkoutStep: 'details', checkoutBusy: false, KASSE_W: null, zahlungPrueftSichtbar: 0,
          document: { querySelector: (s) => (s === '#cartOverlay.open' ? {} : null), getElementById: (id) => (id === 'coWaitHint' ? {} : (id === 'kwHinweis' && ctx.KASSE_W ? {} : null)) },
          cartGoBack: () => log.push('zurueck'), closeCart: () => log.push('zu'), escapeSenden: () => log.push('esc'),
          setCheckoutHint: (x) => log.push('hint:' + x), kasseWidgetHinweis: (x) => log.push('kw:' + x), showToast: (x) => log.push('toast:' + x),
          t: (k) => k,
        }, z);
        vm.createContext(ctx);
        vm.runInContext(code, ctx);
        ctx.gncOverlayZurueck();
        return log;
      };
      let log = welt({ checkoutBusy: true });
      ok('G1 checkoutBusy: Schritt bleibt, Hinweis pay.w_running', !log.includes('zurueck') && log.includes('hint:pay.w_running'), log);
      log = welt({ KASSE_W: { laeuft: true } });
      ok('G2 Widget läuft: Schritt bleibt, Hinweis im Widget', !log.includes('zurueck') && log.includes('kw:pay.w_running'), log);
      log = welt({ KASSE_W: { prueft: true }, checkoutBusy: true });
      ok('G3 Widget prüft: Schritt bleibt', !log.includes('zurueck'));
      log = welt({ zahlungPrueftSichtbar: 1 });
      ok('G4 Statusprüfung läuft: Schritt bleibt', !log.includes('zurueck') && log.includes('hint:pay.w_running'), log);
      log = welt({});
      ok('G5 nichts läuft: Schritt zurück wie bisher', log.includes('zurueck'));
      log = welt({ KASSE_W: { laeuft: false }, checkoutBusy: true });
      ok('G6 Widget offen, aber nichts läuft: Zurück wie bisher', log.includes('zurueck'));
    }
    const pop = /window\.addEventListener\('popstate', \(e\) => \{\s*if \(!zurueckAktiv\(\)\) return;[\s\S]*?gncOverlayZurueck\(\);[\s\S]*?setTimeout\(ovHistSync, 0\)/.test(HTML);
    ok('G7 Verlaufseintrag kommt nach der Geste zurück (popstate → ovHistSync)', pop);
  }

  /* ======================================================================
     H  Bestellen gesperrt
     ====================================================================== */
  abschnitt('H  Bestellen im Prüfzustand gesperrt, online und bar (N1)');
  {
    const so = funktion(HTML, 'submitOrder') || '';
    const sperre = so.indexOf('zahlungGesperrt()');
    ok('H1 submitOrder prüft die Sperre, bevor irgendein Bestellweg startet',
      sperre > 0 && sperre < so.indexOf('checkoutBusy = true') && sperre < so.indexOf("if (pay === 'sumup')") && sperre < so.indexOf('barAbschicken('));
    ok('H2 gesperrt: Prüfzustand zeigen statt bestellen', /if \(zahlungGesperrt\(\)\) \{[^}]*zahlungPruefungZeigen\(\);[^}]*return;/.test(so));
    const ucs = funktion(HTML, 'updateCheckoutSummary') || '';
    // Gesperrt, aber antippbar (aria-disabled): ein Tipp zeigt den Prüfzustand (Brief Punkt 2)
    ok('H3 Bestellknopf im Prüfzustand gesperrt, aber antippbar (updateCheckoutSummary, aria-disabled)',
      /const zahlGesperrt = zahlungGesperrt\(\)/.test(ucs) && /zahlGesperrt\) submitBtn\.setAttribute\('aria-disabled', 'true'\)/.test(ucs));
    ok('H4 Apple Pay und Google Pay im Prüfzustand gesperrt',
      /zahlungGesperrt\(\)/.test(funktion(HTML, 'applePayKaufen') || '') && /zahlungGesperrt\(\)/.test(funktion(HTML, 'googlePayKaufen') || ''));
    const box = funktion(HTML, 'zahlungPruefBoxSync') || '';
    ok('H5 Prüfzustand: Text co.pay_checking_live und Knopf co.pay_check_now (zahlungJetztPruefen)',
      /t\('co\.pay_checking_live'\)/.test(box) && /t\('co\.pay_check_now'\)/.test(box) && /zahlungJetztPruefen\(this\)/.test(box));
    ok('H6 Prüfzustand-Knopf mindestens 44 px hoch', /\.zahl-pruef \.btn\s*\{[^}]*min-height:\s*44px/.test(HTML));
    ok('H7 Hintergrund-Prüfung bei online und wenn die Seite wieder sichtbar wird',
      /addEventListener\('online',[^\n]*zahlungPruefungAnstossen|addEventListener\('online', zahlungPruefungAnstossen\)/.test(HTML)
      && /addEventListener\('visibilitychange',[\s\S]{0,120}zahlungPruefungAnstossen/.test(HTML));
    const rc = /renderCart = function \(\) \{[\s\S]*?\};/.exec(HTML);
    ok('H8 Prüfzustand übersteht jeden Neuaufbau des Warenkorbs', !!rc && /zahlungPruefBoxSync\(\)/.test(rc[0]));
    const vs = funktion(HTML, 'kasseVorgangStornieren') || '';
    ok('H9 Widget-Rückzieher löscht gnc_pending_v1 nicht mehr sofort', /vorgangStornieren\(/.test(vs) && !/removeItem/.test(vs));
    const wvv = funktion(HTML, 'walletVorgangVerwerfen') || '';
    ok('H10 Wallet-Abbruch löscht gnc_pending_v1 nicht mehr sofort', !/removeItem/.test(wvv));
  }

  /* ======================================================================
     I  Burger-Pass und Gutschein-Shop
     ====================================================================== */
  abschnitt('I  Burger-Pass und Gutschein-Shop (D1)');
  {
    const pk = funktion(HTML, 'passKaufen') || '';
    ok('I1 Burger-Pass: vorheriger_bezahlt schließt über den Rückkehr-Weg ab (pay.prev_paid)',
      /'vorheriger_bezahlt'[\s\S]{0,160}passRueckkehr\(true, t\('pay\.prev_paid'\)\)/.test(pk));
    ok('I2 Burger-Pass: vorheriger_unklar zeigt Hinweis mit „Status prüfen“', /'vorheriger_unklar'[\s\S]{0,120}passPruefHinweis\(\)/.test(pk)
      && /t\('co\.pay_check_now'\)/.test(funktion(HTML, 'passPruefHinweis') || ''));
    const pr = funktion(HTML, 'passRueckkehr') || '';
    ok('I3 Burger-Pass-Rückzieher: Zwischenspeicher erst nach cancelled: true löschen', /action: 'abbrechen'[\s\S]{0,400}cancelled === true/.test(pr) && !/abbrechen[^\n]*\n[^\n]*\n\s*weg\(\);/.test(pr));
    ok('I4 Gutschein: vorheriger_bezahlt und vorheriger_unklar führen zur Rückkehr-Ansicht', /'vorheriger_bezahlt'/.test(GS) && /'vorheriger_unklar'/.test(GS) && /payment=return/.test(GS));
    ok('I5 Gutschein: bezahlter Vorkauf mit Hinweis pay.prev_paid', /T\('pay\.prev_paid'/.test(GS));
    ok('I6 Gutschein-Rückzieher: offenen Kauf erst nach cancelled: true vergessen', /cancelOnly: true[\s\S]{0,400}cancelled === true[\s\S]{0,120}weg\(PENDING_KEY, localStorage\)/.test(GS));
    ok('I7 Gutschein: Zeitlimit mit eigener Meldung (co.net_timeout)', /T\('co\.net_timeout'/.test(GS));
  }

  /* ======================================================================
     J  Texte
     ====================================================================== */
  abschnitt('J  Neue Texte in allen acht Sprachen');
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
    const NEU = ['co.pay_check_now', 'co.pay_paid_before', 'co.pay_unavailable', 'co.net_timeout', 'pay.prev_paid', 'co.pay_switch_cash', 'co.pay_or_call',
      'co.pay_checking_live', 'co.pay_old_unclear', 'co.pay_contact', 'co.pay_unknown'];
    const fehlt = [], strich = [];
    for (const l of Object.values(SPRACHEN)) {
      for (const k of NEU) {
        const v = I[l] && I[l][k];
        if (!v || !String(v).trim()) fehlt.push(l + ':' + k);
        else if (/[–—]/.test(v)) strich.push(l + ':' + k);
      }
    }
    ok('J1 alle neuen Schlüssel in allen acht Sprachen', fehlt.length === 0, fehlt);
    ok('J2 kein Gedankenstrich in den neuen Texten', strich.length === 0, strich);
    const de = I.de || {};
    ok('J3 deutsche Texte wie vorgegeben',
      de['co.pay_check_now'] === 'Status prüfen'
      && de['co.pay_paid_before'] === 'Deine vorherige Zahlung ist angekommen. Wir schließen diese Bestellung ab.'
      && de['co.pay_unavailable'] === 'Online-Zahlung gerade nicht möglich'
      && de['co.net_timeout'] === 'Die Verbindung ist gerade zu langsam. Versuch es gleich noch einmal.'
      && de['pay.prev_paid'] === 'Dein vorheriger Kauf ist bezahlt. Du bekommst ihn gleich per E-Mail.'
      && de['co.pay_checking_live'] === 'Wir prüfen gerade, ob deine Zahlung angekommen ist. Das dauert meist nur Sekunden.'
      && de['co.pay_old_unclear'] === 'Deine Zahlung vom {datum} ist noch ungeklärt. Ruf uns kurz an, bevor du neu bestellst.');
    ok('J6 co.pay_unknown: deutscher Text wie freigegeben',
      de['co.pay_unknown'] === 'Wir finden diese Zahlung auf diesem Gerät nicht. Hast du schon bezahlt, kommt die Bestätigung per E-Mail. Bitte zahl nicht noch einmal.', de['co.pay_unknown']);
    const ohneDatum = Object.values(SPRACHEN).filter((l) => !/\{datum\}/.test((I[l] || {})['co.pay_old_unclear'] || ''));
    ok('J5 co.pay_old_unclear enthält in allen acht Sprachen den Platzhalter {datum}', ohneDatum.length === 0, ohneDatum);
    // Jeder in den neuen Funktionen benutzte Schlüssel existiert auf Deutsch
    const quellen = ['zahlungFehlerBox', 'zahlungPruefBoxSync', 'zahlungAltSync', 'zahlungKontaktHtml', 'zahlungRueckkehrPruefen', 'zahlungLaeuftHinweis', 'kasseWidgetRueckfall', 'passKaufen', 'passPruefHinweis', 'submitOrder']
      .map((n) => funktion(HTML, n) || '').join('\n');
    const benutzt = [...new Set([...quellen.matchAll(/\bt\('([a-z0-9_.]+)'\)/g)].map((m) => m[1]))];
    const unbekannt = benutzt.filter((k) => !de[k]);
    ok('J4 alle benutzten Schlüssel existieren (' + benutzt.length + ')', unbekannt.length === 0, unbekannt);
  }

  /* ======================================================================
     K  Nachbesserung: Sperre mit Ausweg (Prüfbericht Important 1, Minor 3 und 4)
     ====================================================================== */
  abschnitt('K  Sperre mit Ausweg: 404, 24-Stunden-Grenze, Kontakt, Fokus');
  const STD = 3600000;
  const JETZT0 = 1765000000000;   // Startzeit der falschen Uhr
  const ohneStatus = (url) => (/sumup-status/.test(url)
    ? Promise.resolve(antwort(502, { error: 'SumUp request failed' }))
    : Promise.resolve(antwort(200, { ok: true, cancelled: false, bezahlt: false, unklar: true })));
  if (!teile(HTML, D_TEILE).fehlt.length) {
    // SumUp kennt die Kasse nicht: sumup-status reicht 404 durch (sumup-status.js:66-68)
    const w = rueckkehrWelt({ suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-K1') },
      netz: (url) => (/sumup-status/.test(url)
        ? Promise.resolve(antwort(404, { error: 'SumUp returned error', status: 404, body: null }))
        : Promise.resolve(antwort(200, {}))) });
    await w.ctx.handlePaymentReturn();
    await ruhe(); await w.uhr.vor(300);
    ok('K1 sumup-status 404 (Kasse unbekannt): nicht bezahlt, Sperre weg, Vorgang gelöscht, Hinweis „nicht abgeschlossen“',
      !w.ctx.__sperre() && !w.ls.getItem('gnc_pending_v1') && w.log.some((l) => l[0] === 'notice' && l[1] === 'co.pay_not_completed')
      && w.uhr.intervalle().length === 0, { sperre: w.ctx.__sperre(), pending: w.ls.getItem('gnc_pending_v1') });

    // 404 ohne Antwort der Function (Route fehlt, Text statt JSON): weiter ungeklärt
    const w2 = rueckkehrWelt({ suche: '?payment=return', speicher: { gnc_pending_v1: P('GNC-K2') },
      netz: (url) => (/sumup-status/.test(url) ? Promise.resolve(new Response('Not Found', { status: 404 })) : Promise.resolve(antwort(200, {}))) });
    await w2.ctx.handlePaymentReturn();
    await ruhe();
    ok('K2 404 ohne JSON der Function: weiter ungeklärt (Sperre bleibt, Vorgang bleibt)',
      w2.ctx.__sperre() && !!w2.ctx.__zustand() && w2.ctx.__zustand().ungeklaert && !!w2.ls.getItem('gnc_pending_v1'));
    const p3 = JSON.parse(w2.ls.getItem('gnc_pending_v1') || '{}');
    ok('K3 alter Eintrag ohne Zeitstempel: beim ersten Laden seit = jetzt', p3.seit === JETZT0, p3.seit);

    // Vorgang 25 h alt, Stand weiter unklar: Bestellen frei, Hinweis, Vorgang bleibt
    const w4 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K4', { seit: JETZT0 - 25 * STD }) }, netz: ohneStatus });
    const l4 = w4.ctx.handlePaymentReturn();
    const waehrend = w4.ctx.__sperre();   // Sperre gilt vor dem ersten await
    await l4; await ruhe(); await w4.uhr.vor(500);
    const a4 = w4.ctx.__alt();
    ok('K4 Vorgang 25 h alt und weiter unklar: Bestellen frei, Hinweis gesetzt, Vorgang bleibt, kein Takt',
      !w4.ctx.__sperre() && !!a4 && a4.ref === 'GNC-K4' && a4.seit === JETZT0 - 25 * STD && !!w4.ls.getItem('gnc_pending_v1')
      && w4.uhr.intervalle().length === 0, { sperre: w4.ctx.__sperre(), alt: a4, takt: w4.uhr.intervalle() });
    ok('K5 alter Vorgang: gesperrt nur, solange die Prüfung läuft; keine Warte-Ebene, Warenkorb bleibt zu',
      waehrend === true && !w4.hat('ebene') && !w4.hat('korbAuf') && !w4.hat('wieder') && !w4.hat('altZeigen'), { waehrend, log: w4.log });

    // 23 h alt: Prüfzustand wie bisher
    const w6 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K6', { seit: JETZT0 - 23 * STD }) }, netz: ohneStatus });
    await w6.ctx.handlePaymentReturn();
    await ruhe();
    ok('K6 Vorgang 23 h alt und unklar: Prüfzustand wie bisher (gesperrt, kein Hinweis)',
      w6.ctx.__sperre() && !!w6.ctx.__zustand() && w6.ctx.__zustand().ungeklaert && !w6.ctx.__alt());

    // 25 h alt, jetzt doch PAID: abschließen, Hinweis weg
    const w7 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K7', { seit: JETZT0 - 25 * STD }) },
      netz: (url) => Promise.resolve(antwort(200, /sumup-status/.test(url) ? { status: 'PAID' } : {})) });
    w7.ctx.ZAHLUNG_ALT = { ref: 'GNC-K7', seit: JETZT0 - 25 * STD };
    await w7.ctx.handlePaymentReturn();
    await ruhe(); await w7.uhr.vor(500);
    ok('K7 alter Vorgang doch bezahlt: Bestellung abgeschlossen, Hinweis weg', w7.zahl('erfolg') === 1 && !w7.ctx.__alt() && !w7.ls.getItem('gnc_pending_v1'));

    // 25 h alt, EXPIRED: still löschen, kein Umbau
    const w8 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K8', { seit: JETZT0 - 25 * STD }) },
      netz: (url) => Promise.resolve(antwort(200, /sumup-status/.test(url) ? { status: 'EXPIRED' } : {})) });
    await w8.ctx.handlePaymentReturn();
    await ruhe(); await w8.uhr.vor(500);
    ok('K8 alter Vorgang abgelaufen: still gelöscht, kein Hinweis, Warenkorb bleibt zu',
      !w8.ls.getItem('gnc_pending_v1') && !w8.hat('notice') && !w8.hat('korbAuf') && !w8.ctx.__alt() && !w8.ctx.__sperre());

    // Server meldet vorheriger_unklar (zahlungUnklarZeigen): alt → Hinweis statt Sperre, frisch → Prüfzustand
    const w9 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K9', { seit: JETZT0 - 30 * STD }) }, netz: ohneStatus });
    w9.ctx.zahlungUnklarZeigen();
    await ruhe();
    ok('K9 vorheriger_unklar bei altem Vorgang: Hinweis statt Sperre', !w9.ctx.__sperre() && w9.hat('altZeigen') && !w9.hat('pruefZeigen')
      && !!w9.ctx.__alt() && w9.ctx.__alt().ref === 'GNC-K9');
    const w10 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K10', { seit: JETZT0 - STD }) }, netz: ohneStatus });
    w10.ctx.zahlungUnklarZeigen();
    await ruhe();
    ok('K10 vorheriger_unklar bei frischem Vorgang: Prüfzustand wie bisher', w10.ctx.__sperre() && w10.hat('pruefZeigen') && !w10.hat('altZeigen'));
    const w11 = rueckkehrWelt({ suche: '', speicher: { gnc_pending_v1: P('GNC-K11') }, netz: ohneStatus });
    w11.ctx.zahlungUnklarZeigen();
    ok('K11 zahlungUnklarZeigen setzt fehlenden Zeitstempel', JSON.parse(w11.ls.getItem('gnc_pending_v1')).seit === JETZT0);
  } else ok('K1 Bausteine für Zeitstempel und 24-Stunden-Grenze gefunden', false, teile(HTML, D_TEILE).fehlt);
  {
    // Jeder neue Vorgang trägt einen Zeitstempel
    const quelle = (funktion(HTML, 'submitOrder') || '') + '\n' + (funktion(HTML, 'kasseWidgetRueckfall') || '');
    const schreib = [...quelle.matchAll(/localStorage\.setItem\(PENDING_STORE_KEY, JSON\.stringify\(\{([\s\S]*?)\}\)\)/g)]
      .map((m) => m[1]).filter((b) => !/isTest: true/.test(b));
    ok('K12 jeder neue Vorgang in gnc_pending_v1 trägt einen Zeitstempel (seit: Date.now())',
      schreib.length === 5 && schreib.every((b) => /\bseit: Date\.now\(\)/.test(b)), schreib.length);
    const hpr = funktion(HTML, 'zahlungRueckkehrPruefen') || '';
    const unk = /if \(verdict === 'unknown'\) \{([\s\S]*?)\n  \}/.exec(hpr);
    ok('K13 Prüfzustand nach der Rückkehr: Fokus auf den Hinweis (openCart mit fokus)', !!unk && /openCart\(\{ fokus: 'zahlPruef' \}\)/.test(unk[1]));
  }
  /* Z6: Rückkehr-Adresse, aber kein gespeicherter Vorgang (zurückgeblättert
     nach dem Bezahlen, Bank-App öffnet einen anderen Browser). Früher hieß es
     sofort „nicht abgeschlossen, versuch es noch einmal“. */
  if (!teile(HTML, D_TEILE).fehlt.length) {
    const MEHR = ['var ZAHLUNG_UNBEKANNT', 'rueckkehrOhneVorgang', 'var ACTIVE_ORDER_KEY', 'getActiveOrder', 'wkBestellungAus'];
    const aktiv = (ref, vorStd) => ({ gnc_active_order_v1: JSON.stringify({ ref, k: 'abc123', mode: 'delivery', at: JETZT0 - (vorStd || 0) * STD, nr: 17 }) });
    const lauf = async (suche, sp, cart) => {
      const w = rueckkehrWelt({ suche, speicher: sp, cart, mehr: MEHR, netz: () => Promise.resolve(antwort(200, {})) });
      await w.ctx.handlePaymentReturn();
      await ruhe(); await w.uhr.vor(500);
      return w;
    };
    const auf = (w) => w.log.filter((l) => l[0] === 'korbAuf').map((l) => (l[1] && l[1].fokus) || '');
    const stumm = (w) => !w.hat('notice') && !w.hat('ebene') && !w.hat('mail') && !w.hat('erfolg') && !w.anfragen.length && !w.ctx.__sperre();

    let w = await lauf('?payment=return&ref=GNC-Z1', aktiv('GNC-Z1', 1), {});
    const b = w.ctx.lastCompletedOrder || {};
    ok('Z1 Bestellung auf dem Gerät bekannt: Bestätigung statt „nicht abgeschlossen“, keine zweite Mail',
      w.ctx.checkoutStep === 'success' && b.reference === 'GNC-Z1' && b.abholnr === 17 && b.statusUrl === '/s/GNC-Z1?k=abc123' && auf(w).length === 1 && stumm(w) && w.hat('url') && !w.ctx.__unbekannt(), { log: w.log, schritt: w.ctx.checkoutStep });
    w = await lauf('?payment=return&ref=GNC-Z2', aktiv('GNC-Z2', 1), { neu: { qty: 2 } });
    ok('Z2 bekannt, aber schon ein neuer Warenkorb: Korb und Schritt bleiben, nichts springt auf',
      w.ctx.checkoutStep === 'cart' && w.ctx.cart.neu.qty === 2 && !auf(w).length && stumm(w) && w.hat('url'), w.log);
    for (const [name, suche, sp] of [
      ['Z3 kein Vorgang, keine Bestellung', '?payment=return&ref=GNC-Z3', {}],
      ['Z4 andere Bestellung auf dem Gerät', '?payment=return&ref=GNC-Z4', aktiv('GNC-ANDERE', 1)],
      ['Z5 Bestellung älter als 12 Stunden', '?payment=return&ref=GNC-Z5', aktiv('GNC-Z5', 13)],
      ['Z6 Rückkehr ohne Referenz', '?payment=return', aktiv('GNC-Z6', 1)],
    ]) {
      w = await lauf(suche, sp);
      ok(name + ': neutraler Hinweis, Korb bleibt, Bestellen frei',
        w.ctx.__unbekannt() === true && w.ctx.checkoutStep === 'cart' && w.ctx.cart.a.qty === 1 && auf(w).join() === 'zahlUnbekannt' && stumm(w) && w.hat('url'), { log: w.log, unbekannt: w.ctx.__unbekannt() });
    }
    w = await lauf('', aktiv('GNC-Z7', 1));
    ok('Z7 normaler Seitenaufruf: nichts passiert', !w.ctx.__unbekannt() && w.ctx.checkoutStep === 'cart' && !auf(w).length && stumm(w), w.log);
    ok('Z8 Hinweis verschwindet beim Schließen des Warenkorbs', /ZAHLUNG_UNBEKANNT = false/.test(funktion(HTML, 'closeCart') || ''));
  }
  {
    // Prüfbox und Hinweis „alter Vorgang“ wirklich bauen
    const namen = ['var ZAHLUNG_PRUEFUNG', 'var ZAHLUNG_ALT', 'zahlungPruefBoxSync', 'zahlungAltSync', 'zahlungKontaktHtml', 'zahlungDatum',
      'var ZAHLUNG_UNBEKANNT', 'zahlungUnbekanntSync'];
    const { code, fehlt } = teile(HTML, namen);
    ok('K14 Bausteine für Prüfbox und Hinweis gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const dom = miniDom();
      const body = dom.mit('cartBody');
      const footer = dom.mit('cartFooter');
      dom.mit('coFormWarn', footer);
      const minWarn = dom.mit('coMinWarn', footer);
      dom.mit('summe', footer);
      const knopf = dom.mit('coSubmit', footer);
      const ls = speicher({});
      const ctx = {
        document: dom.document, localStorage: ls, PENDING_STORE_KEY: 'gnc_pending_v1', JSON, Date, String,
        t: (k) => (k === 'co.pay_old_unclear' ? 'Zahlung vom {datum} offen' : '[' + k + ']'),
        escG: (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
        updateCheckoutSummary: () => {}, LANG_LOCALES: { de: 'de-DE', en: 'en-GB' }, currentLang: 'de',
      };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      ctx.ZAHLUNG_PRUEFUNG = { ref: 'GNC-K14', ungeklaert: true, takt: 0, bis: 0 };
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      const box = dom.document.getElementById('zahlPruef');
      const h = box ? box.innerHTML : '';
      ok('K15 Prüfbox: eigener Text co.pay_checking_live, Knopf „Status prüfen“, Telefon und E-Mail',
        /\[co\.pay_checking_live\]/.test(h) && !/\[co\.pay_checking\]/.test(h) && /zahlungJetztPruefen\(this\)/.test(h)
        && /href="tel:\+4915118540604"/.test(h) && /href="mailto:info@grillnchill-foodtruck\.de"/.test(h), h);
      ok('K16 Telefon und E-Mail als Mini-Knöpfe (Pille mit Rand, mini-btn)', (h.match(/<a class="mini-btn"/g) || []).length === 2, h);
      ok('K17 Prüfbox ganz oben im Warenkorb, kein Hinweis „alter Vorgang“ im Prüfzustand',
        body.firstChild === box && !dom.document.getElementById('zahlAlt'));

      const seit = Date.UTC(2026, 11, 6, 12);
      ls.setItem('gnc_pending_v1', JSON.stringify({ reference: 'GNC-K14', checkoutId: 'ck-K14', seit }));
      ctx.ZAHLUNG_PRUEFUNG = null;
      ctx.ZAHLUNG_ALT = { ref: 'GNC-K14', seit };
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      let alt = dom.document.getElementById('zahlAlt');
      const ah = alt ? alt.innerHTML : '';
      ok('K18 alter Vorgang: Prüfbox weg, Hinweis mit Datum 06.12.2026, Telefon und E-Mail',
        !dom.document.getElementById('zahlPruef') && /Zahlung vom 06\.12\.2026 offen/.test(ah)
        && /href="tel:\+4915118540604"/.test(ah) && /href="mailto:info@grillnchill-foodtruck\.de"/.test(ah), ah);
      const pos = (e) => footer.kinder.indexOf(e);
      ok('K19 Hinweis über dem Bestellknopf (nach coMinWarn, vor Summe und Knopf)',
        !!alt && alt.parentNode === footer && pos(alt) === pos(minWarn) + 1 && pos(alt) < pos(knopf), footer.kinder.map((k) => k.id));
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      ok('K20 erneuter Abgleich: Hinweis steht nur einmal da', footer.kinder.filter((k) => k.id === 'zahlAlt').length === 1);
      // Zahlung auf diesem Gerät unbekannt (Z6)
      ctx.ZAHLUNG_UNBEKANNT = true;
      vm.runInContext('zahlungPruefBoxSync(); zahlungPruefBoxSync()', ctx);
      const un = dom.document.getElementById('zahlUnbekannt'), uh = un ? un.innerHTML : '';
      ok('Z9 Hinweis einmal ganz oben im Warenkorb, mit Telefon und E-Mail als Mini-Knöpfe',
        body.firstChild === un && body.kinder.filter((k) => k.id === 'zahlUnbekannt').length === 1 && /\[co\.pay_unknown\]/.test(uh)
        && /href="tel:\+4915118540604"/.test(uh) && (uh.match(/<a class="mini-btn"/g) || []).length === 2, uh);
      ctx.ZAHLUNG_PRUEFUNG = { ref: 'GNC-K14', ungeklaert: true, takt: 0, bis: 0 };
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      ok('Z10 im Prüfzustand gilt nur dessen Hinweis', !dom.document.getElementById('zahlUnbekannt') && !!dom.document.getElementById('zahlPruef'));
      ctx.ZAHLUNG_PRUEFUNG = null; ctx.ZAHLUNG_UNBEKANNT = false;
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      ok('Z11 ohne Zustand kein Hinweis', !dom.document.getElementById('zahlUnbekannt'));
      alt = dom.document.getElementById('zahlAlt');
      alt.remove();
      ctx.currentLang = 'en';
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      alt = dom.document.getElementById('zahlAlt');
      ok('K21 Datum in der Sprache des Kunden (en: 06/12/2026)', !!alt && /Zahlung vom 06\/12\/2026 offen/.test(alt.innerHTML), alt && alt.innerHTML);
      ls.removeItem('gnc_pending_v1');
      vm.runInContext('zahlungPruefBoxSync()', ctx);
      ok('K22 Vorgang erledigt: Hinweis verschwindet', !dom.document.getElementById('zahlAlt') && ctx.ZAHLUNG_ALT === null);
    }
  }
  {
    // Fokus: openCart setzt den Fokus 320 ms später; im Prüfzustand auf den Hinweis
    const { code, fehlt } = teile(HTML, ['openCart', 'zahlungPruefungZeigen']);
    ok('K23 openCart und zahlungPruefungZeigen gefunden', !fehlt.length, fehlt);
    if (!fehlt.length) {
      const uhr = falscheUhr();
      const dom = miniDom();
      const drawer = dom.mit('cartDrawer');
      dom.mit('cartOverlay');
      const body = dom.mit('cartBody', drawer);
      dom.schliessen = { focus() { dom.fokus = 'schliessen'; } };
      const ctx = {
        document: dom.document, setTimeout: uhr.setTimeout, clearTimeout: uhr.clearTimeout,
        checkoutStep: 'details', cartItemCount: () => 1, lastCompletedOrder: null,
        renderCart: () => { if (!dom.document.getElementById('zahlPruef')) dom.mit('zahlPruef', body); },
        kontoAuffrischen() {}, kasseEinsetzen() {}, lockBodyScroll() {}, window: {}, zahlungPruefBoxSync() {},
      };
      vm.createContext(ctx);
      vm.runInContext(code, ctx);
      ctx.zahlungPruefungZeigen();
      await uhr.vor(400);
      ok('K24 Prüfzustand bei geschlossenem Warenkorb: Fokus bleibt nach dem Öffnen auf dem Hinweis, nicht auf „Schließen“',
        !!dom.fokus && dom.fokus.id === 'zahlPruef', dom.fokus && (dom.fokus.id || dom.fokus));
      dom.fokus = null;
      drawer.classList.remove('open');
      ctx.openCart();
      await uhr.vor(400);
      ok('K25 openCart() ohne Ziel: Fokus wie bisher auf „Schließen“', dom.fokus === 'schliessen', dom.fokus);
    }
  }

  console.log('\n' + gruen + ' von ' + gesamt + ' grün');
  process.exit(gruen === gesamt ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
