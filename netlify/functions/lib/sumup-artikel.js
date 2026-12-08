/**
 * lib/sumup-artikel.js
 * ----------------------------------------------------------------------------
 * Burger Wrapped, Teil E: die Artikel der Truck-Zahlungen aus SumUp zählen.
 * Zweiter Durchgang im Jahresabgleich von lib/sumup-jahr.js: weiter() ruft
 * etappe(), sobald das Zählen in einer Etappe fertig ist, nichts offen hat
 * und die Frist der Etappe noch einen Abruf zulässt. Dazu die Zuordnung der Kassennamen zur Speisekarte (zuordnen) und die
 * Werte für Antwort und Folien. Getestet in werkzeug/wrapped-test.js mit
 * fetch-Attrappen.
 *
 * WAS GELESEN WIRD
 * ----------------
 * Dieselbe Liste wie beim Zählen: aufsteigend, oldest_time = produkte.bis
 * (sonst Jahresanfang), newest_time = dasselbe Ende wie das Zählen dieser
 * Etappe. Genommen wird nur, was das Zählen als Truck gezählt hat:
 * SUCCESSFUL, PAYMENT, im Jahresfenster, nicht ECOM, kein Gutschein, Pass
 * oder Catering (istGutscheinOderPass). Für jede dieser Zahlungen ein
 * Einzelabruf GET /v2.1/merchants/{code}/transactions?id=<id> (products[]),
 * in Wellen von höchstens GRENZEN.artikelParallel (6) gleichzeitig. Eine
 * Zahlung nach z.bis hat das Zählen noch nicht gesehen: sie wartet auf eine
 * spätere Etappe.
 *
 * SPEICHER (Zustand wrapped:sumup:<jahr>, Feld produkte, bleibt v 1)
 * ----------------------------------------------------------------
 *   produkte: {
 *     bis, amRand,                  eigener Lesezeiger, Muster wie beim Zählen
 *     zahlungen,                    geprüfte Truck-Zahlungen
 *     mitArtikeln, ohneArtikel,     mit bzw. ohne products
 *     fehlend,                      404 oder nach Fehlern übersprungen
 *     namen: { Katalogname: Stück }, andere (Stück aller übrigen Artikel),
 *     haengt: { code, n } | null,   Schutz gegen eine Zahlung, die immer scheitert
 *     fertig, offen }
 * Katalogname: der Name nach artikelName() beginnt mit einer Nummer (bis
 * drei Ziffern), einem Strich (Bindestrich, Halbgeviertstrich U+2013,
 * Geviertstrich U+2014) und dann einem Buchstaben oder einer Zahl mit
 * Buchstabe direkt dahinter („21 - 4er Wings“), oder zuordnen ordnet ihn
 * der Speisekarte zu (MENU oder ALIAS, Nummer vorn weg, so auch
 * „01. Classic Burger“ oder „Pommes“). Punkt und Doppelpunkt sind kein
 * Trenner: „12:30 Abholung Lisa“ oder „1. Runde Paul“ sind Freitext mit
 * möglichen Personendaten, „12 - 30 Abholung“ (Zahl ohne Buchstaben) ebenso.
 * Alles andere (Individueller Betrag,
 * frei getippte Texte, die Namen oder Notizen enthalten können) zählt nur
 * als Stück unter andere. Höchstens GRENZEN.artikelNamenMax (200) verschiedene Namen, darüber
 * hinaus andere. Keine IDs, keine Beträge, keine Beschreibungen. Ein
 * transaction_code steht nur in amRand und in haengt.code (die eine Zahlung,
 * die gerade scheitert).
 * NEU ANFANGEN nur mit den Artikeln: produkte im Blob auf null setzen. Der
 * Zähl-Stand bleibt, der nächste Abgleich liest die Artikel von vorn.
 *
 * ZEIGER, FEHLER, PAUSE
 * ---------------------
 * Der Zeiger rückt nur über den lückenlosen Anfang erfolgreicher Abrufe vor,
 * in der Reihenfolge der Liste; Zahlungen ohne Einzelabruf reicht er durch.
 *   404                  fehlend, es geht weiter
 *   Netz, Zeitablauf, 5xx, 408 und Antworten ohne JSON: einmal sofort wiederholt,
 *                        wenn die Frist noch GRENZEN.nochmalMinMs (1 s) hergibt.
 *                        Scheitert auch das, endet die Etappe dort, ohne
 *                        gespeicherten Fehler; die nächste Etappe macht dort
 *                        weiter. Scheitert dieselbe Zahlung (gleicher
 *                        transaction_code) als erste offene in GRENZEN.haengtMax
 *                        (3) Etappen, zählt sie als fehlend; die Ergebnisse
 *                        dahinter aus derselben Welle zählen mit, dann endet
 *                        die Etappe. Mitgezählt (haengt.n) wird eine Etappe
 *                        nur, wenn in ihr ein anderer Einzelabruf geantwortet
 *                        hat (ok oder 404), oder wenn die Zahlung die letzte
 *                        offene bis zum Zähl-Zeiger ist: keine Truck-Zahlung
 *                        mehr dahinter auf der Seite und keine Folgeseite, die
 *                        Liste dieser Etappe hat also geantwortet. Dann läuft
 *                        die Etappe nach dem Überspringen bis zum Ende der
 *                        Liste weiter; der Schaden bleibt auf diese eine
 *                        Zahlung begrenzt. Scheitert sonst alles (eine
 *                        Störung bei SumUp), bleibt die Zahlung stehen,
 *                        haengt bleibt, wie es ist (eine Störung macht keine
 *                        Zahlung schneller zu fehlend), und die
 *                        Browser-Schleife hält nach drei Schritten ohne
 *                        Fortschritt an.
 *   401/403              Fehler nicht_erlaubt, gespeichert (wie beim Zählen)
 *   andere 4xx           (400, 405, 410, 422 ..., nicht 408) Fehler abgelehnt, gespeichert:
 *                        vermutlich eine geänderte Schnittstelle, kein Aussetzer.
 *                        Beim Einzelabruf nur, wenn in der Etappe sonst nichts
 *                        geantwortet hat; antwortet SumUp sonst, zählt die
 *                        Zahlung wie 404 als fehlend, und es geht weiter.
 *                        Bei der Liste immer. Der nächste Abgleich versucht
 *                        es neu.
 *   429                  Etappe endet sofort; gespeichert wird der Stand
 *                        davor, die Rückgabe trägt pause: true (nie im Speicher)
 * Für die Liste selbst gilt dasselbe: Netz, Zeitablauf, 5xx, 408 oder eine Antwort
 * ohne JSON beenden die Etappe ohne gespeicherten Fehler (der Durchgang
 * braucht rund 70 Etappen, ein einzelner Aussetzer darf nicht alles
 * anhalten), 401/403 und 429 wie oben. Ist eine Zahlung älter als die
 * vorige (lauf.vorige, auch über Seiten), wird die Seite nicht übernommen und
 * der Fehler reihenfolge gespeichert.
 * Gespeichert wird mit etag (schreiben) nach jeder Seite und beim Abbruch.
 * Hat inzwischen ein anderer Abgleich gespeichert, gilt dessen Stand
 * (konflikt), gezählt wird nur einmal.
 * Haben die Artikel das Zählen eingeholt (gleiches bis, gleicher Rand), liest
 * die Etappe die Liste nicht noch einmal.
 * Randfälle wie beim Zählen: Zahlungen ohne transaction_code am Rand können
 * beim Fortsetzen doppelt zählen; mehr als amRandMax (500) Zahlungen in
 * derselben Millisekunde ebenso (beides praktisch ausgeschlossen).
 *
 * ZEIT
 * ----
 * Jede Seite und jede Welle holt ihre Frist aus frist() von sumup-jahr.js,
 * derselben wie beim Zählen: Restzeit bis zur festen Grenze von 8,5 s ab
 * Handlerstart abzüglich GRENZEN.speichernMs (600 ms), höchstens abrufMs,
 * inklusive Lesen des Körpers. Liegt die Restzeit unter abrufMinMs, beginnt
 * keine neue Seite und keine neue Welle (und weiter() ruft etappe() gar nicht
 * erst auf). Nach dem letzten Abruf folgt höchstens ein Speichern und, wenn
 * ein anderer Abgleich dazwischen gespeichert hat, das Lesen seines Stands:
 * Die 600 ms reichen dafür, die Etappe endet so auch mit Speichern
 * spätestens bei 8,5 s.
 *
 * ZUORDNUNG ZUR SPEISEKARTE (zuordnen; beim Auswerten, nie beim Speichern)
 * ------------------------------------------------------------------------
 * Nummer und Trenner vorn weg, dann normalisiert: klein, ß zu ss, Umlaute
 * ausgeschrieben, alles außer Buchstaben und Ziffern raus (Leerzeichen,
 * Bindestriche, Klammern). Erst gegen die normalisierten MENU-Namen, dann
 * gegen ALIAS. Steht veggie oder vegan im Namen und passt der Rest zu einem
 * Burger, gilt dessen -veg-Variante, falls es sie gibt. Getränke zählen auf
 * keiner Folie. unbekannt: Katalognamen ohne Treffer, nach anzeigeName
 * (ohne Nummer und Trenner vorn, Bindestrich statt Gedankenstrich; dieselbe
 * Regel gilt für probe.beispiele in sumup-jahr.js), gleiche Namen
 * zusammengezählt, häufigste zuerst. Das Admin-Tool zeigt sie, damit ALIAS
 * nach dem ersten Live-Lauf wächst.
 * ALIAS enthält nur Namen, die in SumUp gesehen wurden; nichts geraten.
 *
 * BEKANNTE GRENZEN (bewusst so gelassen)
 * --------------------------------------
 * Rollback auf 02110ef: normal() dort kennt produkte nicht und baut den
 * Zustand ohne das Feld neu auf. Beim nächsten Speichern des alten Codes ist
 * produkte weg; nach dem Wiedereinspielen liest der Artikel-Durchgang von
 * vorn (rund 70 Etappen). Der Zähl-Stand bleibt.
 * Umbenennungen in der Speisekarte: zuordnen vergleicht Namen, nicht
 * Nummern. Heißt ein Gericht in speisekarte.js anders als in der Kasse,
 * landet der alte Kassenname unter unbekannt, bis ALIAS ihn kennt. Namen,
 * die nur über die Speisekarte als Katalogname gelten (ohne Nummer wie
 * „Pommes“ oder mit Punkt oder Doppelpunkt wie „01. Classic Burger“), hängen
 * an der Speisekarte: passt so ein Name nach einer Umbenennung nicht mehr,
 * zählen neue Zahlungen ihn unter andere, und normalProdukte lässt den
 * gespeicherten Eintrag beim nächsten Lesen ganz weg. Ein ALIAS-Eintrag für
 * den alten Namen verhindert beides.
 * ----------------------------------------------------------------------------
 */

