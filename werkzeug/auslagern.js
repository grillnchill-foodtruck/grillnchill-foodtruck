/**
 * werkzeug/auslagern.js
 * ----------------------------------------------------------------------------
 * Fassung der öffentlichen Seiten, wie Netlify sie ausliefert. Aufgerufen von
 * werkzeug/seiten-bauen.js mit --auslagern (Build-Befehl in netlify.toml).
 *
 * Warum: index.html trug rund 660 KB Skript und 240 KB CSS inline, zusammen
 * 1,08 MB HTML. Das HTML hat max-age=0, also lud jede Textänderung alles neu,
 * und nichts davon ließ sich getrennt cachen.
 *
 * Was passiert, je Seite:
 *   1. Inline-<style> und ausführbare Inline-<script> ab SCHWELLE Byte wandern
 *      in /gebaut/<stamm>-<nr>.<hash>.css|js. Der Hash im Namen ändert sich mit
 *      dem Inhalt, darum darf der Browser die Dateien ein Jahr behalten
 *      (Cache-Control immutable, Regel in _headers). Gleicher Inhalt = gleiche Datei
 *      (Startseite und /tr/ teilen sich alles).
 *      Ein <script> wird zu <script src> an derselben Stelle, ohne defer: Es
 *      läuft also genau dann wie vorher, in derselben Reihenfolge. Ein <style>
 *      wird zu <link rel="stylesheet"> an derselben Stelle (gleiche Kaskade).
 *      Kleine Blöcke (Sprache vorab, Loader, Schriften) bleiben inline: Sie
 *      müssen vor allem anderen laufen und kosten kaum Bytes.
 *   2. HTML-Kommentare raus, Einrückung am Zeilenanfang raus, Leerzeilen raus.
 *      Nur außerhalb von <script>, <style>, <pre> und <textarea>. In Tags
 *      selbst steht kein Zeilenumbruch (geprüft), also bleibt jeder
 *      Attributwert gleich. Ein Zeilenumbruch bleibt stehen, damit zwischen
 *      Inline-Elementen das Leerzeichen erhalten bleibt.
 *   3. JSON-LD ohne Einrückung (JSON.parse/stringify, jedes < als Unicode-
 *      Escape, damit nie </script> im Block steht).
 *
 * Der Quelltext bleibt unverändert: index.html behält Skript und CSS inline,
 * weil viele Prüfskripte (werkzeug/*-test.js) und seiten-bauen.js selbst Code
 * daraus lesen und parallele Branches dort ändern. Nur die ausgelieferte Datei
 * ist schlank.
 *
 * Lokal ansehen, ohne index.html anzufassen:
 *   node werkzeug/seiten-bauen.js --auslagern=.ausgelagert
 *   AUSGELAGERT=.ausgelagert node werkzeug/vorschau-server.js
 * ----------------------------------------------------------------------------
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHWELLE = 4096;          // Byte Inhalt, ab dem ein Block ausgelagert wird
const ORDNER = 'gebaut';        // /gebaut/… (_headers: Cache-Control immutable)

const B = (s) => Buffer.byteLength(s, 'utf8');
const hash10 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 10);

// Stamm des Dateinamens: index.html und tr/index.html -> start, sonst Seitenname
function stammVon(seite) {
  if (/(^|\/)index\.html$/.test(seite)) return 'start';
  return path.basename(seite, '.html').replace(/[^a-z0-9-]/gi, '-');
}

// Ausführbares Inline-Skript? Ohne src, ohne Datentyp wie application/ld+json.
// type="module" bleibt inline (anderes Ladeverhalten), ebenso nomodule.
function ausfuehrbar(attr) {
  if (/\ssrc\s*=/i.test(attr)) return false;
  if (/\s(nomodule|async|defer)\b/i.test(attr)) return false;
  const typ = (/\stype\s*=\s*["']?([^"'\s>]+)/i.exec(attr) || [])[1];
  return !typ || /^(text\/javascript|application\/javascript)$/i.test(typ);
}

/* ---- 1. Blöcke auslagern --------------------------------------------------- */
function bloeckeAuslagern(html, seite, dateien) {
  const stamm = stammVon(seite);
  const nr = { css: 0, js: 0 };
  const liste = [];
  // Kommentare zuerst erkennen wie der Browser: Ein <script> in einem
  // Kommentar ist keiner und bleibt, wie er ist.
  const ersetzt = html.replace(/<!--[\s\S]*?-->|<(script|style)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi, (ganz, tag, attr, inhalt) => {
    if (!tag) return ganz;
    attr = attr || '';
    const istCss = tag.toLowerCase() === 'style';
    if (istCss ? /\S/.test(attr.replace(/\smedia\s*=\s*("[^"]*"|'[^']*')/i, '')) : !ausfuehrbar(attr)) return ganz;
    if (B(inhalt) < SCHWELLE) return ganz;
    const ext = istCss ? 'css' : 'js';
    nr[ext]++;
    const h = hash10(inhalt);
    let name = dateien.nachHash.get(h + '.' + ext);
    if (!name) {
      name = '/' + ORDNER + '/' + stamm + '-' + nr[ext] + '.' + h + '.' + ext;
      dateien.nachHash.set(h + '.' + ext, name);
      dateien.inhalt.set(name, inhalt);
    }
    liste.push({ name, bytes: B(inhalt) });
    if (istCss) {
      const media = (/\s(media\s*=\s*("[^"]*"|'[^']*'))/i.exec(attr) || [])[1];
      return '<link rel="stylesheet" href="' + name + '"' + (media ? ' ' + media : '') + '>';
    }
    // Übrige Attribute (id, data-*) bleiben am Element
    const rest = attr.replace(/\stype\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, '');
    return '<script src="' + name + '"' + rest + '></script>';
  });
  return { html: ersetzt, liste };
}

/* ---- 2. Leerraum und Kommentare -------------------------------------------- */
function verdichten(html) {
  const sicher = [];
  const platz = (m) => { sicher.push(m); return '\u0000' + (sicher.length - 1) + '\u0000'; };
  if (html.includes('\u0000')) throw new Error('auslagern: unerwartetes Nullzeichen im HTML');
  // Was zuerst kommt, gilt: Kommentar (fällt weg, außer bedingte) oder
  // geschützter Block (bleibt Byte für Byte)
  let s = html.replace(/<!--[\s\S]*?-->|<(script|style|pre|textarea)(\s[^>]*)?>[\s\S]*?<\/\1>/gi,
    (m, tag) => (tag ? platz(m) : m.startsWith('<!--[') ? platz(m) : ''));
  s = s
    .replace(/[ \t]+\n/g, '\n')                      // Leerraum am Zeilenende
    .replace(/\n[ \t]+/g, '\n')                      // Einrückung
    .replace(/\n{2,}/g, '\n');                       // Leerzeilen
  return s.replace(/\u0000(\d+)\u0000/g, (m, i) => sicher[Number(i)]);
}

/* ---- 3. JSON-LD kompakt ---------------------------------------------------- */
function jsonLdKompakt(html, seite) {
  return html.replace(/(<script\s+type=["']application\/ld\+json["']\s*>)([\s\S]*?)(<\/script>)/gi, (m, a, inhalt, e) => {
    let daten;
    try { daten = JSON.parse(inhalt); } catch (err) { throw new Error('auslagern: JSON-LD in ' + seite + ' ist kein gültiges JSON (' + err.message + ')'); }
    return a + JSON.stringify(daten).replace(/</g, '\\u003c') + e;
  });
}

/**
 * Seiten für die Auslieferung bauen.
 *   wurzel: Projektordner (Quelle)
 *   ziel:   Ordner für die Ausgabe (= wurzel auf Netlify)
 *   seiten: Pfade relativ zu wurzel, z. B. ['index.html', 'tr/index.html']
 * Gibt je Seite die Größen und ausgelagerten Dateien zurück.
 */
function auslagern({ wurzel, ziel, seiten }) {
  const dateien = { nachHash: new Map(), inhalt: new Map() };
  const bericht = [];
  for (const seite of seiten) {
    const quelle = path.join(wurzel, seite);
    if (!fs.existsSync(quelle)) continue;
    const roh = fs.readFileSync(quelle, 'utf8');
    const a = bloeckeAuslagern(roh, seite, dateien);
    const fertig = jsonLdKompakt(verdichten(a.html), seite);
    const aus = path.join(ziel, seite);
    fs.mkdirSync(path.dirname(aus), { recursive: true });
    fs.writeFileSync(aus, fertig);
    bericht.push({ seite, vorher: B(roh), nachher: B(fertig), ausgelagert: a.liste });
  }
  const ordner = path.join(ziel, ORDNER);
  fs.rmSync(ordner, { recursive: true, force: true });
  fs.mkdirSync(ordner, { recursive: true });
  for (const [name, inhalt] of dateien.inhalt) fs.writeFileSync(path.join(ziel, name), inhalt);
  return { bericht, dateien: [...dateien.inhalt.keys()] };
}

module.exports = { auslagern, bloeckeAuslagern, verdichten, jsonLdKompakt, SCHWELLE, ORDNER };
