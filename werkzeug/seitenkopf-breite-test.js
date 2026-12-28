/**
 * Prüft die Kopfleisten (Startseite und Unterseiten): Sie messen selbst, ob alles in die Breite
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
const quelle = (lies('feinschliff.js').match(/function leisteMessen\([\s\S]*?\n    \}\n/) || [''])[0];
const leisteMessen = quelle ? new Function('window', 'getComputedStyle', quelle + 'return leisteMessen;')(
  { addEventListener() {} }, () => ({ paddingRight: '12px' })) : () => () => {};

/* Leiste mit fester Breite. bedarf(klassen) = Platzbedarf in der jeweiligen Stufe,
   text = [volle Breite, sichtbare Breite] der Beschriftung, die sich kürzen würde */
function messen(platz, stufen, bedarf, text) {
  const k = new Set();
  const innen = {
    children: [],
    classList: { toggle: (x, an) => { if (an) k.add(x); else k.delete(x); } },
    getBoundingClientRect: () => ({ right: platz + 12 }),
  };
  const aktionen = { getBoundingClientRect: () => ({ right: Math.max(platz, bedarf(k)) }) };
  const t = text && { get scrollWidth() { return text(k)[0]; }, get clientWidth() { return text(k)[1]; } };
  const passen = leisteMessen(innen, aktionen, stufen, t);
  passen(); passen();       // zweimal: darf nicht hin- und herspringen
  return [...k].join(' ');
}
const UNTER = ['sk-dicht', 'sk-dicht sk-eng', 'sk-dicht sk-eng sk-enger', 'sk-klapp'];
const leiste = (platz, lang, kurz, ohne, klapp, dicht) => messen(platz, UNTER,
  (k) => (k.has('sk-klapp') ? (klapp || lang) : k.has('sk-enger') ? ohne : k.has('sk-eng') ? kurz : k.has('sk-dicht') ? (dicht || lang) : lang));

ok('Genug Platz: ganzer Status', leiste(400, 380, 320, 260) === '');
ok('Zu eng für „Öffnet 16:00“: kurzer Status', leiste(400, 440, 380, 320) === 'sk-dicht sk-eng');
ok('Auch dafür zu eng: Status weicht', leiste(400, 480, 420, 360) === 'sk-dicht sk-eng sk-enger');
ok('Rechner: zuerst rücken nur die Links zusammen', leiste(1200, 1230, 1100, 1000, 700, 1150) === 'sk-dicht');
ok('Rechner: Status weglassen reicht, Links bleiben', leiste(1000, 1100, 1060, 990, 700) === 'sk-dicht sk-eng sk-enger');
ok('Rechner, kleines Fenster: Links klappen ins Menü, Status kommt zurück', leiste(900, 1100, 1060, 980, 700) === 'sk-klapp');
ok('Passt gar nichts, gilt die schmalste Stufe', leiste(280, 480, 420, 360) === 'sk-dicht sk-eng sk-enger');
ok('Kurz blendet den langen Text aus, enger die Pille', /\.sk-eng \.sk-status-lang \{ display: none; \}/.test(css) && /\.sk-eng \.sk-status-kurz \{ display: inline; \}/.test(css) && /\.sk-enger \.sk-status \{ display: none; \}/.test(css));
ok('Eingeklappt: Links weg, Menü da, in der App bleibt das Menü aus', /\.sk-klapp \.sk-links \{ display: none; \}/.test(css) && /\.sk-klapp \.sk-menu \{ display: block; \}/.test(css) && css.indexOf('html.sk-app .sk-menu') > css.indexOf('.sk-klapp .sk-menu'));
ok('Keine festen Breitengrenzen mehr für den Status', !/@media \(max-width: \d+px\) \{\s*\.sk-status(-lang)? \{ display: none/.test(css));
ok('Gemessen wird nach jedem Status und bei jeder Breitenänderung', /passen\(\);\n  \}/.test(vorlage) && vorlage.includes("['" + UNTER.join("', '") + "']") && /new ResizeObserver\([\s\S]{0,140}passen\(\)/.test(quelle) && /breiten\.observe\(innen\)/.test(quelle) && /innen\.children/.test(quelle));

const gs = lies('gutscheine.html');
const kopfHtml = gs.slice(gs.indexOf('<header class="sk-kopf"'), gs.indexOf('</header>'));
ok('Zurück steht links vor dem Logo', kopfHtml.indexOf('id="appZurueck"') > 0 && kopfHtml.indexOf('id="appZurueck"') < kopfHtml.indexOf('id="marke"'));
ok('Zurück gibt es nur einmal und nur in der App', (kopfHtml.match(/app-zurueck/g) || []).length === 1 && /id="appZurueck"[^>]* hidden>/.test(kopfHtml));
ok('Mit Zurück entfällt das Logo (gleiches Ziel)', /\.app-zurueck:not\(\[hidden\]\) \+ \.sk-marke \{ display: none; \}/.test(css) && /zurueck: 'appZurueck', marke: 'marke'/.test(lies('gutschein-shop.js')));

/* Startseite: eigene Leiste, gleiche Messung */
const H = lies('index.html'), START = ['nav-dicht', 'nav-dicht nav-ohne-name', 'nav-dicht nav-ohne-name nav-eng', 'nav-dicht nav-ohne-name nav-enger'];
const nav = (platz, voll, ohneName, kurz, ohne, text, dicht) => messen(platz, START,
  (k) => (k.has('nav-enger') ? ohne : k.has('nav-eng') ? kurz : k.has('nav-ohne-name') ? ohneName : k.has('nav-dicht') ? (dicht || voll) : voll), text);
ok('Startseite: genug Platz, alles da', nav(1200, 1180, 1050, 980, 900) === '');
ok('Startseite: großer Bildschirm, zuerst rücken nur die Links zusammen', nav(1200, 1230, 1050, 980, 900, null, 1150) === 'nav-dicht');
ok('Startseite: dann weicht der Schriftzug neben dem Logo', nav(1000, 1076, 946, 900, 820) === 'nav-dicht nav-ohne-name');
ok('Startseite: dann wird der Status kurz', nav(850, 1076, 900, 840, 760) === 'nav-dicht nav-ohne-name nav-eng');
ok('Startseite: zuletzt weicht der Status', nav(780, 1076, 900, 840, 760) === 'nav-dicht nav-ohne-name nav-enger');
ok('Startseite: am Handy kurz statt „Aperto fino al…“', nav(360, 360, 360, 340, 300, (k) => (k.has('nav-eng') ? [0, 0] : [120, 96])) === 'nav-dicht nav-ohne-name nav-eng');
ok('Startseite: Stufen im CSS, keine feste Grenze fürs Logo', /\.nav-ohne-name \.nav-logo span \{ display: none; \}/.test(H) && /\.nav-eng \.nav-status-text \{ display: none; \}/.test(H) && /\.nav-eng \.nav-status-kurz \{ display: inline; \}/.test(H) && /\.nav-enger \.nav-status \{ display: none; \}/.test(H) && !/@media[^{]*959px\)[^{]*\{\s*\.nav-logo span/.test(H));
ok('Startseite: gemessen nach jedem Status', /if \(window\.navPassen\) window\.navPassen\(\);/.test(H) && lies('feinschliff.js').includes("['" + START.join("', '") + "']"));

console.log(schlecht ? 'FEHLER: ' + schlecht : '✅ Alle ' + gut + ' Prüfungen grün');
process.exit(schlecht ? 1 : 0);