const sj = require('./sumup-jahr');
const bw = require('./burger-wrapped');

let SK = null;
try { SK = require('../../../speisekarte.js'); } catch (e) { SK = null; }

// Katalogname: Nummer, Strich (Bindestrich, U+2013, U+2014), dann ein Buchstabe oder eine
// Zahl mit Buchstabe direkt dahinter („21 - 4er Wings“). Punkt und Doppelpunkt zählen nicht:
// „12:30 Abholung Lisa“ oder „1. Runde Paul“ sind Freitext, „12 - 30 Abholung“ ebenso.
const KATALOG = /^\d{1,3}\s*[-\u2013\u2014]\s*(?:\p{L}|\d+\p{L})/u;
const NUMMER = /^\d{1,3}\s*[-\u2013\u2014.:]\s*/;
const UNBEKANNT_MAX = 10;   // so viele nicht zugeordnete Namen in der Antwort
/* 4xx, die kein Aussetzer sind (400, 405, 410, 422 ...): vermutlich eine geänderte
   Schnittstelle. 401/403 (nicht_erlaubt), 404 (fehlend) und 429 (pause) haben eigene Wege;
   408 (Request Timeout) ist ein Aussetzer wie ein Zeitablauf oder 5xx. */
const unerwartet = (status) => status >= 400 && status < 500 && [401, 403, 404, 408, 429].indexOf(status) === -1;

