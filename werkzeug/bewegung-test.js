/* Bewegung: Filter, Lichtkante, Sheets, Feldnamen, Kopf, Akkordeon, Zähler, Einblenden, Code-Feld, Navigationslinie.
   Prüft die Rechenteile aus feinschliff.js und ob Stile und Einbaustellen da sind.
   Aufruf: node werkzeug/bewegung-test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let gut = 0; let schlecht = 0;
function ok(name, wahr) { if (wahr) gut++; else { schlecht++; console.log('FEHLER ' + name); } }

const H = lies('index.html');
const JS = lies('feinschliff.js');
const CSS = lies('feinschliff.css');
const fenster = { matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, innerHeight: 800, scrollY: 0 };
const dokument = { readyState: 'loading', addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null };
const kiste = { window: fenster, document: dokument, setTimeout, clearTimeout, performance: { now: () => 0 }, requestAnimationFrame() {} };
kiste.matchMedia = fenster.matchMedia;
vm.runInNewContext(JS, kiste, { filename: 'feinschliff.js' });
const B = fenster.gncBewegung || {};
const hat = (n) => { ok('feinschliff.js stellt ' + n + ' bereit', typeof B[n] === 'function'); return typeof B[n] === 'function'; };

/* 1. Filter: Karten gleiten an ihren neuen Platz */
if (hat('kartenPlan')) {
  const r = (left, top, w = 200, h = 300) => ({ left, top, width: w, height: h, right: left + w, bottom: top + h });
  const alt = [{ k: 'a', r: r(0, 100) }, { k: 'b', r: r(220, 100) }, { k: 'c', r: r(440, 100) }, { k: 'fern', r: r(0, 4000) }];
  const neu = [{ k: 'c', r: r(0, 100) }, { k: 'a', r: r(0, 100) }, { k: 'x', r: r(220, 100) }, { k: 'fern', r: r(440, 100) }, { k: 'y', r: r(0, 5000) }];
  const p = B.kartenPlan(alt, neu, 800);
  const zu = (k) => p.find((e) => e.k === k) || {};
  ok('Filter: bleibende Karte gleitet von ihrem alten Platz', zu('c').art === 'gleiten' && zu('c').dx === 440 && zu('c').dy === 0);
  ok('Filter: unbewegte Karte bleibt in Ruhe', !zu('a').art);
  ok('Filter: neue Karte im Bild blendet ein', zu('x').art === 'kommt');
  ok('Filter: Karte von weit unten blendet ein statt durchs Bild zu fliegen', zu('fern').art === 'kommt');
  ok('Filter: Karte außerhalb des Bildes bekommt keine Bewegung', !zu('y').art);
  ok('Filter: weggefallene Karte blendet aus', zu('b').art === 'geht');
  const viele = B.kartenPlan([], Array.from({ length: 30 }, (_, i) => ({ k: 'n' + i, r: r(0, 10 + i) })), 800);
  ok('Filter: Staffelung wächst und ist gedeckelt', viele[1].warten > viele[0].warten && Math.max(...viele.map((e) => e.warten)) <= 180);
  ok('Filter: Karten ohne Schlüssel (Hinweise) stören nicht', B.kartenPlan([{ k: '', r: r(0, 0) }], [{ k: '', r: r(0, 50) }], 800).length === 0);
}
ok('Filter: Klick geht über gncFilterFluss, View Transition ist weg', /gncFilterFluss\(/.test(H) && !/document\.startViewTransition\(wechsel\)/.test(H));
ok('Filter: Wisch in der App (Klick per Skript) läuft ohne zweite Bewegung', /e\.isTrusted && window\.gncFilterFluss/.test(H));
ok('Filter: Karten tragen ihren Artikel als Schlüssel', /card\.dataset\.karte = item\.id/.test(H));

/* 2. Lichtkante */
ok('Lichtkante: nur mit Maus', /@media \(hover: hover\) and \(pointer: fine\) \{[^@]*var\(--licht-x/.test(CSS.replace(/\/\*[\s\S]*?\*\//g, '')));
ok('Lichtkante: liegt nur auf dem Rand (padding-box deckt die Fläche)', /padding-box,[\s\S]{0,40}radial-gradient\([^;]*border-box/.test(CSS));
ok('Lichtkante: farbiger Schein um Menükarten ist weg', !/\.menu-card:hover \{ box-shadow: var\(--shadow-md\), 0 0 32px/.test(H));

/* 3. Sheets: gedämpft, ohne Nachfedern (seit 28.12.2026) */
ok('Sheet: keine Federkurve mehr', !/--feder-|linear\(0, ?1\)/.test(CSS));
ok('Sheet: gedämpfte Kurve auf und zu', (CSS.match(/transform var\(--(auf|zu)-gross\) cubic-bezier\(0\.32, 0\.72, 0, 1\)/g) || []).length >= 3);
ok('Sheet: beim Hochziehen klafft unten keine Lücke', /box-shadow: var\(--kante-oben\), 0 60px 0 0 var\(--fenster-grund/.test(CSS));
ok('Sheet: Schließen fährt nach unten hinaus', /allow-discrete/.test(CSS));

/* 4. Feldnamen */
ok('Feldnamen: nur wo :has() geht, sonst stehen sie wie bisher darüber', /@supports selector\(:has\(\*\)\)/.test(CSS));
ok('Feldnamen: schweben bei Fokus, Inhalt und Autofill', /:is\(:focus, :not\(:placeholder-shown\), :autofill\)/.test(CSS));
ok('Feldnamen: Beispieltext erscheint erst im angetippten Feld', /:not\(:focus\)::placeholder \{ color: transparent/.test(CSS));
ok('Feldnamen: die Namen bleiben echte <label for>', (H.match(/<label for="co-(first|last|email|phone|street|zip|city|note)"/g) || []).length === 8);

ok('Datumsfeld: ragt auf dem iPhone nicht über die Karte (Safari rechnet sonst das Polster dazu)', /input\[type="date"\] \{ -webkit-appearance: none; appearance: none; min-width: 0/.test(CSS));

/* 5. Kopf */
if (hat('kopfKlein')) {
  ok('Kopf: oben groß', B.kopfKlein(false, 0, 40) === false);
  ok('Kopf: schrumpft erst nach etwas Weg', B.kopfKlein(false, 100, 40) === false && B.kopfKlein(false, 130, 40) === true);
  ok('Kopf: kein Flattern an der Schwelle', B.kopfKlein(true, 100, 40) === true && B.kopfKlein(true, 50, 40) === false);
  ok('Kopf: solange die Aktionsleiste sichtbar ist, nie klein', B.kopfKlein(true, 90, 100) === false);
}
ok('Kopf: schrumpft per transform, der Inhalt darunter rückt nicht', /\.kopf-klein \{ transform: translateY\(/.test(CSS) && !/\.kopf-klein[^}]*\b(padding|height|margin)/.test(CSS));

/* 6. Akkordeon */
ok('Akkordeon: Höhe folgt dem Inhalt (0fr nach 1fr)', /\.faq-item \{[^}]*grid-template-rows: auto 0fr/.test(CSS) && /\.faq-item\.open \{ grid-template-rows: auto 1fr/.test(CSS));
ok('Akkordeon: zugeklappte Antworten sind nicht anspringbar', /\.faq-answer \{[^}]*visibility: hidden/.test(CSS));

/* 7. Zähler */
ok('Zähler: federnder Sprung für Kopf und Bestell-Pille', /@keyframes zaehlerPop/.test(CSS) && /\['navCartBadge', 'stickyCount'\]/.test(H));

/* 8. Einblenden beim Scrollen */
if (hat('staffeln')) {
  const e = (left, top) => ({ boundingClientRect: { left, top } });
  const s = B.staffeln([e(400, 100), e(0, 100), e(0, 500), e(200, 102)]);
  ok('Einblenden: Reihenfolge von oben links nach unten rechts', s.map((x) => x.e.boundingClientRect.left + '/' + x.e.boundingClientRect.top).join(' ') === '0/100 200/102 400/100 0/500');
  ok('Einblenden: 60 ms Abstand, höchstens 240 ms', s[1].warten === 60 && B.staffeln(Array.from({ length: 20 }, (_, i) => e(0, i * 50))).every((x) => x.warten <= 240));
}
ok('Einblenden: große Blöcke kommen ruhig (600 ms, Bilder 700 ms)', /translate: '0px 16px' \}[\s\S]{0,90}duration: 600, delay: s\.warten, easing: RUHIG/.test(JS) && /clipPath: 'inset\(0 0 0 0\)'[\s\S]{0,60}duration: 700/.test(JS));
ok('Einblenden: auf /catering kommt kein Block doppelt, gleiches Tempo', !/var sels = [^\n]*'\.(card|step|term)'/.test(lies('catering.html')) && /\[data-rv\]\{opacity:0;transform:translateY\(16px\);transition:opacity \.6s/.test(lies('catering.html')));
ok('Einblenden: was beim Laden im Bild ist, wird nie versteckt', /getBoundingClientRect\(\)\.top > window\.innerHeight/.test(JS));
ok('Einblenden: im Ausdruck ist alles zu sehen', /@media print \{ \.rv-warte \{ opacity: 1 !important; transition: none !important/.test(CSS));
ok('Einblenden: die Speisekarte selbst wartet nicht', !/rv-warte[\s\S]{0,200}menu-card/.test(JS) && /menuGrid/.test(JS));

ok('Einblenden: mit Tab angesteuerte Inhalte sind sofort zu sehen', /\.rv-warte:focus-within \{ opacity: 1/.test(CSS));
ok('Bewegung überschreibt keine eigene Lage der Karten (translate/scale statt transform)', !/animate\(\[\{[^\]]*transform:/.test(JS));
ok('Filter: gleitende Karten liegen über den einblendenden', /translate: '0px 0px', zIndex: 1/.test(JS));
ok('Filter: neue Karten warten, bis die alten fast weg sind', /delay: 70 \+ p\.warten/.test(JS));

/* 9. Code-Feld */
if (hat('codeZellen')) {
  const z = B.codeZellen('12', true);
  ok('Code: sechs Zellen, die nächste ist aktiv', z.length === 6 && z[0].zeichen === '1' && z[1].zeichen === '2' && z[2].zeichen === '' && z[2].aktiv && !z[1].aktiv);
  ok('Code: ohne Fokus keine aktive Zelle', B.codeZellen('12', false).every((x) => !x.aktiv));
  ok('Code: volle Eingabe hat keine leere aktive Zelle', B.codeZellen('123456', true).filter((x) => x.aktiv).length === 0);
}
ok('Code: ein einziges Eingabefeld (Autofill, Einfügen, Vorlesen)', (H.match(/autocomplete="one-time-code"/g) || []).length === 2 && (H.match(/class="code-feld/g) || []).length === 2);
ok('Code: Bestätigen-Knopf wird auch außerhalb der Hülle gefunden', /closest\('\.code-feld'\)/.test(JS));
ok('Code: falscher Code leert das Feld für den nächsten Versuch', /wrong_code[\s\S]{0,300}codeFeldLeeren/.test(H));

/* 10. Navigationslinie */
if (hat('linienWeg')) {
  const l = { left: 100, right: 700 };
  const a = B.linienWeg(l, { left: 150, right: 250 }, null);
  ok('Linie: Lage relativ zur Liste', a.left === 50 && a.right === 450);
  ok('Linie: nach rechts läuft die rechte Kante vor', B.linienWeg(l, { left: 300, right: 400 }, a).richtung === 'rechts');
  ok('Linie: nach links läuft die linke Kante vor', B.linienWeg(l, { left: 110, right: 140 }, a).richtung === 'links');
}
ok('Linie: nacheilende Kante im CSS', /\.linie-rechts \{ transition:[^}]*left [\d.]+s [^,]*[\d.]+s/.test(CSS) && /\.linie-links \{ transition:[^}]*right [\d.]+s [^,]*[\d.]+s/.test(CSS));

/* Reduzierte Bewegung, je Element */
const reduce = (CSS.match(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/g) || []).join('\n');
for (const s of ['.kopf-klein', '.linie', '.faq-item', '.code-zellen', '.form-group']) ok('Reduzierte Bewegung geregelt für ' + s, reduce.includes(s));
ok('Reduzierte Bewegung: Skript prüft die Einstellung', /prefers-reduced-motion: reduce/.test(JS));

/* Unterseiten bekommen denselben Code über den Build */
const SK = lies('seitenkopf.js');
const gem = /\/\* GEMEINSAM:START[\s\S]*?GEMEINSAM:ENDE \*\//.exec(JS);
ok('Gemeinsamer Teil ist markiert', !!gem);
ok('seitenkopf.js enthält den gemeinsamen Teil unverändert', !!gem && SK.includes(gem[0].split('\n').slice(1, -1).join('\n').trim()));
ok('Service Worker hat eine neue Version', Number((/CACHE_VERSION = 'gnc-v(\d+)'/.exec(lies('sw.js')) || [])[1]) >= 256);

console.log(gut + ' ok, ' + schlecht + ' Fehler');
process.exit(schlecht ? 1 : 0);
