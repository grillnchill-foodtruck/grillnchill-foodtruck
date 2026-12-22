/* Darstellung: Farbschema, Zoom, Kassenfuß, große Schrift und lange Namen (Paket 3).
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

/* Große Schrift: Leisten und Titel wachsen nur mit der Schirmbreite */
for (const h of ['h1', 'h2', 'h3']) ok(h + ' hat eine Obergrenze in vw', new RegExp('\\n' + h + ' \\{ font-size: clamp\\(min\\([\\d.]+rem, [\\d.]+vw\\)').test(H));
const tab = /\n\.app-tab \{[\s\S]*?\n\}/.exec(H);
ok('Tabs teilen sich die Breite und wachsen begrenzt', !!tab && /min-width: 0/.test(tab[0]) && /font-size: min\([^)]*vw[^)]*\)/.test(tab[0]));
ok('Tab-Leiste bleibt 62 px hoch (51 + 2 × 5 + 1 Rand)', !!tab && /min-height: 51px/.test(tab[0]) && /line-height: 16px/.test(tab[0]) && /padding: 5px max\(6px, env\(safe-area-inset-left\)\)/.test(H));
ok('Skip-Link ist nach eigener Höhe versteckt', /transform: translate\(-50%, -120%\)/.test(H) && !/\.skip-link \{[^}]*top: -100px/.test(H));
ok('Handy quer: Bestell-Knopf vor Bewertung und Text', /@media \(max-height: 500px\) and \(max-width: 1023px\) \{[\s\S]{0,500}\.hero-actions \{ order: 1;[\s\S]{0,200}\.hero-lead \{ order: 3;/.test(H));

ok('Handy quer: Pille weicht, solange der Kopf die Artikelzahl zeigt', /body:has\(\.nav:not\(\.nav-hidden\)\) \.sticky-cart \{ display: none; \}/.test(H));
ok('AGB-Zeile der Kasse bricht um', /<label for="co-agb" style="[^"]*min-width: 0; overflow-wrap: anywhere/.test(H));

/* Lange Namen */
ok('Stempel-Knopf trägt keine E-Mail-Adresse', !/acc\.claim_btn/.test(H) && /accClaimStamps\('[^']*'\)"[^>]*>\$\{t\('acc\.send_code'\)\}/.test(H));
const os = lies('netlify/functions/order-status.js');
const kn = /function kurzName\([\s\S]*?\n\}/.exec(os);
const kurzName = kn ? new Function(kn[0] + '; return kurzName;')() : () => '';
const menue = 'Burger-Menü (Kubis Special Double Patty) [Süßkartoffelpommes, Coca-Cola Zero 0,33 l, Dip Trüffelmayonnaise]';
ok('Statusseite zeigt ein ganzes Menü ungekürzt', kurzName(menue) === menue);
const gekuerzt = kurzName(menue + ' ' + menue);
ok('sehr lange Namen enden am Wortende mit „…“', gekuerzt.length <= 140 && /[^\s,(\[]…$/.test(gekuerzt) && (menue + ' ' + menue)[gekuerzt.length - 1].match(/[\s,]/) !== null);
ok('leerer Name bleibt leer', kurzName(null) === '' && kurzName('Classic') === 'Classic');
ok('Admin: Betrag rutscht um, der Name bleibt lesbar', /\.ord-head\{display:flex;flex-wrap:wrap/.test(lies('admin.html')) && /\.ord-main\{flex:1 1 10rem/.test(lies('admin.html')));

/* Rechnung: Der Empfänger darf mehrzeilig sein, einzeilig bleibt alles an seinem Platz */
const PDF = require(path.join(ROOT, 'node_modules', 'pdfkit'));
const echt = PDF.prototype.text; let texte = [];
PDF.prototype.text = function (t, x, y) { if (typeof y === 'number') texte.push([String(t), Math.round(y)]); return echt.apply(this, arguments); };
const { buildInvoicePdf } = require(path.join(ROOT, 'netlify/functions/lib/invoice.js'));
const rechnung = (company) => ({ invoiceNo: 'GNC-0000-0000', invoiceDate: '01.01.2026', reference: 'TEST', company, invoiceAddress: { street: 'Musterweg 1', zip: '33602', city: 'Bielefeld' }, items: [{ name: 'Classic', qty: 1, price: 7.4, total: 7.4 }], subtotal: 7.4, total: 7.4, mode: 'pickup', payment: 'sumup', vat: [{ satz: 7, netto: 6.92, steuer: 0.48, brutto: 7.4 }] });
const hoehe = (t) => (texte.find((z) => z[0].startsWith(t)) || [0, 0])[1];
(async () => {
  await buildInvoicePdf(rechnung('Beispiel GmbH'));
  ok('Rechnung: kurze Firma, Straße wie bisher bei 158', hoehe('Musterweg') === 158 && hoehe('33602') === 171);
  texte = [];
  await buildInvoicePdf(rechnung('Gesellschaft für außergewöhnlich lange Firmennamen und Betriebsverpflegung in Ostwestfalen-Lippe mbH & Co. KG, Einkauf'));
  ok('Rechnung: zweizeilige Firma schiebt die Straße nach unten', hoehe('Musterweg') >= 170 && hoehe('33602') === hoehe('Musterweg') + 13);

  console.log(gut + ' ok, ' + schlecht + ' Fehler');
  process.exit(schlecht ? 1 : 0);
})().catch((e) => { console.log('FEHLER ' + e.message); process.exit(1); });