/** Name für die Anzeige im Admin-Tool (unbekannt und probe.beispiele): erst
    artikelName, dann Nummer und Trenner vorn weg, Bindestrich statt
    Gedankenstrich. Bleibt nach der Nummer nichts, der ganze Name. */
function anzeigeName(roh) {
  const name = sj.artikelName(roh);
  const strich = (s) => s.replace(/[\u2013\u2014]/g, '-');
  return strich(name.replace(NUMMER, '')) || strich(name);
}

/** In SumUp gesehene Namen (Stand 08.12.2026), die nicht schon wie in der Speisekarte heißen */
const ALIAS = {
  'cheese burger': 'cheese',
  'chili cheese burger': 'chilicheese',
  '6er nuggets': 'nug6',
  '9er nuggets': 'nug9',
  '20er nuggets': 'nug20',
  'süßkartoffel': 'spommes',
  'menü pommes': 'pommes',            // Menü-Aufschlag: der Burger steht als eigene Zeile daneben
  'menü süßkartoffel': 'spommes',
  'double patty': 'extra-double',     // Extra, im Shop extra-double
  'veggie burger': 'classic-veg',     // eigener Kassenartikel, im Shop die Veggie-Variante des Classic
};

/** Kassenartikel ohne Eintrag in der Speisekarte (Specials und Aktionen, Stand 08.12.2026)
    mit ihrem Inhalt je Stück. Burger darin zählen in die Summe, aber in keine Top 3. */
