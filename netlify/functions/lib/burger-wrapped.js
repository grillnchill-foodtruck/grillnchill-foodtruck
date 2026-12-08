/**
 * lib/burger-wrapped.js
 * ----------------------------------------------------------------------------
 * Reine Logik für das „Burger Wrapped“ im Admin-Tool: Kennzahlen aus den
 * Tageswerten, Prüfung von Kubis Truck-Zahlen und die Liste der Folien.
 * Kein Speicher, keine Uhr: alles, was die Function liest, kommt als
 * Argument herein. Getestet in werkzeug/wrapped-test.js.
 *
 * WAS DIE FOLIEN ZEIGEN
 * ---------------------
 * Das Shop-System kennt nur Bestellungen über Website, App, Telefon und ins
 * Admin-Tool getippte Truck-Bestellungen. Verkäufe am SumUp-Terminal und bar
 * fehlen. Deshalb tragen die großen Zahlen (Burger, Pommes, Tage, Events,
 * Kilometer, Orte, Highlight) Kubi selbst ein. Die Shop-Folien zeigen nur
 * Lieblinge und Anteile, nie Summen wie „86 Bestellungen“, nie Umsatz und
 * nie Personendaten.
 *
 * BURGER IM MENÜ
 * --------------
 * Eine Menü-Zeile im Warenkorb trägt den Burger als menuId. tageswerte.js
 * zählt sie deshalb unter haupt[<burger>] und unter artikel[<burger>] mit.
 * Für ältere, aus einer Sicherung nachgetragene Tage fehlt womöglich eines
 * der beiden Felder; je Tag zählt daher der größere der beiden Werte.
 *
 * DOPPELTES PATTY
 * ---------------
 * Gezählt wird der Bestandteil 'extra-double' plus die Burger, die schon
 * ab Werk doppelt sind (DOUBLE_PATTY_EXCLUDE_IDS, heute Kubis Special).
 * Sonst stünde auf der Folie „jeder 5.“, obwohl es jeder 3. war.
 * ----------------------------------------------------------------------------
 */

const FELDER = ['burger', 'pommes', 'tage', 'events', 'km', 'orte'];
const MAX_ZAHL = 9999999;
const MAX_HIGHLIGHT = 60;
const MIN_BESTELLUNGEN = 20;   // darunter sagen Lieblinge und Anteile nichts
const WOCHENTAGE = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const NNBSP = '\u202F';        // schmales geschütztes Leerzeichen vor %
const QUELLE = 'aus euren Online-Bestellungen';
const EXTRA_DOUBLE = 'extra-double';

const TEXT = {
  start: "Ich bin der Truck von Grill'n Chill. Hier ist mein Jahr.",
  burger: 'Burger habe ich für euch gegrillt.',
  pommes: 'Portionen Pommes gingen über meinen Tresen.',
  tage: 'Tage stand ich für euch auf der Straße.',
  events: 'Events und Caterings waren dabei.',
  km: 'Kilometer bin ich dafür gefahren.',
  orte: 'verschiedene Orte habe ich angesteuert.',
  nummer1: 'Eure Nummer 1',
  wochentag: 'war euer Burger-Tag. Da habt ihr am meisten bestellt.',
  liefern: 'habt ihr euch liefern lassen. Alle anderen holten direkt bei mir ab.',
  beilageSuess: 'eurer Pommes waren Süßkartoffel.',
  beilageKlassisch: 'eurer Pommes waren klassisch.',
  doppelt: 'Burger lief mit doppeltem Patty.',
  highlight: 'Mein Highlight',
  ende: 'Danke, Bielefeld.',
  handle: '@grillnchill.bi',
};

/* ---------------- Formatieren ---------------- */

/** 6480 -> "6.480" (ohne Intl, damit Node und Browser gleich formatieren) */
function zahl(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}
/** 0.584 -> "58 %"; unten/oben begrenzen, falls gerundet 0 oder 100 falsch wäre */
function prozent(anteil, min, max) {
  let p = Math.round(Number(anteil) * 100);
  if (min != null) p = Math.max(min, p);
  if (max != null) p = Math.min(max, p);
  return p + NNBSP + '%';
}
/** 4.86 -> "4,9" */
function komma(x) {
  return (Math.round(Number(x) * 10) / 10).toFixed(1).replace('.', ',');
}

