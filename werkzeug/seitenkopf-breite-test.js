/**
 * Prüft die Kopfleiste der Unterseiten: Sie misst selbst, ob alles in die Breite
 * passt, und Zurück steht in der App links außen. Ohne Browser, die Messung läuft
 * mit nachgebauten Breiten.   node werkzeug/seitenkopf-breite-test.js
 */
const fs = require('fs');
const path = require('path');
const W = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(W, f), 'utf8');
let gut = 0, schlecht = 0;
const ok = (n, b) => { if (b) { gut++; console.log('✅ ' + n); } else { schlecht++; console.log('❌ ' + n); } };

const css = lies('seitenkopf.css'), js = lies('seitenkopf.js'), vorlage = lies('werkzeug/seitenkopf-vorlage.js');
const quelle = (js.match(/function passen\(\) \{[\s\S]*?\n  \}/) || [''])[0];

/* Leiste mit fester Breite; lang, kurz, ohne = Platzbedarf je Stufe */
function leiste(platz, lang, kurz, ohne, klapp) {
  const k = new Set();
  const innen = {
    classList: { add: (x) => k.add(x), remove: (...x) => x.forEach((y) => k.delete(y)) },
    getBoundingClientRect: () => ({ right: platz + 12 }),
    querySelector: () => (klapp ? { offsetWidth: 450 } : null),   // Links nur am Rechner
  };
  const aktionen = { getBoundingClientRect: () => ({ right: Math.max(platz, k.has('sk-klapp') ? klapp : k.has('sk-enger') ? ohne : k.has('sk-eng') ? kurz : lang) }) };
  const kopf = { querySelector: (s) => (s === '.sk-innen' ? innen : aktionen) };
  const passen = quelle ? new Function('kopf', 'getComputedStyle', quelle + '; return passen;')(kopf, () => ({ paddingRight: '12px' })) : () => {};
  passen(); passen();       // zweimal: darf nicht hin- und herspringen
  return [...k].join(' ');
}
ok('Genug Platz: ganzer Status', leiste(400, 380, 320, 260) === '');
ok('Zu eng für „Öffnet 16:00“: kurzer Status', leiste(400, 440, 380, 320) === 'sk-eng');
ok('Auch dafür zu eng: Status weicht', leiste(400, 480, 420, 360) === 'sk-eng sk-enger');
ok('Rechner: Status kürzen reicht, Links bleiben', leiste(1000, 1100, 1060, 990, 700) === 'sk-eng sk-enger');
ok('Rechner, kleines Fenster: Links klappen ins Menü, Status kommt zurück', leiste(900, 1100, 1060, 980, 700) === 'sk-klapp');
ok('Am Handy gibt es keine Links zum Einklappen', leiste(280, 480, 420, 360) === 'sk-eng sk-enger');
ok('Kurz blendet den langen Text aus, enger die Pille', /\.sk-eng \.sk-status-lang \{ display: none; \}/.test(css) && /\.sk-eng \.sk-status-kurz \{ display: inline; \}/.test(css) && /\.sk-enger \.sk-status \{ display: none; \}/.test(css));
ok('Eingeklappt: Links weg, Menü da, in der App bleibt das Menü aus', /\.sk-klapp \.sk-links \{ display: none; \}/.test(css) && /\.sk-klapp \.sk-menu \{ display: block; \}/.test(css) && css.indexOf('html.sk-app .sk-menu') > css.indexOf('.sk-klapp .sk-menu'));
ok('Keine festen Breitengrenzen mehr für den Status', !/@media \(max-width: \d+px\) \{\s*\.sk-status(-lang)? \{ display: none/.test(css));
ok('Gemessen wird nach jedem Status und bei jeder Breitenänderung', /passen\(\);\n  \}/.test(vorlage) && /new ResizeObserver\([\s\S]{0,140}passen\(\)/.test(vorlage) && /'\.sk-innen, \.sk-aktionen, \.app-zurueck'/.test(vorlage));

const gs = lies('gutscheine.html');
const kopfHtml = gs.slice(gs.indexOf('<header class="sk-kopf"'), gs.indexOf('</header>'));
ok('Zurück steht links vor dem Logo', kopfHtml.indexOf('id="appZurueck"') > 0 && kopfHtml.indexOf('id="appZurueck"') < kopfHtml.indexOf('id="marke"'));
ok('Zurück gibt es nur einmal und nur in der App', (kopfHtml.match(/app-zurueck/g) || []).length === 1 && /id="appZurueck"[^>]* hidden>/.test(kopfHtml));
ok('Mit Zurück entfällt das Logo (gleiches Ziel)', /\.app-zurueck:not\(\[hidden\]\) \+ \.sk-marke \{ display: none; \}/.test(css) && /zurueck: 'appZurueck', marke: 'marke'/.test(lies('gutschein-shop.js')));

console.log(schlecht ? 'FEHLER: ' + schlecht : '✅ Alle ' + gut + ' Prüfungen grün');
process.exit(schlecht ? 1 : 0);
