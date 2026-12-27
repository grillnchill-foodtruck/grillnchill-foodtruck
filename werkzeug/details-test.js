/* Zehn Gestaltungs-Details: Ecken, Rahmen, OKLCH-Palette, Verläufe, Icon-Striche,
   weiche Leistenkanten, Flächen im Dunkeln und Höhen mit Rückfall.
   Rechnet Farben und Kontraste nach, damit Hex-Rückfall und OKLCH nie auseinanderlaufen.
   Aufruf: node werkzeug/details-test.js */
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const lies = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let gut = 0; let schlecht = 0;
function ok(name, wahr, dazu) { if (wahr) gut++; else { schlecht++; console.log('FEHLER ' + name + (dazu ? ': ' + dazu : '')); } }
const ohneKommentar = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');
// Der Rollbalken-Griff ist eine Fläche, kein Rahmen, und behält seine eigene Farbe.
const stil = (f) => ohneKommentar(f.endsWith('.css') ? lies(f) : [...lies(f).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')).replace(/[^{}]*::-webkit-scrollbar-thumb[^{}]*\{[^}]*\}/g, '');

/* ---- Farbrechnung ---- */
const s2l = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const l2s = (c) => { c = Math.max(0, Math.min(1, c)); return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); };
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
function oklchRgb(L, C, H) {
  const a = C * Math.cos(H * Math.PI / 180), b = C * Math.sin(H * Math.PI / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(l2s);
}
const licht = (rgb) => { const [r, g, b] = rgb.map(s2l); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const kontrast = (a, b) => { const [x, y] = [licht(a), licht(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

/* Hex-Werte aus :root und OKLCH-Werte aus dem @supports-Block */
function palette(css) {
  const hex = {}, ok_ = {};
  for (const m of css.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})\b/g)) hex[m[1]] = m[2];
  for (const m of css.matchAll(/(--[\w-]+):\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/g)) ok_[m[1]] = [+m[2], +m[3], +m[4]];
  return { hex, ok: ok_ };
}
function palettePruefen(name, hex, okl, mind = 5) {
  const namen = Object.keys(okl);
  ok(name + ': Palette steht in OKLCH', namen.length >= mind, namen.length + ' Farben');
  for (const n of namen) {
    if (!hex[n]) { ok(name + ': ' + n + ' hat einen Hex-Rückfall', false); continue; }
    const a = hexRgb(hex[n]), b = oklchRgb(...okl[n]);
    ok(name + ': ' + n + ' ist in Hex und OKLCH dieselbe Farbe', a.every((x, i) => Math.abs(x - b[i]) <= 1), hex[n] + ' / ' + b);
  }
}
const IDX = stil('index.html');
const FEIN = stil('feinschliff.css');
const KOPF = stil('seitenkopf.css');
const H = lies('index.html');
const start = palette(IDX), fein = palette(FEIN), kopf = palette(KOPF);
const UNTER = ['agb', 'catering', 'firmen', 'gutscheine', 'halal', 'liefergebiet', '404'];
const ALLE = ['index', ...UNTER, 'angebot', 'status'];

/* 1. Ecken in Ecken */
const karteHandy = /--foto-abstand: 0\.85rem;[\s\S]*?\.menu-card-img \{([^}]*)\}/.exec(IDX);
ok('Ecken: Foto rechnet seine Rundung aus Karte minus Abstand', !!karteHandy && /border-radius: max\(0px, calc\(var\(--karte-radius\) - var\(--foto-abstand\) - 1px\)\)/.test(karteHandy[1]));
ok('Ecken: Karte am Handy nutzt --karte-radius', /--karte-radius: 22px/.test(IDX) && /border-radius: var\(--karte-radius\)/.test(IDX));
ok('Ecken: kein fester Wert mehr für das Foto auf schmalen Handys', !/@media \(max-width: 380px\) \{\s*\.menu-card-img \{[^}]*border-radius/.test(IDX));

/* 2. Rahmen halbtransparent */
const BRAUN = /#(2A2520|3A332C|2E2820|3A3227|4A3E30|3a342b)\b/i;
for (const s of ALLE) ok('Rahmen: ' + s + '.html ohne feste Brauntöne', !BRAUN.test(stil(s + '.html')), (BRAUN.exec(stil(s + '.html')) || [])[0]);
for (const f of ['seitenkopf.css', 'feinschliff.css']) ok('Rahmen: ' + f + ' ohne feste Brauntöne', !BRAUN.test(stil(f)));
ok('Rahmen: auch in Inline-Stilen und Skripten der Startseite keine festen Brauntöne', !BRAUN.test(H.replace(/<!--[\s\S]*?-->/g, '').replace(/<style[\s\S]*?<\/style>/g, '')));
const alpha = (css, n) => { const m = new RegExp(n + ':\\s*rgba\\(245, ?233, ?208, ?(0?\\.\\d+)\\)').exec(css); return m ? +m[1] : 0; };
ok('Rahmen: Trennlinie 8 bis 12 % Creme', alpha(IDX, '--color-border') >= 0.08 && alpha(IDX, '--color-border') <= 0.12);
ok('Rahmen: Bedienelemente kräftiger als Trennlinien', alpha(IDX, '--color-border-bright') > alpha(IDX, '--color-border'));
for (const s of [...UNTER, 'angebot', 'status']) ok('Rahmen: ' + s + '.html mit derselben Trennlinie', alpha(stil(s + '.html'), '--border') === alpha(IDX, '--color-border'));
ok('Rahmen: Kopf der Unterseiten gleich', alpha(KOPF, '--sk-border') === alpha(IDX, '--color-border') && alpha(KOPF, '--sk-border-hell') === alpha(IDX, '--color-border-bright'));
ok('Rahmen: Eingabefelder nehmen den kräftigeren Rahmen', /\.form-input \{[^}]*border: 1px solid var\(--color-border-bright\)/.test(IDX));
ok('Rahmen: Lichtkante legt die Kartenfläche unter den Rahmen', /linear-gradient\(var\(--color-border\), var\(--color-border\)\) border-box,\s*linear-gradient\(var\(--color-bg-card\), var\(--color-bg-card\)\) border-box/.test(FEIN));

/* 3. Palette in OKLCH, Statusfarben gleich hell, Kontrast */
palettePruefen('Startseite', start.hex, start.ok, 15);
palettePruefen('Fenster', fein.hex, fein.ok);
for (const s of UNTER) {
  const p = palette(stil(s + '.html'));
  const gemeinsam = Object.fromEntries(Object.entries(kopf.ok).filter(([n]) => p.hex[n]));
  palettePruefen(s + '.html', p.hex, gemeinsam);
  const fehlt = Object.keys(p.hex).filter((n) => !kopf.ok[n] && !p.ok[n]);
  ok(s + '.html: jede Farbe hat ihren OKLCH-Wert in seitenkopf.css', !fehlt.length, fehlt.join(' '));
}
palettePruefen('Seitenkopf', kopf.hex, Object.fromEntries(Object.entries(kopf.ok).filter(([n]) => n.startsWith('--sk-'))));
for (const s of ['angebot', 'status']) { const p = palette(stil(s + '.html')); palettePruefen(s + '.html', p.hex, p.ok); }
ok('OKLCH steht hinter @supports, ältere Browser behalten Hex', [IDX, FEIN, KOPF, stil('angebot.html'), stil('status.html')].every((c) => /@supports \(color: ?oklch\(0 0 0\)\)/.test(c)));
const status = ['--color-success', '--color-error', '--color-warn'];
ok('Status: Grün, Rot und Gelb gleich hell', new Set(status.map((n) => (start.ok[n] || [n])[0])).size === 1);
ok('Status: Rot ist vom Marken-Orange unterscheidbar', start.ok['--color-error'] && Math.abs(start.ok['--color-error'][2] - start.ok['--color-orange-bright'][2]) >= 15);
const flaechen = { Seite: start.hex['--color-bg'], Abschnitt: start.hex['--color-bg-elev'], Karte: start.hex['--color-bg-card'], Fenster: fein.hex['--fenster-grund'], 'Karte im Fenster': fein.hex['--fenster-karte'] };
for (const [f, h] of Object.entries(flaechen)) for (const n of status) {
  const k = h ? kontrast(hexRgb(start.hex[n]), hexRgb(h)) : 0;
  ok('Kontrast: ' + n + ' auf ' + f, k >= 4.5, k.toFixed(2));
}
for (const n of ['--fenster-grund', '--fenster-karte', '--fenster-hell']) {
  const k = fein.hex[n] ? kontrast(hexRgb(fein.hex['--fenster-leise']), hexRgb(fein.hex[n])) : 0;
  ok('Kontrast: leiser Text im Fenster auf ' + n, k >= 4.5, k.toFixed(2));
}
ok('Kontrast: weißes Zeichen auf der roten Lösch-Fläche', !!start.hex['--color-error-solid'] && kontrast([255, 255, 255], hexRgb(start.hex['--color-error-solid'])) >= 4.5);
ok('Lösch-Fläche nutzt das dunkle Rot', !/background: var\(--color-error[,)]/.test(IDX) && /\.cart-swipe-action \{[^}]*background: var\(--color-error-solid\)/.test(IDX));
const HRUND = H.replace(/<style[\s\S]*?<\/style>/g, '');
ok('Status: keine festen Statusfarben mehr im Markup und in Skripten', !/#(E04848|6DBE45)\b/i.test(HRUND), (/.{30}#(E04848|6DBE45)\b/i.exec(HRUND) || [])[0]);
for (const s of UNTER) ok(s + '.html: eigene Rottöne und das alte Grün sind weg', !/#(FF8A6B|FF8A7A|E86A6A|E04848|6DBE45)\b/i.test(lies(s + '.html')));
ok('seitenkopf.css: alte Statusfarben sind weg', !/#(E04848|6DBE45)\b/i.test(KOPF));

/* 4. Verläufe in OKLCH: mit var() nur hinter @supports, sonst fällt der Hintergrund in alten Browsern ganz weg */
for (const [n, c] of [['index.html', IDX], ['gutscheine.html', stil('gutscheine.html')], ['status.html', stil('status.html')]]) {
  const offen = c.replace(/@supports \(background: ?linear-gradient\(in oklch, ?red, ?blue\)\) ?\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
  ok('Verläufe: ' + n + ' mischt in OKLCH', /linear-gradient\(in oklch/.test(c.replace(/@supports \([^{]*\{/g, '')));
  ok('Verläufe: ' + n + ' schützt alte Browser per @supports', !/linear-gradient\(in oklch/.test(offen));
}

/* 5. Icon-Striche passend zur fetten Schrift (sichtbare Breite in px) */
const strich = +(/--strich-fett: ?([\d.]+)/.exec(FEIN) || [])[1];
ok('Icons: Strich neben fetter Schrift 1,6 bis 2 px', strich >= 1.6 && strich <= 2, String(strich));
ok('Icons: Angebotsseite nutzt denselben Wert', +(/--strich-fett: ?([\d.]+)/.exec(stil('angebot.html')) || [])[1] === strich);
const nutzt = (c, sel) => new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{[^}]*stroke-width: ?calc\\(var\\(--strich-fett\\)').test(c);
ok('Icons: Telefon und E-Mail auf der Startseite', nutzt(IDX, '.contact-line svg'));
ok('Icons: Flamme der Öffnungszeiten', nutzt(IDX, '.status-flame .flame-body') && nutzt(KOPF, '.sk-flamme .koerper'));
ok('Icons: Gutscheinseite', ['.gs-seg svg', '.gs-sicher svg', '.gs-zusammen svg'].every((s) => nutzt(stil('gutscheine.html'), s)));
ok('Icons: Angebotsseite', ['.btn svg', '.mini svg', '.pille svg'].every((s) => nutzt(stil('angebot.html'), s)));

/* 6. Weiche Kanten der Upsell-Leiste */
ok('Leiste: Maske mit zwei Kanten', /\.cart-upsell-row \{[^}]*--fade-l: 0px;[^}]*--fade-r: 0px;[^}]*mask-image: linear-gradient\(90deg, transparent 0/.test(IDX));
ok('Leiste: Kante nur, wo noch etwas kommt', /\.cart-upsell-row\.more-l \{ --fade-l: \d+px/.test(IDX) && /\.cart-upsell-row\.more-r \{ --fade-r: \d+px/.test(IDX));
ok('Leiste: Filter und Warenkorb teilen sich die Rechnung', (H.match(/leisteWeich\(/g) || []).length >= 3);

/* 8. Flächen: Seite < Abschnitt < Karte < Fenster < Karte im Fenster */
const hell = Object.values(flaechen).map((h) => (h ? licht(hexRgb(h)) : -1));
ok('Flächen: nach vorn immer heller', hell.every((v, i) => i === 0 || v > hell[i - 1]), Object.values(flaechen).join(' < '));
ok('Flächen: kein reines Schwarz', !Object.values(flaechen).some((h) => /^#000000$/i.test(h || '')));
const regel = /([^{}]*)\{[^{}]*--color-bg-elev: var\(--fenster-grund\);[^{}]*\}/.exec(FEIN);
for (const f of ['.cart-drawer', '.upsell-modal', '.modal', '.mw-box', '.gnc-wait-card', '.cookie-banner', '.push-optin-card', '#accountOverlay > div', '#groupOverlay > div']) {
  ok('Flächen: ' + f + ' liegt auf der Fenster-Stufe', !!regel && regel[1].split(',').map((s) => s.trim()).includes(f));
}
ok('Flächen: Konto und Gruppe auf der Grundfläche der Fenster', (H.match(/<div style="background:var\(--color-bg-elev\);border:1px solid var\(--color-border\);border-radius:16px;max-width:460px/g) || []).length === 2);
ok('Flächen: Sheet-Verlängerung hat die Farbe des Sheets', (FEIN.match(/0 60px 0 0 var\(--fenster-grund\)/g) || []).length === 2);
ok('Flächen: Fußleiste im Warenkorb in Fensterfarbe', /\.cart-footer \{[^}]*background: var\(--color-bg-elev\)/.test(IDX));
ok('Flächen: helle Oberkante', /--kante-oben: inset 0 1px 0 rgba\(255, 255, 255, 0\.06\)/.test(FEIN) && (FEIN.match(/var\(--kante-oben\)/g) || []).length >= 5);

/* 9. Höhen: dvh/svh nur mit vh davor, und kein einsames vh */
for (const f of [...ALLE.map((s) => s + '.html'), 'seitenkopf.css', 'feinschliff.css']) {
  for (const b of stil(f).matchAll(/\{([^{}]*)\}/g)) {
    const d = b[1].split(';').map((s) => s.trim()).filter((s) => /^(min-|max-)?height\s*:/.test(s) && /\d(d|s)?vh\b/.test(s));
    for (const [i, x] of d.entries()) {
      const eig = x.split(':')[0].trim();
      if (/\d[ds]vh\b/.test(x)) ok('Höhe: ' + f + ' ' + x, i > 0 && d[i - 1].split(':')[0].trim() === eig && /\dvh\b/.test(d[i - 1]) && !/\d[ds]vh/.test(d[i - 1]));
      else ok('Höhe: ' + f + ' ' + x, !!d[i + 1] && d[i + 1].split(':')[0].trim() === eig && /\d[ds]vh\b/.test(d[i + 1]));
    }
  }
}
ok('Höhe: Konto und Gruppe mit dvh', /max-height:88vh;max-height:88dvh/.test(H) && /max-height:86vh;max-height:86dvh/.test(H));

/* ---- Lesbarkeit: weiße Schrift nur auf dem dunkleren Orange ---- */
// Nimmt ganze @media-(hover: hover)-Blöcke heraus: was dort steht, gilt nie am Handy.
function ohneHover(css) {
  let aus = '', i = 0; const auf = /@media[^{]*\(hover:\s*hover\)[^{]*\{/g; let m;
  while ((m = auf.exec(css))) {
    aus += css.slice(i, m.index); let t = 1, j = auf.lastIndex;
    while (t && j < css.length) { if (css[j] === '{') t++; else if (css[j] === '}') t--; j++; }
    i = auf.lastIndex = j;
  }
  return aus + css.slice(i);
}
const HANDY = ohneHover(IDX);
// Reine Zeichen und Pfeile brauchen 3:1, das helle Orange hat mit Weiß 3,55:1.
const NUR_ZEICHEN = ['.reviews-nav:hover', '.faq-item.open .faq-toggle', '.social-links a:hover', '.sig-arrow:active'];
const zuHell = [...IDX.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /background(-color)?:\s*var\(--color-orange(-bright)?\)/.test(m[2]) && /(^|[;\s])color:\s*(#fff|white)\b/i.test(m[2]))
  .map((m) => m[1].trim().replace(/\s+/g, ' ')).filter((s) => !NUR_ZEICHEN.includes(s) && s !== '.btn-primary:hover');
ok('Lesbarkeit: keine weiße Schrift auf hellem Orange', !zuHell.length, zuHell.join(' | '));
for (const k of ['.btn-primary', '.upsell-confirm']) {
  const haengt = [...HANDY.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === k + ':hover' && /--color-orange-bright/.test(m[2]));
  ok('Lesbarkeit: ' + k + ' bleibt nach dem Tippen dunkel (heller Hover nur mit Maus)', !haengt.length);
}
ok('Pille: „Halal“ sitzt mittig, auch wenn sie so hoch wie der Allergen-Knopf wird', /\.info-badge-halal\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;\s*line-height:\s*1\.25;/.test(IDX));

console.log(schlecht ? `${gut} ok, ${schlecht} Fehler` : `Alle ${gut} Prüfungen bestanden`);
process.exit(schlecht ? 1 : 0);