const SONDER = {
  'kayseri burger': { burger: 1 },
  'ramazan menü': { burger: 1, pommes: 1, getraenke: 1 },   // Aktion: Burger, Pommes, Fritz, Datteln
  'hicret': { burger: 1, pommes: 1 },                        // Abrechnung für die Gemeinde Hicret
};

/* ---------------- Namen ---------------- */

/** klein, ß zu ss, Umlaute ausgeschrieben, nur Buchstaben und Ziffern */
function norm(s) {
  return String(s == null ? '' : s).normalize('NFC').toLowerCase()
    .replace(/ß/g, 'ss').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}
const ALIAS_N = new Map(Object.keys(ALIAS).map((k) => [norm(k), ALIAS[k]]));
const SONDER_N = new Map(Object.keys(SONDER).map((k) => [norm(k), SONDER[k]]));

const verzeichnisse = new WeakMap();
/** normalisierte MENU-Namen -> id und id -> Eintrag, einmal je Speisekarte */
function verzeichnis(sk) {
  const karte = sk && Array.isArray(sk.MENU) ? sk : SK;
  if (!karte || !Array.isArray(karte.MENU)) return { name: new Map(), kat: {} };
  let v = verzeichnisse.get(karte);
  if (v) return v;
  v = { name: new Map(), kat: {} };
  for (const m of karte.MENU) {
    v.kat[m.id] = m;
    const n = norm(m.name);
    if (n && !v.name.has(n)) v.name.set(n, m.id);   // „Classic Burger“ vor „Classic Burger (Veggie/Vegan)“
  }
  verzeichnisse.set(karte, v);
  return v;
}

/** Name aus dem SumUp-Katalog? Sonst zählt er nur als Stück unter andere.
    Nummer, Strich und Buchstabe oder Zahl mit Buchstabe (KATALOG) oder ein
    Name, den zuordnen der Speisekarte zuordnet (idVon, so auch „01. Classic Burger“). */
function istKatalogname(name, sk) {
  const n = sj.artikelName(name);
  if (!n) return false;
  return KATALOG.test(n) || idVon(n, verzeichnis(sk)) !== null;
}

/** id der Speisekarte (oder extra-double) für einen Kassennamen, sonst null */
function idVon(name, v) {
  const n = norm(String(name).replace(NUMMER, ''));
  if (!n) return null;
  const direkt = v.name.get(n) || ALIAS_N.get(n);
  if (direkt) return direkt;
  if (/veggie|vegan/.test(n)) {
    const rest = n.replace(/veggie|vegan/g, '');
    const b = v.name.get(rest) || ALIAS_N.get(rest);
    if (b && v.kat[b] && v.kat[b].cat === 'burger' && v.kat[b + '-veg']) return b + '-veg';
  }
  return null;
}

/**
 * Gezählte Namen auf die Speisekarte verteilen (rein).
 * @returns {{ burger: object, pommes: number, spommes: number, dips: object,
 *             extraDouble: number, nuggets: number, getraenke: number, burgerSonder: number,
 *             unbekannt: string[] }}
 */
function zuordnen(namen, sk) {
  const v = verzeichnis(sk);
  const out = { burger: {}, pommes: 0, spommes: 0, dips: {}, extraDouble: 0, nuggets: 0, getraenke: 0, burgerSonder: 0, unbekannt: [] };
  const offen = new Map();
  const quelle = namen && typeof namen === 'object' ? namen : {};
  for (const roh of Object.keys(quelle)) {
    const stk = Math.round(Number(quelle[roh]));
    if (!Number.isFinite(stk) || stk <= 0) continue;
    const name = sj.artikelName(roh);
    if (!name) continue;
    const id = idVon(name, v);
    const m = id ? v.kat[id] : null;
    if (id === 'extra-double') out.extraDouble += stk;
    else if (id === 'pommes') out.pommes += stk;
    else if (id === 'spommes') out.spommes += stk;
    else if (m && m.cat === 'burger') out.burger[id] = (out.burger[id] || 0) + stk;
    else if (m && m.cat === 'dips') out.dips[id] = (out.dips[id] || 0) + stk;
    else if (m && m.cat === 'drinks') out.getraenke += stk;
    else if (m && /^nug/.test(id)) out.nuggets += stk;
    else if (!m && SONDER_N.has(norm(name.replace(NUMMER, '')))) {
      const inhalt = SONDER_N.get(norm(name.replace(NUMMER, '')));
      out.burgerSonder += stk * (inhalt.burger || 0);
      out.pommes += stk * (inhalt.pommes || 0);
      out.getraenke += stk * (inhalt.getraenke || 0);
    }
    else if (!m) {
      const zeigen = anzeigeName(name);
      offen.set(zeigen, (offen.get(zeigen) || 0) + stk);
    }
    // Treffer ohne Folie (z. B. eine neue Beilage) zählt nirgends, ist aber nicht unbekannt
  }
  out.unbekannt = [...offen].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((x) => x[0]);
  return out;
}

