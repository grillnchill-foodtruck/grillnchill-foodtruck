/**
 * lib/sumup-jahr.js
 * ----------------------------------------------------------------------------
 * Liest die Zahlungen eines Jahres aus SumUp und macht daraus reine Zählwerte
 * für das Burger Wrapped (burger-wrapped.js, POST { jahr, sumup: 'weiter' }).
 * fetch (holen) und Speicher kommen als Argument herein; getestet in
 * werkzeug/wrapped-test.js mit Attrappen.
 *
 * WAS GEZÄHLT WIRD
 * ----------------
 * GET https://api.sumup.com/v2.1/merchants/{code}/transactions/history,
 * aufsteigend, nur erfolgreiche Zahlungen (statuses[]=SUCCESSFUL,
 * types[]=PAYMENT; die Logik prüft beides noch einmal selbst).
 *   Truck  = alle Zahlarten außer ECOM (Terminal POS, bar erfasst CASH, Rest)
 *   Gesamt = Truck + ECOM
 * Gutschein- und Pass-Käufe sowie Catering-Anzahlungen zählen nie (Beschreibung
 * aus giftcard-checkout.js, burger-pass.js und catering-angebot.js). Online bestellt und bar oder am Terminal bezahlt landet
 * als CASH oder POS, online bezahlt als ECOM: jede Bestellung zählt einmal.
 * Tag, Stunde und Wochentag in Europe/Berlin; das Jahr läuft vom 1.1. 00:00
 * bis 31.12. 24:00 Berliner Zeit.
 *
 * ZUSTAND (Store 'cockpit', Schlüssel wrapped:sumup:<jahr>)
 * ---------------------------------------------------------
 *   { v: 1, jahr, bis, amRand, anzahl: { POS, CASH, ECOM, sonst },
 *     tage: { 'YYYY-MM-DD': [gesamt, truck] }, stunden: [24, nur Truck],
 *     wochentage: [7, gesamt], produkte, probe, fertig, offen,
 *     aktualisiert, fehler }
 * produkte ist null, bis der Artikel-Durchgang (lib/sumup-artikel.js) zum
 * ersten Mal läuft; Aufbau und Prüfung stehen dort. normal() behält und
 * prüft produkte. Nur die Artikel neu zählen: produkte im Blob auf null
 * setzen, alles andere bleibt (v bleibt 1, der Zähl-Stand beginnt nicht neu).
 * Nichts davon ist roh aus SumUp: keine IDs, keine Mails, keine Beträge,
 * keine Beschreibungen. Einzige Ausnahme sind die transaction_code-Werte in
 * amRand (Zahlungen genau zur Zeit bis), damit sie beim Fortsetzen nicht
 * doppelt zählen. Der Link zur nächsten Seite wird nicht gespeichert: Er
 * trägt mit oldest_ref eine SumUp-Kennung.
 *
 * ETAPPEN UND DOPPELTES ZÄHLEN
 * ----------------------------
 * Eine Etappe beginnt nach GRENZEN.zeitMs keine neue Seite mehr und
 * speichert nach jeder Seite. Jeder Abruf endet spätestens
 * GRENZEN.speichernMs vor etappeMs (8,5 s ab Handlerstart): So endet die
 * Etappe samt Speichern (und bei Konflikt Lesen) spätestens bei 8,5 s, beim
 * Zählen wie im Artikel-Durchgang. Innerhalb der Etappe folgt sie links rel=next; jede neue Etappe
 * beginnt mit oldest_time = bis und überspringt Zahlungen mit
 * timestamp === bis, deren transaction_code in amRand steht. Gespeichert wird
 * mit etag (getWithMetadata + onlyIfMatch, beim ersten Mal onlyIfNew). Laufen
 * zwei Abgleiche gleichzeitig, verliert einer beim Speichern und gibt den
 * gespeicherten Stand zurück; gezählt wird nur einmal.
 * fertig: das Jahr wurde einmal bis zum Ende gelesen (bleibt danach true,
 * spätere Abgleiche holen nur das Neue ab bis). offen: die letzte Etappe
 * endete vor der letzten Seite.
 * Gelesen werden nur fertige Tage: das Ende des Abrufs ist die Berliner
 * Mitternacht von heute (im Vorjahr das Jahresende). Zahlungen, die erst
 * später SUCCESSFUL werden oder nachgereicht werden, werden so beim nächsten
 * Abgleich nicht übersprungen.
 * REIHENFOLGE: Die Zählung setzt aufsteigende Zahlungen voraus (alles vor bis
 * gilt als gezählt). Ist innerhalb einer Etappe, auch über Seiten hinweg, eine
 * Zahlung älter als die vorige, wird die Seite nicht übernommen und der Fehler
 * 'reihenfolge' gespeichert. Fehlt Schlüssel oder Händlercode, steht dort
 * 'nicht_eingerichtet'.
 *
 * ARTIKEL-PROBE
 * -------------
 * Nur beim ersten Abgleich eines Jahres: Das Jahr bis zum Start wird in 20
 * gleich lange Fächer geteilt; je Fach wird die erste Truck-Zahlung einzeln
 * abgerufen (höchstens 4 gleichzeitig) und nur festgehalten, ob sie Artikel
 * trägt, dazu höchstens 15 Artikelnamen mit Stückzahl. In der Antwort stehen
 * sie nach anzeigeName (lib/sumup-artikel.js): ohne Nummer und Trenner vorn,
 * Bindestrich statt Gedankenstrich, gleiche Namen zusammengezählt.
 *
 * ARTIKEL-DURCHGANG (Teil E, lib/sumup-artikel.js)
 * ------------------------------------------------
 * Ist das Zählen in einer Etappe fertig und hat nichts offen (fertig, nicht
 * offen, kein fehler), holt in derselben Etappe ein zweiter Durchgang für
 * jede gezählte Truck-Zahlung die Artikel einzeln ab und zählt sie unter
 * produkte. Ist das Zählen noch offen, kommt er in dieser Etappe nicht dran,
 * ebenso wenig, wenn die Frist der Etappe (siehe oben) keinen Abruf mehr
 * zulässt: Dann speichert er nichts, die nächste Etappe beginnt mit ihm.
 * Er nutzt die Hilfen von hier (mitFrist, listeUrl, folgeUrl, lesen,
 * schreiben, artikelName, istGutscheinOderPass, normal) und dieselbe Frist.
 * Bringt das Zählen neue Zahlungen, setzt es produkte.offen in seinem
 * eigenen Speichern: Die Artikel gelten dann als „laeuft“, auch wenn in der
 * Etappe keine Zeit mehr für sie bleibt.
 * 429 von SumUp beendet die Etappe mit pause: true (nur in der Rückgabe),
 * beim Zählen wie im Artikel-Durchgang; gespeichert bleibt der Stand davor.
 *
 * GRENZEN (o.grenzen überschreibt einzelne Werte, nur für Tests)
 * -------
 * zeitMs, etappeMs, abrufMs, abrufMinMs: Zeitrahmen einer Etappe, siehe oben
 * speichernMs: so viel Zeit vor etappeMs halten Zählen und Artikel-Durchgang
 *   fürs Speichern frei (setJSON und bei Konflikt noch ein Lesen, Blobs je
 *   rund 100 bis 250 ms): Kein Abruf endet später als 7,9 s.
 * seite, seitenMax, leerMax, leerZugabeMs: Seiten der Liste
 * probe, probeParallel, namenMax: Artikel-Probe beim ersten Abgleich
 * amRandMax: höchstens so viele Codes am Rand
 * artikelParallel: Einzelabrufe je Welle im Artikel-Durchgang (6)
 * artikelNamenMax: höchstens so viele verschiedene Katalognamen in produkte
 * nochmalMinMs: ein Einzelabruf, der vorübergehend scheitert (Netz,
 *   Zeitablauf, 5xx), wird einmal sofort wiederholt, wenn die Frist dafür
 *   noch mindestens so lang ist (1 s; ein Einzelabruf braucht sonst rund
 *   0,2 bis 0,5 s).
 * fehlendMaxAnteil: höchstens so viel Anteil der geprüften Zahlungen darf
 *   fehlend sein (404 oder übersprungen), sonst nehmen die Folien die
 *   SumUp-Artikel nicht (kasseGilt in lib/burger-wrapped.js). Einzelne
 *   fehlende Zahlungen ändern Burger und Pommes kaum; 2 % sind dafür schon
 *   großzügig. Mehr deutet auf eine Störung oder eine geänderte Schnittstelle
 *   bei SumUp, dann wären die Zahlen zu niedrig, und Kubis Eingabe gilt.
 * haengtMax: so oft darf dieselbe Zahlung als erste offene scheitern, dann
 *   zählt sie als fehlend. Mit zählen nur Etappen, in denen ein anderer
 *   Einzelabruf geantwortet hat oder sie die letzte offene Zahlung bis zum
 *   Zähl-Zeiger ist; bei einer Störung bleibt n, wie es ist. Gekoppelt an die Browser-Schleife in
 *   admin-wrapped.js (sumupLos): Die hält beim dritten Schritt ohne
 *   Fortschritt an („dreimal nichts dazu“) und wartet nach einem Schritt ohne
 *   Fortschritt 2 s. Ohne Fortschritt bleiben höchstens haengtMax - 1
 *   Schritte, haengtMax darf also nicht über 3 steigen, sonst hält die
 *   Schleife an, bevor die Zahlung als fehlend zählt. werkzeug/wrapped-test.js
 *   prüft beide Seiten (haengtMax und die Zahl im Admin-Skript).
 * ----------------------------------------------------------------------------
 */