/* ---------------- Jahr ---------------- */

/** Vorgabe: vom 1. bis 15. Januar das Vorjahr, sonst das laufende Jahr. heute = 'YYYY-MM-DD' (Berlin) */
function standardJahr(heute) {
  const j = Number(heute.slice(0, 4));
  return heute.slice(5) <= '01-15' ? j - 1 : j;
}
/** Erlaubt sind das laufende Jahr und das Vorjahr. */
function erlaubteJahre(heute) {
  const j = Number(heute.slice(0, 4));
  return [j, j - 1];
}
/** Wunsch prüfen. Leer -> Vorgabe, ungültig -> null */
function jahrAus(wunsch, heute) {
  if (wunsch === undefined || wunsch === null || wunsch === '') return standardJahr(heute);
  const s = String(wunsch).trim();
  if (!/^\d{4}$/.test(s)) return null;
  const j = Number(s);
  return erlaubteJahre(heute).indexOf(j) !== -1 ? j : null;
}

/* ---------------- Kubis Zahlen ---------------- */

/**
 * Eingaben prüfen. Unbekannte Felder fallen weg.
 * @returns {{ok: true, eingaben: object} | {ok: false, feld: string, error: string}}
 */
function pruefeEingaben(roh) {
  const q = roh && typeof roh === 'object' && !Array.isArray(roh) ? roh : {};
  const e = {};
  for (const f of FELDER) {
    const v = q[f];
    if (v === undefined || v === null || v === '') { e[f] = null; continue; }
    let n = NaN;
    if (typeof v === 'number') n = v;
    else if (typeof v === 'string' && /^\d{1,7}$/.test(v.trim())) n = Number(v.trim());
    if (!Number.isInteger(n) || n < 0 || n > MAX_ZAHL) return { ok: false, feld: f, error: 'bad_number' };
    e[f] = n;
  }
  let h = q.highlight;
  if (h === undefined || h === null) h = '';
  if (typeof h !== 'string') return { ok: false, feld: 'highlight', error: 'bad_text' };
  h = h
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')   // unsichtbare Steuerung der Schreibrichtung
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')          // Steuerzeichen und Zeilenumbrüche
    .replace(/\s+/g, ' ')
    .trim();
  if (/[<>]/.test(h)) return { ok: false, feld: 'highlight', error: 'bad_text' };
  if (Array.from(h).length > MAX_HIGHLIGHT) return { ok: false, feld: 'highlight', error: 'too_long' };
  e.highlight = h || null;
  return { ok: true, eingaben: e };
}

/** Gespeicherte Eingaben für die Antwort: nur die Felder, ohne den Namen des Ändernden */
function eingabenFuerAntwort(gespeichert) {
  const g = gespeichert && typeof gespeichert === 'object' ? gespeichert : {};
  const e = {};
  for (const f of FELDER) e[f] = Number.isInteger(g[f]) ? g[f] : null;
  e.highlight = typeof g.highlight === 'string' && g.highlight ? g.highlight : null;
  e.geaendertAm = typeof g.geaendertAm === 'string' ? g.geaendertAm : null;
  return e;
}

/* ---------------- Kennzahlen aus den Tageswerten ---------------- */

const stk = (art) => (Array.isArray(art) ? Number(art[0]) || 0 : 0);

/**
 * @param {object[]} tage  Tageswerte aus lib/tageswerte.js (liesTage)
 * @param {object}   sk    speisekarte.js
 * @returns {{ basis: {bestellungen}, shop: object }}
 */