/* ---------------- Zustand ---------------- */

function leerProdukte() {
  return {
    bis: null, amRand: [], zahlungen: 0, mitArtikeln: 0, ohneArtikel: 0, fehlend: 0,
    namen: {}, andere: 0, haengt: null, fertig: false, offen: false,
  };
}
const zahlOk = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
const eigen = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** Gespeichertes produkte prüfen; null bleibt null (Artikel neu anfangen).
    sk: Speisekarte (Vorgabe speisekarte.js), grenzen: einzelne GRENZEN
    überschreiben (Vorgabe sj.GRENZEN); beides wie in der Etappe */
function normalProdukte(roh, sk, grenzen) {
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return null;
  const G = Object.assign({}, sj.GRENZEN, grenzen || {});
  const p = leerProdukte();
  p.bis = typeof roh.bis === 'string' && Number.isFinite(Date.parse(roh.bis)) ? roh.bis : null;
  p.amRand = Array.isArray(roh.amRand) ? roh.amRand.filter((c) => typeof c === 'string' && c && c.length <= 40).slice(0, G.amRandMax) : [];
  for (const f of ['zahlungen', 'mitArtikeln', 'ohneArtikel', 'fehlend', 'andere']) p[f] = zahlOk(roh[f]);
  if (roh.namen && typeof roh.namen === 'object' && !Array.isArray(roh.namen)) {
    let n = 0;
    for (const k of Object.keys(roh.namen)) {
      if (n >= G.artikelNamenMax) break;
      const w = roh.namen[k];
      if (!Number.isInteger(w) || w <= 0 || sj.artikelName(k) !== k || !istKatalogname(k, sk)) continue;
      p.namen[k] = w;
      n++;
    }
  }
  const h = roh.haengt;
  if (h && typeof h === 'object' && typeof h.code === 'string' && h.code.length <= 40 && Number.isInteger(h.n) && h.n >= 1) p.haengt = { code: h.code, n: Math.min(h.n, 99) };
  p.fertig = roh.fertig === true;
  p.offen = roh.offen === true;
  return p;
}

/** 'nie' | 'laeuft' | 'fertig' | 'fehler'. Ohne produkte „laeuft“, sobald das
    Zählen fertig ist: Der Artikel-Durchgang beginnt in der nächsten Etappe. */
function zustandVon(z) {
  const p = z && z.produkte;
  // Zählen fertig, Artikel noch nicht begonnen (in der Etappe blieb keine Zeit): laeuft
  if (!p) return z && z.fertig && !z.offen && !z.fehler ? 'laeuft' : 'nie';
  if (z.fehler) return 'fehler';
  return p.fertig && !p.offen ? 'fertig' : 'laeuft';
}

/* ---------------- Ein Einzelabruf ---------------- */

/** { art: 'ok', liste } | { art: 'fehlend', antwort? } | { art: 'verboten' | 'pause' | 'abgelehnt' | 'fehler' }
    antwort: SumUp hat geantwortet (404), die Zahlung fehlt dort wirklich */
async function einzeln(o, e, fristMs) {
  if (!e.id) return { art: 'fehlend' };
  try {
    const { res, daten } = await sj.mitFrist(o.holen, sj.einzelUrl(o.merchant, e.id), o.apiKey, fristMs);
    if (!res) return { art: 'fehler' };
    if (res.status === 404) return { art: 'fehlend', antwort: true };
    if (res.status === 401 || res.status === 403) return { art: 'verboten' };
    if (res.status === 429) return { art: 'pause' };
    if (unerwartet(res.status)) return { art: 'abgelehnt' };
    if (!res.ok || !daten || typeof daten !== 'object') return { art: 'fehler' };
    return { art: 'ok', liste: sj.produktListe(daten) };
  } catch (err) {
    return { art: 'fehler' };   // Netz oder Zeitablauf
  }
}

/** Artikel einer Zahlung in produkte einrechnen: nur Katalognamen mit Stück */
function zaehlen(P, liste, sk, G) {
  P.zahlungen++;
  if (liste.length) P.mitArtikeln++; else P.ohneArtikel++;
  let verschieden = Object.keys(P.namen).length;
  for (const a of liste) {
    if (!istKatalogname(a.name, sk)) { P.andere += a.stueck; continue; }
    if (!eigen(P.namen, a.name)) {
      if (verschieden >= G.artikelNamenMax) { P.andere += a.stueck; continue; }
      P.namen[a.name] = 0;
      verschieden++;
    }
    P.namen[a.name] += a.stueck;
  }
}

