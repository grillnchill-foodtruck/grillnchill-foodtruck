/* Darstellung: Farbschema, Zoom und Kassenfuß (Paket 3).
   Aufruf: node werkzeug/darstellung-test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let gut = 0; let schlecht = 0;
function ok(name, wahr) { if (wahr) gut++; else { schlecht++; console.log('FEHLER ' + name); } }

const DUNKEL = ['index', '404', 'agb', 'angebot', 'catering', 'dienstplan', 'firmen-admin', 'firmen', 'halal', 'liefergebiet', 'status'];
for (const n of DUNKEL) {
  ok(n + '.html meldet dunkles Farbschema', /<meta name="color-scheme" content="dark"/.test(lies(n + '.html')));
}
for (const f of fs.readdirSync(ROOT).filter((x) => x.endsWith('.html'))) {
  ok(f + ' verbietet das Zoomen nicht', !/user-scalable\s*=\s*no|maximum-scale/.test(lies(f)));
}
const H = lies('index.html');
ok('eingebettete Seiten und SumUp-Feld bleiben hell', /iframe, \.kw-karte \{ color-scheme: light; \}/.test(H));
ok('Formularfelder mindestens 16 px (sonst zoomt iOS)', /\.form-input \{[^}]*font-size: max\(1rem, 16px\)/.test(H));

const rc = /renderCart = function \(\) \{[\s\S]*?\n  \};/.exec(H);
const loesen = rc ? rc[0].indexOf('kassenFussLoesen()') : -1;
ok('renderCart löst den Fuß, bevor der Inhalt neu gebaut wird', loesen > 0 && loesen < rc[0].indexOf('inner.apply'));
ok('renderCart prüft den Fuß danach neu', !!rc && rc[0].lastIndexOf('kassenFussPruefen()') > rc[0].indexOf('inner.apply'));
const kp = /window\.kassenFussPruefen = function \(\) \{[\s\S]*?\n  \};/.exec(H);
ok('während einer Zahlung wird nichts verschoben', !!kp && /if \(zahlungLaeuftJetzt\(\)\) return;/.test(kp[0]));
ok('breite Knöpfe brechen um', /\.btn-block, \.btn-lg \{ white-space: normal;/.test(H));

console.log(gut + ' ok, ' + schlecht + ' Fehler');
process.exit(schlecht ? 1 : 0);