function kennzahlen(tage, sk) {
  const MENU = sk.MENU;
  const kat = {};
  for (const m of MENU) kat[m.id] = m;
  const burgerIds = MENU.filter((m) => m.cat === 'burger').map((m) => m.id);
  const dipIds = MENU.filter((m) => m.cat === 'dips').map((m) => m.id);
  const schonDoppelt = (sk.DOUBLE_PATTY_EXCLUDE_IDS || []).filter((id) => kat[id] && kat[id].cat === 'burger');

  let bestellungen = 0, liefer = 0, extra = 0, pommes = 0, spommes = 0;
  const burger = {}, dips = {}, wtag = [0, 0, 0, 0, 0, 0, 0];

  for (const t of tage || []) {
    if (!t || typeof t !== 'object') continue;
    const o = Math.max(0, Number(t.orders) || 0);
    bestellungen += o;
    liefer += Math.max(0, Number(t.delivery) || 0);
    if (/^\d{4}-\d{2}-\d{2}$/.test(t.date || '')) wtag[new Date(t.date + 'T12:00:00Z').getUTCDay()] += o;
    const h = t.haupt && typeof t.haupt === 'object' ? t.haupt : {};
    const a = t.artikel && typeof t.artikel === 'object' ? t.artikel : {};
    // Menü-Burger stehen in beiden Feldern; je Tag zählt der größere Wert
    for (const id of burgerIds) {
      const n = Math.max(Number(h[id]) || 0, stk(a[id]));
      if (n > 0) burger[id] = (burger[id] || 0) + n;
    }
    // Beilagen und Dips aus artikel: dort stecken auch die aus den Menüs
    pommes += Math.max(stk(a.pommes), Number(h.pommes) || 0);
    spommes += Math.max(stk(a.spommes), Number(h.spommes) || 0);
    for (const id of dipIds) {
      const n = Math.max(stk(a[id]), Number(h[id]) || 0);
      if (n > 0) dips[id] = (dips[id] || 0) + n;
    }
    extra += stk(a[EXTRA_DOUBLE]);
  }

  const burgerGesamt = Object.values(burger).reduce((s, n) => s + n, 0);
  const reihenfolge = (x, y) => (y[1] - x[1]) || (burgerIds.indexOf(x[0]) - burgerIds.indexOf(y[0]));
  const burgerTop = Object.entries(burger).filter(([, n]) => n > 0).sort(reihenfolge).slice(0, 3).map(([id, n]) => ({
    id,
    name: kat[id].name,
    bild: kat[id].image ? '/' + String(kat[id].image).replace(/^\/+/, '') : null,
    stueck: n,
    anteil: burgerGesamt ? n / burgerGesamt : 0,
  }));

  let wochentag = null;
  if (bestellungen > 0) {
    // Montag zuerst, damit bei Gleichstand nicht zufällig der Sonntag gewinnt
    for (const tag of [1, 2, 3, 4, 5, 6, 0]) {
      if (wtag[tag] > 0 && (!wochentag || wtag[tag] > wochentag.n)) wochentag = { tag, n: wtag[tag] };
    }
    if (wochentag) wochentag = { tag: wochentag.tag, name: WOCHENTAGE[wochentag.tag], anteil: wochentag.n / bestellungen };
  }

  let dipTop = null;
  for (const id of dipIds) {
    if ((dips[id] || 0) > 0 && (!dipTop || dips[id] > dipTop.n)) dipTop = { id, n: dips[id] };
  }
  if (dipTop) dipTop = { id: dipTop.id, name: String(kat[dipTop.id].name).replace(/^Dip:\s*/, '') };

  const pommesGesamt = pommes + spommes;
  const doppeltStueck = extra + schonDoppelt.reduce((s, id) => s + (burger[id] || 0), 0);

  return {
    basis: { bestellungen },
    shop: {
      burger: burgerGesamt,
      burgerTop,
      wochentag,
      liefern: bestellungen ? liefer / bestellungen : null,
      beilagen: { pommes, spommes, anteilSuess: pommesGesamt ? spommes / pommesGesamt : null },
      dipTop,
      doppelt: burgerGesamt ? { stueck: doppeltStueck, anteil: doppeltStueck / burgerGesamt } : null,
    },
  };
}

/* ---------------- Folien ---------------- */

/**
 * Liste der Folien in fester Reihenfolge. Eine Folie erscheint nur, wenn ihre
 * Bedingung erfüllt ist. Jede Folie trägt ihre Werte und die fertigen Texte
 * (gross, text, kicker, extra, quelle); gezeichnet wird im Admin-Tool.
 * @param {{jahr, basis, shop, google, eingaben}} d
 */