const gleicheCodes = (a, b) => a.length === b.length && a.every((c) => b.indexOf(c) !== -1);

/* ---------------- Eine Etappe ---------------- */

/**
 * Artikel-Durchgang einer Etappe. Aufgerufen von sumup-jahr.js weiter(),
 * wenn das Zählen fertig ist und nichts offen hat.
 * @param {object} c  { o, G, key, stand, z, fenster, ende, frist, zeitstempel }
 *   o: Optionen von weiter() (store, holen, merchant, apiKey, jahr, sk),
 *   stand: etag-Stand für schreiben(), z: gespeicherter Zustand nach dem Zählen,
 *   frist: Frist je Abruf, endet GRENZEN.speichernMs vor der Grenze der Etappe
 * @returns {Promise<{ zustand: object, konflikt?: true, pause?: true }>}
 */
async function etappe(c) {
  const { o, G, key, stand, fenster, ende, frist } = c;
  const sk = o.sk && Array.isArray(o.sk.MENU) ? o.sk : SK;
  let z = c.z;
  const zBisMs = z.bis ? Date.parse(z.bis) : -Infinity;
  const k = JSON.parse(JSON.stringify(z));
  let geaendert = false;
  if (!k.produkte) { k.produkte = leerProdukte(); geaendert = true; }
  const P = k.produkte;

  const speichern = async () => {
    k.aktualisiert = c.zeitstempel();
    if (await sj.schreiben(o.store, key, k, stand)) { geaendert = false; z = k; return null; }
    return { zustand: sj.normal((await sj.lesen(o.store, key)).data, o.jahr, { sk, grenzen: G }), konflikt: true };
  };
  const fertigMit = async (extra) => (await speichern()) || Object.assign({ zustand: k }, extra || {});
  const fehler = (code) => { k.fehler = code; return fertigMit(); };
  // Etappe endet ohne Fehler: Stand bleibt, die nächste macht weiter
  const aufhoeren = async (extra) => {
    if (!P.offen) { P.offen = true; geaendert = true; }
    if (!geaendert) return Object.assign({ zustand: z }, extra || {});
    return Object.assign(await fertigMit(), extra || {});
  };

  // Eingeholt: der Zeiger steht da, wo das Zählen steht
  if (P.bis === z.bis && gleicheCodes(P.amRand, z.amRand)) {
    if (P.fertig && !P.offen && !geaendert) return { zustand: z };
    P.fertig = true;
    P.offen = false;
    return fertigMit();
  }

  const ruecken = (e) => {
    const bisMs = P.bis ? Date.parse(P.bis) : -Infinity;
    if (e.ms > bisMs) { P.bis = new Date(e.ms).toISOString(); P.amRand = []; }
    if (e.code && P.amRand.length < G.amRandMax && P.amRand.indexOf(e.code) === -1) P.amRand.push(e.code);
    if (P.haengt && P.haengt.code === e.code) P.haengt = null;
    geaendert = true;
  };

  const lauf = { vorige: -Infinity };
  let url = sj.listeUrl(o.merchant, P.bis ? Date.parse(P.bis) : fenster.von, ende - 1);
  let seiten = 0;
  // Hat in dieser Etappe irgendein Einzelabruf geantwortet (ok oder 404)? Nur dann darf
  // eine hängende Zahlung übersprungen werden.
  let antwort = false;
  while (url && seiten < G.seitenMax) {
    const fristMs = frist();
    if (!fristMs) break;
    seiten++;
    let res, daten;
    try {
      ({ res, daten } = await sj.mitFrist(o.holen, url, o.apiKey, fristMs));
    } catch (e) {
      console.error('sumup-artikel: Liste nicht erreichbar, weiter in der nächsten Etappe');
      return aufhoeren();
    }
    if (res.status === 401 || res.status === 403) {
      console.error('sumup-artikel: SumUp verweigert das Lesen (' + res.status + ')');
      return fehler('nicht_erlaubt');
    }
    if (res.status === 429) {
      console.error('sumup-artikel: SumUp bremst (429)');
      return aufhoeren({ pause: true });
    }
    if (unerwartet(res.status)) {
      console.error('sumup-artikel: Liste antwortet ' + res.status + ', Schnittstelle geändert?');
      return fehler('abgelehnt');
    }
    if (!res.ok || !daten || typeof daten !== 'object') {
      console.error('sumup-artikel: Liste antwortet ' + res.status + ', weiter in der nächsten Etappe');
      return aufhoeren();
    }
    const items = Array.isArray(daten.items) ? daten.items : [];
    // Reihenfolge zuerst: eine falsche Seite wird gar nicht übernommen
    for (const t of items) {
      const ms = t && typeof t === 'object' ? Date.parse(t.timestamp) : NaN;
      if (!Number.isFinite(ms)) continue;
      if (ms < lauf.vorige) {
        console.error('sumup-artikel: Zahlungen nicht in aufsteigender Reihenfolge');
        return fehler('reihenfolge');
      }
      lauf.vorige = ms;
    }

    // Was das Zählen als Truck gezählt hat, in der Reihenfolge der Liste
    const bisMs = P.bis ? Date.parse(P.bis) : -Infinity;
    const reihe = [];
    let schluss = false;
    for (const t of items) {
      if (!t || typeof t !== 'object') continue;
      if (t.status !== 'SUCCESSFUL') continue;
      if (t.type != null && t.type !== 'PAYMENT') continue;
      const ms = Date.parse(t.timestamp);
      if (!Number.isFinite(ms)) continue;
      if (ms >= fenster.bis || ms > zBisMs) { schluss = true; break; }   // Folgejahr oder vom Zählen noch nicht gesehen
      if (ms < fenster.von) continue;
      const code = typeof t.transaction_code === 'string' ? t.transaction_code.slice(0, 40) : '';
      if (ms < bisMs) continue;
      if (ms === bisMs && code && P.amRand.indexOf(code) !== -1) continue;
      const truck = t.payment_type !== 'ECOM' && !sj.istGutscheinOderPass(t.product_summary);
      reihe.push({ ms, code, truck, id: truck && typeof t.id === 'string' && t.id ? t.id : null });
    }
    const naechste = schluss ? null : sj.folgeUrl(o.merchant, daten.links);
    // Index der letzten Truck-Zahlung dieser Seite; ohne Folgeseite ist sie die letzte offene
    // Zahlung bis zum Zähl-Zeiger
    let letzterTruck = -1;
    reihe.forEach((e, x) => { if (e.truck) letzterTruck = x; });

    // Wellen: höchstens artikelParallel Einzelabrufe gleichzeitig
    let i = 0, stopp = null;
    while (i < reihe.length && !stopp) {
      while (i < reihe.length && !reihe[i].truck) ruecken(reihe[i++]);
      if (i >= reihe.length) break;
      const fristW = frist();
      if (!fristW) { stopp = 'zeit'; break; }
      const welle = [];
      let j = i;
      for (; j < reihe.length && welle.length < G.artikelParallel; j++) if (reihe[j].truck) welle.push(reihe[j]);
      const erg = await Promise.all(welle.map((e) => einzeln(o, e, fristW)));
      // Vorübergehend gescheitert (Netz, Zeitablauf, 5xx, 408): einmal sofort wiederholen,
      // wenn die Frist noch mindestens nochmalMinMs hergibt
      const nochmal = [];
      erg.forEach((r, x) => { if (r.art === 'fehler') nochmal.push(x); });
      const fristN = nochmal.length ? frist() : 0;
      if (fristN >= G.nochmalMinMs) {
        const zweite = await Promise.all(nochmal.map((x) => einzeln(o, welle[x], fristN)));
        nochmal.forEach((x, y) => { erg[x] = zweite[y]; });
      }
      if (erg.some((r) => r.art === 'ok' || r.antwort)) antwort = true;
      let w = 0, uebersprungen = false;
      for (let x = i; x < j && !stopp; x++) {
        const e = reihe[x];
        if (!e.truck) { ruecken(e); continue; }
        const r = erg[w++];
        if (r.art === 'ok') { zaehlen(P, r.liste, sk, G); ruecken(e); continue; }
        if (r.art === 'fehlend') { P.zahlungen++; P.fehlend++; ruecken(e); continue; }
        if (r.art === 'verboten' || r.art === 'pause') { stopp = r.art; break; }
        if (r.art === 'abgelehnt') {
          // Unerwartete 4xx: abgelehnt nur, wenn in dieser Etappe sonst nichts geantwortet hat
          // (dann vermutlich eine geänderte Schnittstelle). Antwortet SumUp sonst, betrifft es
          // nur diese Zahlung: fehlend wie 404, der Durchgang geht weiter (2-%-Regel für die Folien)
          if (!antwort) { stopp = 'abgelehnt'; break; }
          console.error('sumup-artikel: eine Zahlung mit unerwarteter 4xx-Antwort, sie zählt als fehlend');
          P.zahlungen++;
          P.fehlend++;
          ruecken(e);
          continue;
        }
        // Netz, Zeitablauf, 5xx, 408: die erste offene Zahlung scheitert. Die Etappe zählt für
        // haengt nur, wenn in ihr ein anderer Einzelabruf geantwortet hat; scheitert alles,
        // ist SumUp gestört und nicht diese eine Zahlung (haengt bleibt, wie es ist).
        // Ausnahme: Ist sie die letzte offene Zahlung bis zum Zähl-Zeiger, gibt es keinen
        // anderen Abruf mehr; ohne sie bliebe der Durchgang für immer offen
        const letzte = !naechste && x === letzterTruck;
        if (!antwort && !letzte) { stopp = 'fehler'; break; }
        const n = Math.min(P.haengt && P.haengt.code === e.code ? P.haengt.n + 1 : 1, G.haengtMax);
        if (n >= G.haengtMax) {
          console.error('sumup-artikel: eine Zahlung scheitert zum ' + n + '. Mal, sie zählt als fehlend');
          P.zahlungen++;
          P.fehlend++;
          P.haengt = null;
          ruecken(e);
          if (!letzte) uebersprungen = true;   // die letzte: weiter bis zum Ende der Liste
          continue;
        }
        if (!P.haengt || P.haengt.code !== e.code || P.haengt.n !== n) { P.haengt = { code: e.code, n }; geaendert = true; }
        stopp = 'fehler';
      }
      if (!stopp && uebersprungen) stopp = 'fehler';
      i = j;
    }
    if (stopp === 'verboten') {
      console.error('sumup-artikel: SumUp verweigert den Einzelabruf');
      return fehler('nicht_erlaubt');
    }
    if (stopp === 'abgelehnt') {
      console.error('sumup-artikel: Einzelabruf mit unerwarteter 4xx-Antwort, Schnittstelle geändert?');
      return fehler('abgelehnt');
    }
    if (stopp === 'pause') {
      console.error('sumup-artikel: SumUp bremst (429)');
      return aufhoeren({ pause: true });
    }
    if (stopp) return aufhoeren();

    // Seite vollständig
    P.offen = !!naechste;
    if (!naechste) P.fertig = true;
    const konflikt = await speichern();
    if (konflikt) return konflikt;
    url = naechste;
  }
  if (url) return aufhoeren();   // Zeit oder Seitenzahl aufgebraucht
  return { zustand: z };
}