const tw = require('./tageswerte');

const API = 'https://api.sumup.com/v2.1/merchants/';
const GRENZEN = {
  zeitMs: 5500,        // danach keine neue Seite mehr beginnen (Function-Limit 10 s)
  etappeMs: 8500,      // feste Obergrenze für die ganze Etappe ab Handlerstart, inklusive Speichern
  abrufMs: 3000,       // Frist je Abruf bei SumUp (höchstens; sonst die Restzeit der Etappe)
  abrufMinMs: 800,     // weniger Restzeit: keinen neuen Abruf beginnen
  seite: 100,          // limit je Seite
  seitenMax: 60,       // Sicherung gegen endlose Links
  leerMax: 3,          // Seiten ohne Neues, die über das Zeitbudget hinaus noch geholt werden ...
  leerZugabeMs: 500,   // ... aber nur in dieser Zugabe (und nie über die Frist der Etappe hinaus)
  probe: 20,           // Einzelabrufe beim ersten Abgleich
  probeParallel: 4,
  namenMax: 15,
  amRandMax: 500,
  artikelParallel: 6,  // Artikel-Durchgang: Einzelabrufe je Welle
  artikelNamenMax: 200,
  haengtMax: 3,        // höchstens 3: gekoppelt an „dreimal nichts dazu“ in admin-wrapped.js
  speichernMs: 600,    // jeder Abruf endet so früh vor etappeMs, dass Speichern und Lesen passen
  fehlendMaxAnteil: 0.02,   // Folien nehmen die SumUp-Artikel nur bis zu 2 % fehlender Zahlungen
  nochmalMinMs: 1000,  // Einzelabruf nach Aussetzer einmal wiederholen, wenn die Frist noch so lang ist
};
const ARTEN = ['POS', 'CASH', 'ECOM'];
const FEHLER = ['nicht_erlaubt', 'nicht_erreichbar', 'nicht_eingerichtet', 'reihenfolge', 'abgelehnt'];

