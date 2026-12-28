#!/usr/bin/env node
/* Mitlaufende Vorschau auf /gutscheine: Am Rechner bleibt die Karte neben dem
   Formular stehen, am Handy und Tablet übernimmt eine flache Fassung unter der
   Kopfzeile (gutscheine.html, .gs-mini; gutschein-shop.js, miniVorschau).
   Aufruf: node werkzeug/gutschein-vorschau-test.js */
const fs = require('fs');
const path = require('path');
const W = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(W, f), 'utf8');
let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; console.log((b ? '✅ ' : '❌ ') + name + (b || !info ? '' : '\n   ' + info)); if (!b) fehler++; };

const html = lies('gutscheine.html');
const js = lies('gutschein-shop.js');
const css = (html.match(/<style>[\s\S]*?<\/style>/g) || []).join('\n');

/* ---- Aufbau ---- */
const kaufen = (html.match(/<section id="kaufen"[\s\S]*?<\/section>/) || [''])[0];
const mini = (kaufen.match(/<button[^>]*id="gs-mini"[\s\S]*?<\/button>/) || [''])[0];
ok('Mini-Karte steht im Kaufbereich vor dem Formular', mini && kaufen.indexOf('id="gs-mini"') < kaufen.indexOf('id="gs-form"'));
ok('Mini-Karte zeigt Betrag, Für, Von und Text', ['gm-betrag', 'gm-fuer', 'gm-von', 'gm-text'].every((i) => mini.includes('id="' + i + '"')));
ok('Mini-Karte schickt das Formular nicht ab', /type="button"/.test(mini));
ok('Mini-Karte hat eine übersetzte Beschriftung', /aria-label="[^"]+"/.test(mini) && /data-i18n-aria="gs\.mini_aria"/.test(mini));
ok('Skript füllt alle Felder der Mini-Karte', ['gm-betrag', 'gm-fuer', 'gm-von', 'gm-text'].every((i) => js.includes("$('" + i + "')")));

/* ---- Stile ---- */
ok('Rechner: Karte bleibt neben dem Formular stehen', /\.gs-aside\{position:sticky;top:/.test(css));
ok('Große Karte: lange Namen und Nachrichten bleiben in der Karte', /\.gs-in\{[^}]*grid-template-columns:minmax\(0,1fr\);/.test(css) && /\.gs-unten\{[^}]*grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\) auto/.test(css));
ok('Handy: Halter klebt unter der Kopfzeile und verschiebt nichts', /\.gs-mini-halter\{[^}]*position:sticky;[^}]*top:calc\(var\(--kopf[^}]*height:0/.test(css));
ok('Ausgeblendet nicht antippbar und nicht im Fokus', /\.gs-mini\{[^}]*visibility:hidden/.test(css));
ok('Bewegung reduzieren: nur überblenden', /prefers-reduced-motion:reduce\)\{[\s\S]*?\.gs-mini\{transform:none/.test(css));
ok('Quer gehaltenes Handy: keine Mini-Karte', /max-height:430px\) and \(orientation:landscape\)\{\.gs-mini-halter\{display:none/.test(css));
ok('Angesprungene Felder landen unter der Mini-Karte', /\.gs-step :is\(input,textarea,button\)\{scroll-margin-top:calc\(var\(--mini/.test(css));
ok('Falsches Feld steht am Handy nicht hinter der Tastatur', /block: flach \? 'start' : 'center'/.test(js));
const px = [...css.matchAll(/\.gs-mini[^{]*\{[^}]*font-size:([\d.]+)rem/g)].map((m) => +m[1] * 16);
ok('Schrift in der Mini-Karte mindestens 11 px', px.length >= 3 && Math.min(...px) >= 11, px.join(', '));

/* ---- Wann sie zu sehen ist: Rechnung aus dem Skript ---- */
const quelle = (js.match(/function miniStand\([\s\S]*?\n  \}/) || [''])[0];
const stand = quelle ? new Function(quelle + '; return miniStand;')() : () => ({});
const lage = (o) => stand(Object.assign({ kopf: 66, sicht: 0, zoom: 1, hoehe: 86, betragUnten: 400, knopfOben: 2000 }, o));
ok('Große Karte ganz im Bild: Mini-Karte aus', lage({}).an === false);
ok('Betrag noch halb zu sehen: aus', lage({ betragUnten: 80 }).an === false);
ok('Betrag unter der Kopfzeile: an', lage({ betragUnten: 60 }).an === true);
ok('Formular weit unten: an', lage({ betragUnten: -900, knopfOben: 500 }).an === true);
ok('Zahlen-Knopf wird nie verdeckt', lage({ betragUnten: -1500, knopfOben: 150 }).an === false && lage({ betragUnten: -1500, knopfOben: 175 }).an === true);
ok('Am Formular vorbei: aus', lage({ betragUnten: -2500, knopfOben: -600 }).an === false);
ok('Ohne Tastatur nicht verschoben', lage({ betragUnten: -900 }).schub === 0);
ok('Tastatur schiebt die Seite unter den Rand: Mini-Karte rückt nach', lage({ betragUnten: -900, sicht: 200 }).schub === 134);
ok('Kopfzeile nur angeschnitten: Mini-Karte bleibt darunter', lage({ betragUnten: -900, sicht: 40 }).schub === 0);
ok('Hineingezoomt: Mini-Karte bleibt an ihrem Platz', lage({ betragUnten: -900, sicht: 200, zoom: 2 }).schub === 0);

/* ---- Sprachen ---- */
const texte = ['', '-en', '-tr', '-it', '-es', '-pt', '-fr', '-nl'].map((s) => (lies('i18n' + s + '.js').match(/"gs\.mini_aria": "([^"]+)"/) || [])[1]);
ok('Beschriftung in allen acht Sprachen, je anders', texte.every(Boolean) && new Set(texte).size === 8, texte.map((t) => t || 'fehlt').join(' | '));
ok('Deutsche Beschriftung gleich im HTML', mini.includes('aria-label="' + texte[0] + '"'));

console.log('\n' + (fehler ? n - fehler + ' von ' + n + ' grün, ' + fehler + ' FEHLER' : '✅ Alle ' + n + ' Prüfungen grün'));
process.exit(fehler ? 1 : 0);