/* ---------------- Antwort und Auswertung ---------------- */

const truckVon = (z) => { const a = z && z.anzahl; return a ? (a.POS || 0) + (a.CASH || 0) + (a.sonst || 0) : 0; };

/** Für den Browser: Fortschritt, Ziel, Burger und Pommes, höchstens 10 nicht
    zugeordnete Namen. gilt: die Folien nehmen die SumUp-Zahlen (dieselbe
    Regel wie in lib/burger-wrapped.js, kasseGilt), das Admin-Tool zeigt dann
    die Platzhalter. fehlend: geprüfte Zahlungen ohne Artikel (404 oder
    übersprungen). Keine Codes, keine IDs. z: normalisierter Zustand */
function fuerAntwort(z, sk) {
  const p = z && z.produkte;
  if (!p) return { zustand: zustandVon(z), fertig: false, gilt: false, zahlungen: 0, fehlend: 0, truck: truckVon(z), burger: 0, pommes: 0, unbekannt: [] };
  const zu = zuordnen(p.namen, sk);
  const burger = Object.keys(zu.burger).reduce((s, id) => s + zu.burger[id], 0);
  return {
    zustand: zustandVon(z),
    fertig: p.fertig,
    gilt: bw.kasseGilt({ fertig: p.fertig, burger, zahlungen: p.zahlungen, fehlend: p.fehlend }),
    zahlungen: p.zahlungen,
    fehlend: p.fehlend,
    truck: truckVon(z),
    burger,
    pommes: zu.pommes + zu.spommes,
    unbekannt: zu.unbekannt.slice(0, UNBEKANNT_MAX),
  };
}

/** Für die Folien (lib/burger-wrapped.js kassenArtikel): null ohne Artikel */
function auswertung(roh, sk) {
  if (!roh || typeof roh !== 'object') return null;
  const z = sj.normal(roh, roh.jahr, { sk });
  if (!z.produkte) return null;
  return { fertig: z.produkte.fertig, zahlungen: z.produkte.zahlungen, fehlend: z.produkte.fehlend, zuordnung: zuordnen(z.produkte.namen, sk) };
}

module.exports = {
  ALIAS,
  norm, istKatalogname, zuordnen, anzeigeName,
  leerProdukte, normalProdukte, zustandVon,
  etappe, fuerAntwort, auswertung,
};