function folien(d) {
  const jahr = Number(d && d.jahr);
  const e = (d && d.eingaben) || {};
  const shop = (d && d.shop) || {};
  const bestellungen = (d && d.basis && Number(d.basis.bestellungen)) || 0;
  const genug = bestellungen >= MIN_BESTELLUNGEN;
  const out = [];

  out.push({ id: 'start', jahr, gross: 'Mein ' + jahr, text: TEXT.start });

  for (const f of FELDER) {
    const n = Number(e[f]);
    if (Number.isInteger(n) && n > 0) out.push({ id: f, zahl: n, gross: zahl(n), text: TEXT[f] });
  }

  const top = Array.isArray(shop.burgerTop) ? shop.burgerTop.filter((b) => b && b.stueck > 0) : [];
  if (genug && top.length) {
    const plaetze = top.slice(1).map((b, i) => 'Platz ' + (i + 2) + ': ' + b.name);
    out.push({
      id: 'nummer1',
      top: top.map((b) => ({ id: b.id, name: b.name, bild: b.bild })),
      kicker: TEXT.nummer1,
      gross: top[0].name,
      text: plaetze.join(' · ') || null,
      quelle: QUELLE,
    });
  }

  if (genug && shop.wochentag) {
    out.push({
      id: 'wochentag', tag: shop.wochentag.tag, anteil: shop.wochentag.anteil,
      gross: WOCHENTAGE[shop.wochentag.tag], text: TEXT.wochentag, quelle: QUELLE,
    });
  }

  const lf = shop.liefern;
  if (genug && typeof lf === 'number' && lf > 0 && lf < 1) {
    // 0,4 % wäre gerundet 0 %, 99,6 % wären 100 %: beides widerspräche dem Satz
    out.push({ id: 'liefern', anteil: lf, gross: prozent(lf, 1, 99), text: TEXT.liefern, quelle: QUELLE });
  }

  const bl = shop.beilagen || {};
  const pommesGesamt = (Number(bl.pommes) || 0) + (Number(bl.spommes) || 0);
  if (pommesGesamt >= 10) {
    const suess = (Number(bl.spommes) || 0) / pommesGesamt;
    const art = suess > 0.5 ? 'suess' : 'klassisch';
    const anteil = art === 'suess' ? suess : 1 - suess;
    out.push({
      id: 'beilage', art, anteil,
      gross: prozent(anteil, null, anteil < 1 ? 99 : 100),
      text: art === 'suess' ? TEXT.beilageSuess : TEXT.beilageKlassisch,
      extra: shop.dipTop && shop.dipTop.name ? 'Lieblingsdip: ' + shop.dipTop.name : null,
      quelle: QUELLE,
    });
  }

  const dp = shop.doppelt;
  if (dp && typeof dp.anteil === 'number' && dp.anteil >= 0.1 && (Number(shop.burger) || 0) >= 20) {
    // „Jeder 1.“ hieße „jeder Burger“; ab zwei Dritteln bleibt es bei „jeder 2.“
    const n = Math.max(2, Math.round(1 / dp.anteil));
    out.push({ id: 'doppelt', anteil: dp.anteil, n, gross: 'Jeder ' + n + '.', text: TEXT.doppelt, quelle: QUELLE });
  }

  const g = d && d.google;
  if (g && typeof g.rating === 'number' && typeof g.total === 'number' && g.rating >= 4.5 && g.total >= 20) {
    out.push({
      id: 'google', rating: g.rating, total: g.total,
      gross: komma(g.rating), text: 'aus ' + zahl(g.total) + ' Google-Bewertungen. Danke!',
    });
  }

  if (typeof e.highlight === 'string' && e.highlight.trim()) {
    out.push({ id: 'highlight', kicker: TEXT.highlight, gross: e.highlight.trim() });
  }

  out.push({ id: 'ende', jahr, gross: TEXT.ende, text: 'Wir sehen uns ' + (jahr + 1) + '.', extra: TEXT.handle });
  return out;
}

module.exports = {
  FELDER, MAX_ZAHL, MAX_HIGHLIGHT, MIN_BESTELLUNGEN, WOCHENTAGE, QUELLE,
  zahl, prozent, komma,
  standardJahr, erlaubteJahre, jahrAus,
  pruefeEingaben, eingabenFuerAntwort,
  kennzahlen, folien,
};