const KEY = (jahr) => 'wrapped:sumup:' + jahr;

/* lib/sumup-artikel.js braucht die Hilfen von hier und wird erst beim ersten
   Aufruf geladen, damit die gegenseitige Abhängigkeit in jeder Ladereihenfolge
   aufgeht */
let artikelModul = null;
const sa = () => artikelModul || (artikelModul = require('./sumup-artikel'));

/* ---------------- Zeit ---------------- */

const fmtStunde = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' });
function berlinStunde(ms) {
  const p = fmtStunde.formatToParts(new Date(ms)).find((x) => x.type === 'hour');
  return p ? Number(p.value) % 24 : 0;
}
const wochentagVon = (d) => new Date(d + 'T12:00:00Z').getUTCDay();

/** Jahr in Berliner Zeit: von (eingeschlossen) bis (ausgeschlossen), in ms */
function jahresFenster(jahr) {
  return { von: tw.berlinMitternacht(jahr + '-01-01'), bis: tw.berlinMitternacht((Number(jahr) + 1) + '-01-01') };
}

/* ---------------- Gutscheine, Pässe und Catering-Anzahlungen ---------------- */

/** giftcard-checkout.js:  „Grilln Chill Geschenkgutschein 50 EUR[ - Name]“
    burger-pass.js:        „Grilln Chill <Passname> <n> Menues[ - Name]“
    catering-angebot.js:   „Grilln Chill Catering-Anzahlung <Nummer>“ (ECOM, um Zeile 659).
    Ein Catering ist ein Event, die Events trägt Kubi selbst ein; Anzahlung
    plus spätere Zahlung würden sonst doppelt als Bestellung zählen.
    Passname ohne Längengrenze: der Name ist frei wählbar und kann über 40 Zeichen haben. */
function istGutscheinOderPass(text) {
  const t = String(text == null ? '' : text).trim();
  return /^Grilln Chill Geschenkgutschein\b/.test(t)
    || /^Grilln Chill Catering-Anzahlung\b/.test(t)
    || /^Grilln Chill .+? \d+ Menues(?: - |$)/.test(t);
}

/* ---------------- Zustand ---------------- */

