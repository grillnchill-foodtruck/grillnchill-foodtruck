/* Zehn Bewegungs-Details (28.12.2026): Schalter, Menüs aus dem Auslöser, Gummiband,
   Überlappen, Startgrößen, Aufdecken, Staffeln, Auslaufen, kein Nachfedern, schneller zu als auf.
   Aufruf: node werkzeug/feinheiten-test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ohne = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
let gut = 0; let schlecht = 0;
function ok(name, wahr, mehr) { if (wahr) gut++; else { schlecht++; console.log('FEHLER ' + name + (mehr ? ': ' + mehr : '')); } }

const H = lies('index.html');
const STIL = ohne([...H.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n'));
const CSS = ohne(lies('feinschliff.css'));
const JS = lies('feinschliff.js');
const KOPF = lies('seitenkopf.js');
const I18N = lies('i18n.js');
const SEITEN = ['index', 'catering', 'firmen', 'halal', 'liefergebiet', 'gutscheine', 'status', 'agb', 'angebot', '404'].map((s) => s + '.html');

/* 1. Schalter */
const k = /scale\(calc\(1 \+ ([\d.]+) \* var\(--weg\) \* \(1 - var\(--weg\)\)\), calc\(1 - ([\d.]+) \* var\(--weg\) \* \(1 - var\(--weg\)\)\)\)/.exec(CSS);
ok('Schalter: Streckung hängt am Weg', !!k);
if (k) {
  const sx = (w) => 1 + k[1] * w * (1 - w); const sy = (w) => 1 - k[2] * w * (1 - w);
  ok('Schalter: an beiden Enden ein exakter Kreis', sx(0) === 1 && sx(1) === 1 && sy(0) === 1 && sy(1) === 1);
  ok('Schalter: in der Mitte 12 % breiter, gleiche Fläche', Math.abs(sx(0.5) - 1.12) < 0.001 && Math.abs(sx(0.5) * sy(0.5) - 1) < 0.002);
  let drin = true;
  for (let w = 0; w <= 1.0001; w += 0.01) { const mitte = 13 + 18 * w; const halb = 11 * sx(w); if (mitte - halb < 0 || mitte + halb > 44) drin = false; }
  ok('Schalter: Knopf ragt nie über die Schiene', drin);
}
ok('Schalter: 200 ms, Farbe im selben Takt', /transition: --weg 200ms ease-in-out, background-color 200ms ease-in-out/.test(CSS));
ok('Schalter: ohne Bewegung keine Streckung unterwegs', /prefers-reduced-motion: reduce\) \{\s*input\.schalter\[role="switch"\] \{ transition: background-color/.test(CSS));
ok('Schalter: echtes Kästchen mit role="switch", genau zwei Stellen', (H.match(/<input type="checkbox" role="switch" class="schalter"/g) || []).length === 2);
ok('Schalter: Einwilligungen bleiben Kästchen', !/id="(co-agb|cf-consent|soRemind|accBizOn)"[^>]*role="switch"/.test(H));
ok('Schalter: geht zurück, wenn das Speichern scheitert', /if \(!r\.ok\) \{ schalter\.checked = !an;/.test(H));

/* 2. Menüs wachsen aus dem Auslöser */
ok('Sprachmenü: Ursprung oben rechts, nach oben aufgeklappt unten rechts', /\.lang-dd-list \{ transform-origin: top right; \}/.test(CSS) && /\.lang-dd-up \.lang-dd-list \{ transform-origin: bottom right; \}/.test(CSS));
ok('Sprachmenü: beim Schließen sofort gesperrt', /list\.inert = !open/.test(I18N) && /\.lang-dd-list\[hidden\] \{[^}]*pointer-events: none/.test(CSS));
ok('Info-Blase: wächst aus der Pfeilspitze', /transform: scale\(0\.95\); transform-origin: var\(--pfeil, 46px\)/.test(STIL) && /zonenPfeil\(tip\);/.test(H));

/* 3. Gummiband */
ok('Gummiband: Formel (zug * größe * 0,55) / (größe + 0,55 * zug)', /function rubber\(over, dim\) \{ return \(over \* dim \* 0\.55\) \/ \(dim \+ 0\.55 \* Math\.abs\(over\)\); \}/.test(H) && /c = c \|\| 0\.55; return \(o \* dim \* c\) \/ \(dim \+ c \* Math\.abs\(o\)\)/.test(H));
ok('Gummiband: Fenster nutzen dieselbe Formel', /M\(\)\.rubber\(-wert, hoehe\(\)\)/.test(JS));
ok('Gummiband: laufende Karte im Warenkorb lässt sich greifen', /g\.x = g\.basis = greifen\(wrap\)/.test(H) && /const raw = g\.basis \+ dx/.test(H));
ok('Gummiband: angetipptes Sheet bleibt nicht unterwegs stehen', /if \(!gest\.armed && !y\) return;/.test(H) && /if \(!geste\.scharf && !y\) return;/.test(JS));

const feder = new Function('performance', 'requestAnimationFrame', 'cancelAnimationFrame', 'const reduce = false, RESPONSE = ' + (/RESPONSE = ([\d.]+)/.exec(H) || [])[1] + ';' + H.slice(H.indexOf('  function spring('), H.indexOf('  // Weicher Widerstand jenseits der Grenze')) + 'return spring;');
for (const [von, tempo] of [[66, 0], [66, -2200], [-60, 2200], [90, -1200]]) {
  let jetzt = 0; const schlange = []; const werte = [];
  feder({ now: () => jetzt }, (f) => schlange.push(f), () => {})(von, 0, tempo, (v) => werte.push(v));
  while (schlange.length && jetzt < 2000) { jetzt += 1000 / 60; schlange.shift()(jetzt); }
  ok('Gummiband: von ' + von + ' mit ' + tempo + ' px/s ohne Überschwingen an den Platz', werte.length > 3 && werte[werte.length - 1] === 0 && werte.every((v) => v * von >= 0));
}
ok('Gummiband: stand der Finger still, gibt es keinen alten Schwung', (H.match(/performance\.now\(\) - (last|b)\.t > 100/g) || []).length === 2 && /performance\.now\(\) - b\.t > 100/.test(JS));

/* 4. Überlappen */
const t150 = /k\.animate\(\[ende\], \{ duration: 150, easing: 'ease-out'/.test(JS); const t50 = /duration: 200, delay: 50, easing: SANFT/.test(JS);
ok('Überlappen: alt 150 ms, neu 200 ms ab 50 ms', t150 && t50);
ok('Überlappen: Abbild ohne id, name, Vorlesen und Tasten', /\['id', 'name', 'for', 'autofocus', 'aria-live', 'role'\]/.test(JS) && /k\.inert = true/.test(JS) && /aria-hidden', 'true'/.test(JS));
ok('Überlappen: Slider ohne Lücke und ohne Sperre', /gncTausch\(\['sigEyebrow'/.test(H) && !/sig-swap|sigBusy/.test(H));
ok('Überlappen: alle drei Kassenschritte', (H.match(/window\.cartStepAlt && cartStepAlt\(\)/g) || []).length === 3);
ok('Überlappen: Catering-Schritte liegen übereinander', /\.cfun-step\[hidden\] \{[^}]*position: absolute; top: 0/.test(CSS) && /class="cfun-schritte"/.test(H) && /s\.inert = s\.hidden/.test(H));

/* 5. Startgrößen: nichts öffnet aus dem Nichts */
const klein = [];
for (const [name, css] of [['index.html', STIL], ['feinschliff.css', CSS]]) {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/overlay|modal|\.mw-|toast|optin|gnc-wait|gnc-onb|lang-dd|info-tip|to-top|befehle/.test(m[1]) || /:active/.test(m[1])) continue;
    for (const s of m[2].matchAll(/scale\(([\d.]+)/g)) if (+s[1] < 0.9) klein.push(name + ' ' + m[1].trim() + ' ' + s[1]);
  }
}
ok('Startgröße: Fenster, Menüs und Hinweise nie unter 0,9', !klein.length, klein.join('; '));

/* 6. Aufdecken */
ok('Aufdecken: genau eine Stelle (Foto im Abschnitt Story)', (H.match(/class="[^"]*\baufdecken\b/g) || []).length === 1);
ok('Aufdecken: 700 ms, erst wenn das Bild da ist', /clipPath: 'inset\(100% 0 0 0\)', opacity: 1[\s\S]{0,140}duration: 700[\s\S]{0,40}ease-in-out/.test(JS) && /bild\.complete && bild\.naturalWidth/.test(JS));
ok('Aufdecken: nie dauerhaft versteckt', /addEventListener\('error', start/.test(JS) && /setTimeout\(start, 3000\)/.test(JS));

/* 7. Staffeln */
ok('Staffeln: Karte 600 ms, Plakette 150 ms später in 350 ms', /duration: 600, delay: s\.warten, easing: RUHIG/.test(JS) && /duration: 350, delay: s\.warten \+ 150, easing: RUHIG/.test(JS));
ok('Staffeln: Preis, Überschrift und Knopf warten nicht', !/DETAIL = '[^']*(price|preis|btn|h[1-4])/.test(JS));
ok('Staffeln: Unterseiten haben denselben Stand', /delay: s\.warten \+ 150/.test(KOPF) && /function aufdecken/.test(KOPF));

/* 8. und 9. Auslaufen, kein Nachfedern */
const FEDERND = [];
for (const f of [...SEITEN, 'feinschliff.css', 'seitenkopf.css']) {
  for (const m of ohne(lies(f)).matchAll(/([^{};]*)cubic-bezier\(([^)]*)\)/g)) {
    const w = m[2].split(',').map(Number);
    if (w[1] > 1 || w[3] > 1) FEDERND.push(f + ' ' + m[1].trim().slice(-40) + ' ' + m[2]);
  }
}
const BEWUSST = /status\.html|success|zaehler|ignite/;
ok('Kein Nachfedern außer an bewusst verspielten Stellen', FEDERND.every((x) => BEWUSST.test(x)), FEDERND.filter((x) => !BEWUSST.test(x)).join('; '));
ok('Token --ease-spring ist weg', !SEITEN.some((f) => /--ease-spring/.test(lies(f))));
ok('Story „Burger-Jahr“ schließt auslaufend', /gncj-out \.2s ease-out both/.test(lies('burger-jahr.js')));

/* 10. Zu geht schneller als auf */
const ms = (n) => +(new RegExp('--' + n + ': ?(\\d+)ms').exec(CSS) || [])[1];
for (const [a, z] of [['auf-klein', 'zu-klein'], ['auf', 'zu'], ['auf-gross', 'zu-gross']]) {
  const q = ms(z) / ms(a);
  ok('Paar ' + a + '/' + z + ' bei rund 80 %', q >= 0.75 && q <= 0.85, String(q));
}
ok('Hinweise: der Stapel nimmt keine Klicks an', /\.toast-stack \{[^}]*pointer-events: none/.test(STIL));
for (const sel of ['.toast', '.undo-toast', '.saved-toast', '.push-optin', '.cart-overlay', '.upsell-overlay', '.gnc-wait', '.info-tip-bubble']) {
  const r = [...STIL.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim().split(/\s*,\s*/).includes(sel)).map((m) => m[2]).join(';');
  ok('Zu-Dauer aus dem Paar: ' + sel, /var\(--zu(-klein|-gross)?\)/.test(r));
  if (sel !== '.toast') ok('Zugeklappt nicht im Weg: ' + sel, /pointer-events: none|visibility: hidden/.test(r));
}
ok('Fenster: Seite dahinter ist ab dem Schließen bedienbar', /\.modal-overlay:not\(\.open\), \.mw-ov:not\(\.offen\)[^{]*\{\s*opacity: 0; pointer-events: none/.test(CSS));
const warten = (n) => (n.match(/remove\(\); \}, (\d+)\)|\.remove\(\), (\d+)\)/g) || []).map((x) => +/(\d+)\)$/.exec(x)[1]);
ok('Aufräumen im Skript nie vor dem Ende der Bewegung', warten(H).every((n) => n >= ms('zu')), warten(H).join(','));

console.log((schlecht ? '' : 'alles gut: ') + gut + ' ok, ' + schlecht + ' Fehler');
process.exit(schlecht ? 1 : 0);
