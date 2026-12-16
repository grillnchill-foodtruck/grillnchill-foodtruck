#!/usr/bin/env node
/**
 * werkzeug/auslagern-test.js
 * ----------------------------------------------------------------------------
 * Prüft die ausgelieferte Fassung (werkzeug/auslagern.js) gegen den
 * Quelltext:
 *
 *   node werkzeug/auslagern-test.js
 *
 * Baut dazu mit seiten-bauen.js --auslagern=<Temp-Ordner> und vergleicht:
 *  1. Gleicher Code in gleicher Reihenfolge: jedes Skript und jeder Stil der
 *     Quelle steht in der Auslieferung an derselben Stelle, inline oder als
 *     Datei unter /gebaut/ mit identischem Inhalt und gleichen Attributen
 *     (also auch kein neues defer/async).
 *  2. Sonst nur Leerraum und Kommentare anders: Beide Fassungen ergeben nach
 *     Normalisieren (Kommentare raus, Leerraum zu einem Zeichen, JSON-LD
 *     kompakt, Code-Blöcke als Platzhalter) denselben Text.
 *  3. Jede Datei unter /gebaut/ existiert, der Hash im Namen passt zum Inhalt.
 *  4. Kein Inline-Block ab der Schwelle mehr, _headers mit Cache-Regel für
 *     /gebaut/ und ohne 'unsafe-inline' in script-src, jedes Inline-Skript mit
 *     Hash in der Policy.
 *  5. Startseite: Größe des HTML (Grenze GRENZE_START).
 * ----------------------------------------------------------------------------
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { SCHWELLE, ORDNER } = require('./auslagern');

const W = path.join(__dirname, '..');
const GRENZE_START = 120 * 1024;   // Byte; vorher 1.079.932, ausgeliefert rund 109 KB

const ziel = fs.mkdtempSync(path.join(os.tmpdir(), 'gnc-ausgelagert-'));
execFileSync(process.execPath, [path.join(W, 'werkzeug/seiten-bauen.js'), '--auslagern=' + ziel], { stdio: 'inherit' });

let fehler = 0, n = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || !info ? '' : '\n   ' + info)); if (!b) fehler++; };
const lies = (o, f) => fs.readFileSync(path.join(o, f), 'utf8');
const sha = (s, enc) => crypto.createHash('sha256').update(s, 'utf8').digest(enc);

// Attribute eines Tags als sortierte Liste, ohne die, die das Auslagern ändert
function attrListe(attr, ohne) {
  const a = [];
  for (const m of (attr || '').matchAll(/([^\s=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/g)) {
    const k = m[1].toLowerCase();
    if (ohne.includes(k)) continue;
    a.push(k + '=' + (m[2] || '').replace(/^["']|["']$/g, ''));
  }
  return a.sort().join(' ');
}

// Folge aller Skripte und Stile einer Seite, Dateien aus /gebaut/ aufgelöst
function codeFolge(html, ordner) {
  const folge = [];
  const rx = /<!--[\s\S]*?-->|<(script|style)(\s[^>]*)?>([\s\S]*?)<\/\1>|<link(\s[^>]*)>/gi;
  for (const m of html.matchAll(rx)) {
    if (m[0].startsWith('<!--')) continue;
    if (m[4] !== undefined) {   // <link …>
      if (!/\srel=["']?stylesheet/i.test(m[4])) continue;
      const href = (/\shref=["']?([^"'\s>]+)/i.exec(m[4]) || [])[1] || '';
      if (ordner && href.startsWith('/' + ORDNER + '/')) {
        folge.push({ art: 'style', attr: attrListe(m[4], ['rel', 'href']), inhalt: fs.readFileSync(path.join(ordner, href), 'utf8') });
      } else {
        folge.push({ art: 'link', attr: attrListe(m[4], []) });
      }
      continue;
    }
    const tag = m[1].toLowerCase(), attr = m[2] || '', inhalt = m[3];
    if (tag === 'style') { folge.push({ art: 'style', attr: attrListe(attr, []), inhalt }); continue; }
    if (/type=["']?application\/ld\+json/i.test(attr)) { folge.push({ art: 'ld', inhalt: JSON.stringify(JSON.parse(inhalt)) }); continue; }
    const src = (/\ssrc=["']?([^"'\s>]+)/i.exec(attr) || [])[1];
    if (src && ordner && src.startsWith('/' + ORDNER + '/')) {
      folge.push({ art: 'script', attr: attrListe(attr, ['src', 'type']), inhalt: fs.readFileSync(path.join(ordner, src), 'utf8') });
    } else if (src) {
      folge.push({ art: 'extern', attr: attrListe(attr, []) });
    } else {
      folge.push({ art: 'script', attr: attrListe(attr, ['type']), inhalt });
    }
  }
  return folge;
}

// Text ohne Kommentare und Code, Leerraum zu einem Zeichen; Code-Blöcke und
// Stylesheet-Links werden zu einem Platzhalter (verglichen in Punkt 1)
function normal(html) {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style|pre|textarea)(\s[^>]*)?>[\s\S]*?<\/\1>|<link\s[^>]*rel=["']?stylesheet[^>]*>/gi,
      (m, tag) => (m.startsWith('<!--') ? '' : (tag && /^(pre|textarea)$/i.test(tag)) ? m : '\u0001'))
    .replace(/\s+/g, ' ')
    .replace(/ ?\u0001 ?/g, '\u0001');
}

const seiten = ['index.html', 'tr/index.html', 'halal.html', 'liefergebiet.html', 'catering.html', 'firmen.html', 'gutscheine.html', '404.html', 'agb.html'];
const genutzt = new Set();
for (const f of seiten) {
  if (!fs.existsSync(path.join(ziel, f))) { ok(f + ': ausgeliefert', false, 'fehlt in ' + ziel); continue; }
  const q = lies(W, f), a = lies(ziel, f);

  // 1. Code-Folge
  const fq = codeFolge(q, null), fa = codeFolge(a, ziel);
  const abweichung = [];
  for (let i = 0; i < Math.max(fq.length, fa.length); i++) {
    const x = fq[i], y = fa[i];
    if (!x || !y || x.art !== y.art || x.attr !== y.attr || x.inhalt !== y.inhalt) {
      abweichung.push('#' + i + ' ' + (x ? x.art + '[' + x.attr + '] ' + (x.inhalt || '').slice(0, 30) : '–') + ' / ' + (y ? y.art + '[' + y.attr + '] ' + (y.inhalt || '').slice(0, 30) : '–'));
      break;
    }
  }
  ok(f + ': gleicher Code in gleicher Reihenfolge (' + fq.length + ' Blöcke)', abweichung.length === 0, abweichung.join('\n   '));

  // 2. Sonst nur Leerraum und Kommentare
  const nq = normal(q), na = normal(a);
  let stelle = -1;
  for (let i = 0; i < Math.max(nq.length, na.length); i++) if (nq[i] !== na[i]) { stelle = i; break; }
  ok(f + ': Inhalt gleich bis auf Leerraum und Kommentare', stelle < 0,
    stelle < 0 ? '' : 'Quelle: …' + nq.slice(Math.max(0, stelle - 60), stelle + 60) + '…\n   Ausl.:  …' + na.slice(Math.max(0, stelle - 60), stelle + 60) + '…');

  // 3. Dateien unter /gebaut/
  const refs = [...a.matchAll(new RegExp('(?:src|href)="(/' + ORDNER + '/[^"]+)"', 'g'))].map((m) => m[1]);
  const kaputt = refs.filter((r) => {
    genutzt.add(r);
    const p = path.join(ziel, r);
    if (!fs.existsSync(p)) return true;
    const h = (/\.([0-9a-f]{10})\.(js|css)$/.exec(r) || [])[1];
    return h !== sha(fs.readFileSync(p, 'utf8'), 'hex').slice(0, 10);
  });
  ok(f + ': ' + refs.length + ' Dateien unter /' + ORDNER + '/ vorhanden, Hash passt', kaputt.length === 0, kaputt.join(', '));

  // 4. Keine großen Inline-Blöcke mehr
  const gross = [];
  for (const m of a.matchAll(/<(script|style)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    if (/ld\+json/i.test(m[2] || '')) continue;
    if (Buffer.byteLength(m[3]) >= SCHWELLE) gross.push(m[1] + ' ' + Buffer.byteLength(m[3]) + ' B');
  }
  ok(f + ': kein Inline-Block ab ' + SCHWELLE + ' Byte', gross.length === 0, gross.join(', '));
}

const ungenutzt = fs.readdirSync(path.join(ziel, ORDNER)).map((d) => '/' + ORDNER + '/' + d).filter((d) => !genutzt.has(d));
ok('Keine verwaisten Dateien unter /' + ORDNER + '/', ungenutzt.length === 0, ungenutzt.join(', '));

// 4. _headers
const kopf = lies(ziel, '_headers');
const scriptSrc = ((/Content-Security-Policy: (.*)/.exec(kopf) || [])[1] || '').split(';').find((d) => d.trim().startsWith('script-src')) || '';
ok('_headers: script-src ohne unsafe-inline', !!scriptSrc && !/unsafe-inline|unsafe-eval/.test(scriptSrc));
ok('_headers: /' + ORDNER + '/* mit Cache-Control immutable', new RegExp('\\n/' + ORDNER + '/\\*\\n  Cache-Control: public, max-age=31536000, immutable\\n').test(kopf));
const ohneHash = [];
for (const f of seiten) {
  for (const m of lies(ziel, f).matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    if (/\ssrc\s*=|ld\+json/i.test(m[1] || '')) continue;
    if (!scriptSrc.includes("'sha256-" + sha(m[2], 'base64') + "'")) ohneHash.push(f + ': ' + m[2].trim().slice(0, 40));
  }
}
ok('Jedes Inline-Skript der Auslieferung mit Hash in der Policy', ohneHash.length === 0, ohneHash.join('\n   '));

// 5. Größe der Startseite
const groesse = fs.statSync(path.join(ziel, 'index.html')).size;
const vorher = fs.statSync(path.join(W, 'index.html')).size;
ok('Startseite: ' + groesse.toLocaleString('de-DE') + ' Byte statt ' + vorher.toLocaleString('de-DE') + ' (Grenze ' + GRENZE_START.toLocaleString('de-DE') + ')', groesse <= GRENZE_START);

fs.rmSync(ziel, { recursive: true, force: true });
console.log('\n' + (n - fehler) + ' von ' + n + (fehler ? ' – ' + fehler + ' FEHLER' : ' grün'));
process.exit(fehler ? 1 : 0);