function leer(jahr) {
  return {
    v: 1, jahr: Number(jahr), bis: null, amRand: [],
    anzahl: { POS: 0, CASH: 0, ECOM: 0, sonst: 0 },
    tage: {}, stunden: new Array(24).fill(0), wochentage: new Array(7).fill(0),
    produkte: null, probe: null, fertig: false, offen: false, aktualisiert: null, fehler: null,
  };
}
const zahlOk = (n) => (Number.isInteger(n) && n >= 0 ? n : 0);
/** Gespeicherten Stand prüfen; Unbrauchbares beginnt von vorn.
    o.sk und o.grenzen gehen an normalProdukte (Speisekarte und Grenzen der Etappe) */
function normal(roh, jahr, o) {
  if (!roh || typeof roh !== 'object' || roh.v !== 1) return leer(jahr);
  if (jahr != null && roh.jahr != null && Number(roh.jahr) !== Number(jahr)) return leer(jahr);
  const z = leer(jahr != null ? jahr : roh.jahr);
  z.bis = typeof roh.bis === 'string' && Number.isFinite(Date.parse(roh.bis)) ? roh.bis : null;
  z.amRand = Array.isArray(roh.amRand) ? roh.amRand.filter((c) => typeof c === 'string').slice(0, GRENZEN.amRandMax) : [];
  for (const a of ARTEN.concat('sonst')) z.anzahl[a] = zahlOk(roh.anzahl && roh.anzahl[a]);
  if (roh.tage && typeof roh.tage === 'object') {
    for (const d of Object.keys(roh.tage)) {
      const w = roh.tage[d];
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Array.isArray(w)) z.tage[d] = [zahlOk(w[0]), zahlOk(w[1])];
    }
  }
  if (Array.isArray(roh.stunden) && roh.stunden.length === 24) z.stunden = roh.stunden.map(zahlOk);
  if (Array.isArray(roh.wochentage) && roh.wochentage.length === 7) z.wochentage = roh.wochentage.map(zahlOk);
  if (roh.probe && typeof roh.probe === 'object') {
    const p = roh.probe;
    z.probe = {
      geprueft: zahlOk(p.geprueft), mitProdukten: zahlOk(p.mitProdukten),
      beispiele: p.beispiele && typeof p.beispiele === 'object' ? p.beispiele : {},
      faecher: Array.isArray(p.faecher) && p.faecher.length === GRENZEN.probe ? p.faecher.map((x) => (x ? 1 : 0)) : new Array(GRENZEN.probe).fill(0),
      ende: Number(p.ende) || 0,
    };
  }
  z.produkte = sa().normalProdukte(roh.produkte, o && o.sk, o && o.grenzen);
  z.fertig = roh.fertig === true;
  z.offen = roh.offen === true;
  z.aktualisiert = typeof roh.aktualisiert === 'string' ? roh.aktualisiert : null;
  z.fehler = FEHLER.indexOf(roh.fehler) !== -1 ? roh.fehler : null;
  return z;
}

/** 'nie' | 'laeuft' | 'fertig' | 'fehler' */
function zustandVon(z) {
  if (!z || (!z.aktualisiert && !z.fehler)) return 'nie';
  if (z.fehler) return 'fehler';
  return z.fertig && !z.offen ? 'fertig' : 'laeuft';
}

/* ---------------- Zählen ---------------- */

/**
 * Eine Seite in z einrechnen. kandidaten sammelt Truck-Zahlungen für die
 * Probe (nur im Arbeitsspeicher). Rückgabe: { neu, ende, reihenfolge } = ob die
 * Seite etwas Neues brachte, ob die Liste (aufsteigend) das Fenster verlassen
 * hat und ob eine Zahlung älter war als die vorige (dann ist z unbrauchbar,
 * der Aufrufer verwirft die Seite). lauf.vorige trägt den Zeitstempel der
 * vorigen Zahlung über Seiten hinweg.
 */
function zaehleSeite(z, items, fenster, kandidaten, lauf) {
  let neu = false, ende = false;
  lauf = lauf || { vorige: -Infinity };
  for (const t of Array.isArray(items) ? items : []) {
    if (!t || typeof t !== 'object') continue;
    const msRoh = Date.parse(t.timestamp);
    if (Number.isFinite(msRoh)) {
      if (msRoh < lauf.vorige) return { neu, ende, reihenfolge: true };
      lauf.vorige = msRoh;
    }
    if (t.status !== 'SUCCESSFUL') continue;
    if (t.type != null && t.type !== 'PAYMENT') continue;
    const ms = Date.parse(t.timestamp);
    if (!Number.isFinite(ms)) continue;
    if (ms >= fenster.bis) { ende = true; break; }          // aufsteigend: ab hier nur noch Folgejahr
    if (ms < fenster.von) continue;
    const code = typeof t.transaction_code === 'string' ? t.transaction_code.slice(0, 40) : '';
    // amRand: nur Zahlungen mit transaction_code stehen dort. Fehlt der Code am
    // Rand, kann sie ein Fortsetzen ab bis doppelt zählen; stehen mehr als
    // amRandMax (500) Zahlungen in derselben Millisekunde, fehlen die übrigen
    // am Rand (beides praktisch ausgeschlossen, hier bewusst hingenommen).
    const bisMs = z.bis ? Date.parse(z.bis) : -Infinity;
    if (ms < bisMs) continue;                                         // schon gezählt
    if (ms === bisMs && code && z.amRand.indexOf(code) !== -1) continue;   // Rand: schon gezählt
    if (ms > bisMs) { z.bis = new Date(ms).toISOString(); z.amRand = []; }
    if (code && z.amRand.length < GRENZEN.amRandMax) z.amRand.push(code);
    neu = true;
    if (istGutscheinOderPass(t.product_summary)) continue;

    const art = ARTEN.indexOf(t.payment_type) !== -1 ? t.payment_type : 'sonst';
    const truck = art !== 'ECOM';
    const d = tw.berlinDate(ms);
    z.anzahl[art]++;
    const tag = z.tage[d] || (z.tage[d] = [0, 0]);
    tag[0]++;
    if (truck) { tag[1]++; z.stunden[berlinStunde(ms)]++; }
    z.wochentage[wochentagVon(d)]++;

    const p = z.probe;
    if (truck && kandidaten && p && ms < p.ende && typeof t.id === 'string' && t.id) {
      const fach = Math.floor((ms - fenster.von) / ((p.ende - fenster.von) / GRENZEN.probe));
      if (fach >= 0 && fach < GRENZEN.probe && !p.faecher[fach] && !kandidaten.some((k) => k.fach === fach)) kandidaten.push({ fach, id: t.id });
    }
  }
  return { neu, ende };
}

/* ---------------- SumUp abrufen ---------------- */

/** Abruf samt Lesen des Körpers unter einer Frist: der Timer wird erst nach
    res.json() gelöscht. Rückgabe { res, daten }; daten null, wenn kein JSON
    (oder bei Abbruch). Netzfehler und Abbruch vor der Antwort werfen. */
async function mitFrist(holen, url, apiKey, ms) {
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const t = ac ? setTimeout(() => ac.abort(), ms) : null;
  if (t && t.unref) t.unref();
  try {
    const res = await holen(url, { headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' }, signal: ac ? ac.signal : undefined });
    let daten = null;
    if (res && res.ok) { try { daten = await res.json(); } catch (e) { daten = null; } }
    return { res, daten };
  } finally {
    if (t) clearTimeout(t);
  }
}

function listeUrl(merchant, von, bis) {
  const q = new URLSearchParams();
  q.set('order', 'ascending');
  q.set('limit', String(GRENZEN.seite));
  q.append('statuses[]', 'SUCCESSFUL');
  q.append('types[]', 'PAYMENT');
  q.set('oldest_time', new Date(von).toISOString());
  q.set('newest_time', new Date(bis).toISOString());
  return API + encodeURIComponent(merchant) + '/transactions/history?' + q.toString();
}
/** Nächste Seite: nur der Querystring aus links, immer an denselben Endpunkt */
function folgeUrl(merchant, links) {
  const l = Array.isArray(links) ? links.find((x) => x && x.rel === 'next' && typeof x.href === 'string') : null;
  if (!l) return null;
  let q = l.href.trim();
  if (/^https?:\/\//i.test(q)) { try { q = new URL(q).search; } catch (e) { return null; } }
  q = q.indexOf('?') !== -1 ? q.slice(q.indexOf('?') + 1) : q;
  if (!q || q.length > 2000 || /[\s#]/.test(q)) return null;
  return API + encodeURIComponent(merchant) + '/transactions/history?' + q;
}

const NAME_MAX = 40;
function artikelName(n) {
  return String(n == null ? '' : n)
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, ' ')
    .replace(/<[^>]*>?/g, ' ')
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_MAX)
    .trim();   // erst kürzen, dann trimmen: ein zweiter Aufruf liefert dasselbe
}

function einzelUrl(merchant, id) {
  return API + encodeURIComponent(merchant) + '/transactions?id=' + encodeURIComponent(id);
}
/** Artikel eines Einzelabrufs: [{ name, stueck }], nur Name und Stück */
function produktListe(d) {
  const p = d && Array.isArray(d.products) ? d.products : [];
  return p.map((x) => ({ name: artikelName(x && x.name), stueck: Math.max(1, Math.min(999, Math.round(Number(x && x.quantity) || 1))) })).filter((x) => x.name);
}

/** Einzelabruf: Liste der Artikel [{ name, stueck }] oder null, wenn er scheitert */
async function artikelVon(o, id, fristMs) {
  try {
    const { res, daten: d } = await mitFrist(o.holen, einzelUrl(o.merchant, id), o.apiKey, fristMs);
    if (!res || !res.ok) return null;
    return produktListe(d);
  } catch (e) {
    return null;
  }
}

async function probeHolen(z, kandidaten, o, zeitUebrig, frist) {
  const p = z.probe;
  for (let i = 0; i < kandidaten.length; i += GRENZEN.probeParallel) {
    const fristMs = frist();
    if (!zeitUebrig() || !fristMs) return;
    const welle = kandidaten.slice(i, i + GRENZEN.probeParallel);
    const erg = await Promise.all(welle.map((k) => artikelVon(o, k.id, fristMs)));
    welle.forEach((k, j) => {
      p.faecher[k.fach] = 1;
      const liste = erg[j];
      if (!liste) return;
      p.geprueft++;
      if (liste.length) p.mitProdukten++;
      for (const a of liste) {
        if (p.beispiele[a.name] == null && Object.keys(p.beispiele).length >= GRENZEN.namenMax) continue;
        p.beispiele[a.name] = (p.beispiele[a.name] || 0) + a.stueck;
      }
    });
  }
}

/* ---------------- Speichern mit etag ---------------- */

async function lesen(store, key) {
  if (typeof store.getWithMetadata === 'function') {
    const g = await store.getWithMetadata(key, { type: 'json' });
    return g ? { data: g.data, etag: g.etag || null, da: true } : { data: null, etag: null, da: false };
  }
  const d = await store.get(key, { type: 'json' });
  return { data: d, etag: null, da: d != null };
}
/** true, wenn geschrieben; sonst hat inzwischen jemand anders gespeichert */
async function schreiben(store, key, z, stand) {
  const bed = stand.da ? (stand.etag ? { onlyIfMatch: stand.etag } : {}) : { onlyIfNew: true };
  const r = await store.setJSON(key, z, bed);
  if (r && r.modified === false) return false;
  stand.da = true;
  stand.etag = (r && r.etag) || null;
  if (!stand.etag && typeof store.getWithMetadata === 'function') {
    const g = await store.getWithMetadata(key, { type: 'json' });
    stand.etag = (g && g.etag) || null;
  }
  return true;
}

/* ---------------- Eine Etappe ---------------- */

/**
 * @param {object} o
 *   jahr, store, holen (fetch), merchant, apiKey,
 *   jetzt    Zeitpunkt „jetzt“ in ms (Ende des Fensters im laufenden Jahr)
 *   uhr      Funktion für das Zeitbudget (Vorgabe Date.now), start (ms), budgetMs
 *   grenzeMs feste Obergrenze der Etappe (Vorgabe GRENZEN.etappeMs)
 *   grenzen  einzelne GRENZEN überschreiben (Tests)
 *   sk       speisekarte.js für den Artikel-Durchgang (Vorgabe: die Datei selbst)
 * @returns {Promise<{ zustand: object, konflikt?: true, pause?: true }>}
 */
async function weiter(o) {
  const G = Object.assign({}, GRENZEN, o.grenzen || {});
  const uhr = typeof o.uhr === 'function' ? o.uhr : Date.now;
  const start = o.start != null ? o.start : uhr();
  const budget = o.budgetMs != null ? o.budgetMs : GRENZEN.zeitMs;
  const jetzt = o.jetzt != null ? o.jetzt : Date.now();
  const key = KEY(o.jahr);
  const zeitUebrig = () => uhr() - start < budget;
  // Frist für den nächsten Abruf: Restzeit bis speichernMs vor der festen
  // Grenze der Etappe (ab Handlerstart), höchstens abrufMs; 0, wenn es für
  // einen sinnvollen Abruf nicht mehr reicht. Darin steckt auch das Lesen des
  // Körpers. Die speichernMs danach bleiben fürs Speichern und Lesen, beim
  // Zählen wie im Artikel-Durchgang.
  const grenze = o.grenzeMs != null ? o.grenzeMs : GRENZEN.etappeMs;
  const frist = () => {
    const rest = grenze - G.speichernMs - (uhr() - start);
    return rest < G.abrufMinMs ? 0 : Math.min(G.abrufMs, rest);
  };
  const nOpt = { sk: o.sk, grenzen: G };
  // Brachte eine Seite nichts Neues (alles am Rand schon gezählt), darf die
  // Etappe kurz überziehen, damit sie nie auf derselben Seite stehen bleibt
  const zugabe = () => uhr() - start < budget + GRENZEN.leerZugabeMs;

  const stand = await lesen(o.store, key);
  let z = normal(stand.data, o.jahr, nOpt);
  const fenster = jahresFenster(o.jahr);
  // nur fertige Tage: bis Berliner Mitternacht von heute (ausgeschlossen)
  const ende = Math.min(tw.berlinMitternacht(tw.berlinDate(jetzt)), fenster.bis);
  const zeitstempel = () => new Date(jetzt).toISOString();

  const fehler = async (code) => {
    const k = JSON.parse(JSON.stringify(z));
    k.fehler = code;
    k.aktualisiert = zeitstempel();
    if (!(await schreiben(o.store, key, k, stand))) return { zustand: normal((await lesen(o.store, key)).data, o.jahr, nOpt), konflikt: true };
    return { zustand: k };
  };

  if (!o.apiKey || !o.merchant) {
    console.error('sumup-jahr: SUMUP_API_KEY oder SUMUP_MERCHANT_CODE fehlt');
    return fehler('nicht_eingerichtet');
  }
  if (ende <= fenster.von) return { zustand: z };

  // Probe nur, solange das Jahr noch nie eingelesen wurde
  if (!z.fertig && !z.probe) z.probe = { geprueft: 0, mitProdukten: 0, beispiele: {}, faecher: new Array(GRENZEN.probe).fill(0), ende };

  // newest_time: der letzte Augenblick vor ende (heute 0 Uhr, im Vorjahr 31.12. 24 Uhr, Berlin)
  const lese = { von: fenster.von, bis: ende };
  const lauf = { vorige: -Infinity };
  let url = listeUrl(o.merchant, z.bis ? Date.parse(z.bis) : fenster.von, ende - 1);
  let seiten = 0, leer = 0, zuletztNeu = true;
  while (url && seiten < GRENZEN.seitenMax) {
    if (!zeitUebrig() && (zuletztNeu || leer >= GRENZEN.leerMax || !zugabe())) break;
    const fristMs = frist();
    if (!fristMs) break;
    if (!zuletztNeu) leer++;
    seiten++;
    let res, daten;
    try {
      ({ res, daten } = await mitFrist(o.holen, url, o.apiKey, fristMs));
    } catch (e) {
      console.error('sumup-jahr: SumUp nicht erreichbar');
      return fehler('nicht_erreichbar');
    }
    if (res.status === 401 || res.status === 403) {
      console.error('sumup-jahr: SumUp verweigert das Lesen (' + res.status + ')');
      return fehler('nicht_erlaubt');
    }
    if (res.status === 429) {
      // wie im Artikel-Durchgang: Pause, kein gespeicherter Fehler; der Stand der
      // Seiten davor ist schon gespeichert
      console.error('sumup-jahr: SumUp bremst (429)');
      return { zustand: z, pause: true };
    }
    if (!res.ok) {
      console.error('sumup-jahr: SumUp antwortet ' + res.status);
      return fehler('nicht_erreichbar');
    }
    if (!daten || typeof daten !== 'object') {
      console.error('sumup-jahr: Antwort ohne JSON');
      return fehler('nicht_erreichbar');
    }

    const k = JSON.parse(JSON.stringify(z));
    const kandidaten = [];
    const sz = zaehleSeite(k, daten.items, lese, k.probe && !k.fertig ? kandidaten : null, lauf);
    if (sz.reihenfolge) {
      console.error('sumup-jahr: Zahlungen nicht in aufsteigender Reihenfolge');
      return fehler('reihenfolge');   // z ist der Stand vor dieser Seite
    }
    zuletztNeu = sz.neu;
    // Neue Zahlungen: die Artikel haben sie noch nicht, also „laeuft“. Steht in
    // diesem Speichern, damit danach kein zweites nötig ist (die Etappe kann
    // enden, bevor der Artikel-Durchgang drankommt).
    if (sz.neu && k.produkte && !k.produkte.offen) k.produkte.offen = true;
    if (kandidaten.length) await probeHolen(k, kandidaten, o, zeitUebrig, frist);
    const naechste = sz.ende ? null : folgeUrl(o.merchant, daten.links);   // Jahresende erreicht: fertig
    k.offen = !!naechste;
    if (!naechste) k.fertig = true;
    k.fehler = null;
    k.aktualisiert = zeitstempel();
    if (!(await schreiben(o.store, key, k, stand))) {
      return { zustand: normal((await lesen(o.store, key)).data, o.jahr, nOpt), konflikt: true };
    }
    z = k;
    url = naechste;
  }
  // Zählen fertig und nichts offen: in derselben Etappe die Artikel, aber nur,
  // wenn noch ein Abruf passt; sonst nichts mehr speichern, die nächste
  // Etappe beginnt mit ihnen (zustandVon in sumup-artikel.js sagt „laeuft“)
  if (z.fertig && !z.offen && !z.fehler && frist() > 0) {
    return sa().etappe({ o, G, key, stand, z, fenster, ende, frist, zeitstempel });
  }
  return { zustand: z };
}

/* ---------------- Auswertung ---------------- */

/** Zählwerte für die Folien (lib/burger-wrapped.js). null ohne Zustand. */
function auswertung(roh) {
  if (!roh || typeof roh !== 'object') return null;
  const z = normal(roh, roh.jahr);
  const a = z.anzahl;
  const truck = a.POS + a.CASH + a.sonst;
  const gesamt = truck + a.ECOM;
  let tageTruck = 0, bestertag = null;
  for (const d of Object.keys(z.tage).sort()) {
    const [g, t] = z.tage[d];
    if (t > 0) tageTruck++;
    if (g > 0 && (!bestertag || g > bestertag.n)) bestertag = { datum: d, n: g };
  }
  let wochentag = null;
  for (const tag of [1, 2, 3, 4, 5, 6, 0]) {   // Montag zuerst bei Gleichstand
    const n = z.wochentage[tag];
    if (n > 0 && (!wochentag || n > wochentag.n)) wochentag = { tag, n };
  }
  if (wochentag) wochentag.anteil = gesamt ? wochentag.n / gesamt : 0;
  let stunde = null;
  for (let h = 0; h < 24; h++) if (z.stunden[h] > 0 && (!stunde || z.stunden[h] > stunde.n)) stunde = { stunde: h, n: z.stunden[h] };
  return {
    fertig: z.fertig, gesamt, truck, online: a.ECOM, pos: a.POS, cash: a.CASH, sonst: a.sonst,
    tageTruck, bestertag, wochentag, stunde, bar: truck ? a.CASH / truck : null,
  };
}

/** Barquote in ganzen Prozent; 1 bis 99, wenn es beides gibt (wie beim Liefern-Anteil) */
function barProzent(cash, truck) {
  if (!truck) return null;
  if (cash <= 0) return 0;
  if (cash >= truck) return 100;
  return Math.min(99, Math.max(1, Math.round(cash / truck * 100)));
}

/** Für den Browser: nur Zustand und Zählwerte, keine Codes.
    o.sk: speisekarte.js für die Zuordnung der Artikel; o.pause: SumUp hat in
    dieser Etappe mit 429 gebremst (steht nur in der Antwort, nie im Speicher) */
function fuerAntwort(roh, o) {
  const mehr = (a) => (o && o.pause ? Object.assign(a, { pause: true }) : a);
  const z = roh && typeof roh === 'object' ? normal(roh, roh.jahr, { sk: o && o.sk }) : null;
  if (!z) return mehr({ zustand: 'nie', fehler: null, anzahl: 0, bis: null, bar: null, probe: null, aktualisiert: null, artikel: sa().fuerAntwort(null) });
  const a = z.anzahl;
  const truck = a.POS + a.CASH + a.sonst;
  let probe = null;
  if (z.probe && z.probe.geprueft > 0) {
    // Anzeige wie bei den nicht zugeordneten Artikeln (anzeigeName): ohne Nummer, kein Gedankenstrich
    const namen = new Map();
    for (const n of Object.keys(z.probe.beispiele)) {
      const zeigen = sa().anzeigeName(n);
      if (zeigen) namen.set(zeigen, (namen.get(zeigen) || 0) + (Number(z.probe.beispiele[n]) || 0));
    }
    probe = {
      geprueft: z.probe.geprueft,
      mitProdukten: z.probe.mitProdukten,
      beispiele: [...namen].sort((x, y) => (y[1] - x[1]) || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
        .slice(0, GRENZEN.namenMax).map((x) => x[0]),
    };
  }
  return mehr({
    zustand: zustandVon(z),
    fehler: z.fehler,
    anzahl: truck + a.ECOM,
    bis: z.bis ? tw.berlinDate(Date.parse(z.bis)) : null,
    bar: barProzent(a.CASH, truck),
    probe,
    aktualisiert: z.aktualisiert,
    artikel: sa().fuerAntwort(z, o && o.sk),
  });
}

module.exports = {
  KEY, GRENZEN,
  jahresFenster, istGutscheinOderPass, zustandVon,
  weiter, auswertung, fuerAntwort, barProzent,
  // gemeinsame Hilfen für lib/sumup-artikel.js
  normal, mitFrist, listeUrl, folgeUrl, einzelUrl, produktListe, artikelName, lesen, schreiben,
};
