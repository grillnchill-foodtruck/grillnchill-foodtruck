/* ====================================================================
   GRILL'N CHILL - BURGER WRAPPED IM ADMIN-TOOL
   Jahresrückblick aus Sicht des Trucks: Karte im Reiter „Zahlen“,
   Truck-Zahlen eintragen, Story ansehen, in vier Formaten exportieren.
   ====================================================================

   Daten: netlify/functions/burger-wrapped.js (nur admin und superadmin).
   Die Folien samt Texten kommen fertig vom Server; hier wird nur
   gezeichnet. Der SumUp-Abgleich läuft in Etappen: „Mit SumUp
   abgleichen“ ruft POST { sumup: 'weiter' } so lange, bis weder das
   Zählen noch der Artikel-Durchgang (sumup.artikel) „laeuft“; danach
   werden die Folien neu geladen. pause: true (SumUp bremst) wartet 15 s,
   höchstens fünfmal hintereinander; nicht_erreichbar wird bis zu dreimal
   nach 5 s neu versucht.
   Jede Folie entsteht mit EINER Funktion (zeichne) auf einem
   Canvas, für jedes Format. Story-Ansicht, Vorschau-Raster, große
   Vorschau, Teilen und PNG-Download zeigen genau diese Bilder.

   Erwartet aus admin.html (globale Namen des Haupt-Skripts):
   currentPw, istAdmin(), toast(), gncBusy(), sperreGemeldet().
   Einbinden NACH dem Haupt-Skript:  <script src="/admin-wrapped.js"></script>

   Haken in admin.html:
     applyRole()        -> GNCWrapped.rolle()
     resetPanelState()  -> GNCWrapped.reset()
     Reiter „Zahlen“    -> GNCWrapped.laden()
   ==================================================================== */

(function () {
  'use strict';
  if (window.GNCWrapped) return;

  var API = '/.netlify/functions/burger-wrapped';
  var DAUER_MS = 5000;   // Anzeigedauer je Folie in der Story

  var FORMATE = [
    { id: 'story', name: 'Story 9:16', w: 1080, h: 1920 },
    { id: 'post', name: 'Post 4:5', w: 1080, h: 1350 },
    { id: 'quadrat', name: 'Quadrat 1:1', w: 1080, h: 1080 },
    { id: 'breit', name: 'Breit 16:9', w: 1920, h: 1080 },
  ];
  var FMT = {};
  FORMATE.forEach(function (f) { FMT[f.id] = f; });

  var FELDER = ['burger', 'pommes', 'tage', 'events', 'km', 'orte'];
  var FEHLERTEXT = {
    bad_number: 'Nur ganze Zahlen von 0 bis 9.999.999.',
    bad_text: 'Bitte ohne < und >.',
    too_long: 'Höchstens 60 Zeichen.',
  };

  var BOWLBY = "'Bowlby One', Impact, sans-serif";
  var INTER = "Inter, -apple-system, 'Segoe UI', Roboto, sans-serif";

  var PAL = {
    dunkel: {
      grund: '#0C0B09', text: '#F5E9D0', akzent: '#FF7A3D', leise: '#A2957D',
      zahl: ['#FF7A3D', '#E85A24'], wort: '#F5E9D0',
      glut: [[255, 122, 61, 0.42], [232, 90, 36, 0.15]], tief: [139, 46, 15, 0.38],
      stern: '#FF7A3D', sternLeer: 'rgba(245,233,208,0.16)',
    },
    hell: {
      grund: '#F5E9D0', text: '#1A1510', akzent: '#C2410F', leise: '#6B5E49',
      zahl: ['#D9531E', '#B23C0F'], wort: '#1A1510',
      glut: [[232, 90, 36, 0.26], [255, 122, 61, 0.08]], tief: [232, 90, 36, 0.10],
      stern: '#C2410F', sternLeer: 'rgba(26,21,16,0.12)',
    },
  };
  /* Glutschein je Folie an anderer Stelle (Anteile von Breite und Höhe) */
  var GLUT = [[0.5, -0.08], [1.04, 0.22], [-0.05, 0.78], [0.96, 1.04], [0.06, 0.04], [0.5, 1.1], [1.02, 0.6], [-0.02, 0.32]];
  var ZAHL_IDS = { start: 1, bestellungen: 1, burger: 1, pommes: 1, tage: 1, stunde: 1, events: 1, km: 1, orte: 1, liefern: 1, beilage: 1, doppelt: 1, bar: 1, google: 1 };
  var NIE_HELL = { start: 1, ende: 1, nummer1: 1 };

  var $ = function (id) { return document.getElementById(id); };
  var ruhig = function () { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); };
  var jetzt = function () { return (window.performance && performance.now) ? performance.now() : Date.now(); };

  /* Brücken zum Haupt-Skript von admin.html */
  function sitzung() { try { return typeof currentPw !== 'undefined' ? currentPw : ''; } catch (e) { return ''; } }
  function admin() { try { return typeof istAdmin === 'function' && istAdmin(); } catch (e) { return false; } }
  function meldung(t, art) { if (typeof window.toast === 'function') window.toast(t, art); }
  function busy(b, an) { if (b && typeof window.gncBusy === 'function') window.gncBusy(b, an); }

  /* ------------------------------------------------------------------
     DATEN
     ------------------------------------------------------------------ */
  var D = null;          // letzte Antwort der Function
  var laeuft = null;     // laufende Anfrage
  var seq = 0;           // Antworten einer alten Anmeldung verwerfen
  var stand = 0;         // zählt jede neue Antwort (Bilder neu zeichnen)
  var folge = 0;         // Reihenfolge von Laden und Speichern: ältere Ladeantworten verwerfen

  function datum(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd || '');
    return m ? m[3] + '.' + m[2] + '.' + m[1] : '';
  }
  function zahlFmt(n) { return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }

  function basisZeile(text, fehler) {
    var p = $('wrBasis');
    if (!p) return;
    p.textContent = text;
    p.classList.toggle('wr-fehler', !!fehler);
  }

  function laden(neu) {
    if (!admin() || !$('wrCard')) return Promise.resolve(null);
    if (laeuft && !neu) return laeuft;
    if (D && !neu) return Promise.resolve(D);
    var meineSitzung = seq, meineFolge = ++folge;
    var gilt = function () { return meineSitzung === seq && meineFolge === folge; };
    if (!D) basisZeile('Zahlen werden geladen.');
    $('wrCard').setAttribute('aria-busy', 'true');
    var p = fetch(API, { cache: 'no-store', headers: { 'x-gnc-sitzung': sitzung() } }).then(function (res) {
      if (!gilt()) return null;
      if (res.status === 403) { karte(false); return null; }
      if (res.status === 429) {
        basisZeile('Zu viele Anfragen. Gleich noch mal.', true);   // kein Sperr-Toast: der spräche von Fehlversuchen
        return null;
      }
      return res.json().catch(function () { return null; }).then(function (d) {
        if (!gilt()) return null;
        if (!res.ok || !d || !d.ok) {
          basisZeile(res.status === 401 ? 'Bitte neu anmelden.' : 'Die Zahlen ließen sich gerade nicht laden.', true);
          return null;
        }
        uebernehmen(d);
        return d;
      });
    }).catch(function () {
      if (gilt()) basisZeile('Keine Verbindung. Bitte gleich noch einmal.', true);
      return null;
    }).then(function (d) {
      // auch eine verworfene Anfrage räumt hinter sich auf, solange keine neuere läuft
      if (laeuft === p) { laeuft = null; if ($('wrCard')) $('wrCard').removeAttribute('aria-busy'); }
      return d;
    });
    laeuft = p;
    return p;
  }

  function uebernehmen(d) {
    D = d;
    stand++;
    if (!SU.aktiv) SU.hinweis = null;   // ein älterer Hinweis stimmt nach dem Laden nicht mehr
    X.dateien = {};
    $('wrTitel').textContent = 'Burger Wrapped ' + d.jahr;
    var b = d.basis || {};
    if (b.fehler) basisZeile('Shop-Zahlen gerade nicht erreichbar. Die Truck-Folien gehen trotzdem.', true);
    else if (b.ab) basisZeile('Shop-Folien zählen Online-Bestellungen ab ' + datum(b.ab) + '.');
    else basisZeile('Noch keine Online-Bestellungen in ' + d.jahr + '.');
    formFuellen(false);
    sumupZeile();
    sumupAuto();
  }

  /* ------------------------------------------------------------------
     SUMUP-ABGLEICH: Zeile in der Karte, Etappen bis fertig
     ------------------------------------------------------------------ */
  var MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  var SU = { aktiv: false, auto: false, hinweis: null, gleich: 0, letzt: null, nachladen: false, pausen: 0, nochmal: 0, warten: null };
  var SU_PAUSE_MS = 15000;     // pause: true (SumUp antwortet 429): so lange warten
  var SU_PAUSEN_MAX = 5;       // höchstens so viele Pausen hintereinander, dann anhalten
  var SU_NOCHMAL_MS = 5000;    // fehler nicht_erreichbar: Abstand bis zum nächsten Versuch
  var SU_NOCHMAL_MAX = 3;      // höchstens so viele Versuche hintereinander
  var SU_WEITER_MS = 250;      // nächster Schritt nach einem mit Fortschritt
  var SU_STILL_MS = 2000;      // nächster Schritt nach einem ohne Fortschritt (kurze Aussetzer bei SumUp)
  var SU_BREMST = 'SumUp bremst gerade. Später noch mal.';
  var SU_TEXT = {
    nicht_erlaubt: 'SumUp erlaubt das Lesen der Zahlungen mit dem hinterlegten Schlüssel nicht.',
    nicht_erreichbar: 'SumUp gerade nicht erreichbar. Später noch mal.',
    lesen: 'SumUp-Stand gerade nicht lesbar.',
    nicht_eingerichtet: 'SumUp ist hier nicht eingerichtet.',
    reihenfolge: 'SumUp liefert die Zahlungen nicht in der erwarteten Reihenfolge.',
    abgelehnt: 'SumUp lehnt die Abfrage ab. Vermutlich hat sich die Schnittstelle geändert.',
  };
  /* Fehler unserer eigenen Function, nicht von SumUp (die SumUp-Texte stehen nur
     bei zustand „fehler“ in der Antwort) */
  var SU_HTTP = {
    401: 'Bitte neu anmelden.',
    403: 'Dafür fehlt dir die Berechtigung.',
    400: 'Dieses Jahr lässt sich nicht mehr abgleichen.',
    429: 'Zu viele Anfragen. Gleich noch mal.',
  };
  var SU_SONST = 'Der Abgleich ließ sich gerade nicht ausführen. Später noch mal.';
  /* Screenreader: nur Start, Ende und Fehler, nicht jede Etappe */
  function ansage(t) {
    var a = $('wrSumupAnsage');
    if (a) a.textContent = t;
  }
  function tagMonat(ymd) {
    var m = /^\d{4}-(\d{2})-(\d{2})$/.exec(ymd || '');
    return m ? Number(m[2]) + '.\u00A0' + MONATE[Number(m[1]) - 1] : '';   // Tag und Monat nie getrennt
  }
  function berlinTag(t) {
    try { return new Date(t).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' }); } catch (e) { return ''; }
  }

  /* Burger und Pommes: ein leeres Feld nimmt die Zahl aus SumUp, sobald die
     Folien sie nehmen. Das sagt der Server mit artikel.gilt (kasseGilt in
     lib/burger-wrapped.js); hier wird nichts nachgerechnet. */
  function platzhalter(s) {
    var a = s && s.artikel;
    var gilt = !!(a && a.gilt === true);
    var pommes = gilt && a.pommes > 0;
    var b = $('wrF_burger'), p = $('wrF_pommes'), h = $('wrSumupHinweis');
    if (b) b.placeholder = gilt ? 'aus SumUp: ' + zahlFmt(a.burger) : '';
    if (p) p.placeholder = pommes ? 'aus SumUp: ' + zahlFmt(a.pommes) : '';
    if (h) h.textContent = !gilt ? '' : (pommes ? 'Burger und Pommes leer lassen, dann gilt die Zahl aus SumUp.' : 'Burger leer lassen, dann gilt die Zahl aus SumUp.');
  }

  function sumupZeile() {
    var box = $('wrSumup');
    if (!box) return;
    var s = D && D.sumup;
    box.hidden = !s;
    platzhalter(s);
    if (!s) return;
    var t, fehler = false, probe = '', artikel = '', unbekannt = '';
    var a = s.artikel || null;
    var eingelesen = s.anzahl ? zahlFmt(s.anzahl) + ' Zahlungen eingelesen' + (s.bis ? ', bis ' + tagMonat(s.bis) : '') : 'SumUp wird gelesen';
    if (SU.hinweis) { t = SU.hinweis; fehler = true; }
    else if (SU.aktiv && s.zustand !== 'fertig') t = eingelesen + (SU.warten === 'nochmal' ? '. SumUp antwortet gerade nicht, gleich neuer Versuch.'
      : SU.warten === 'pause' ? '. SumUp bremst, gleich geht es weiter.' : '');
    else if (s.zustand === 'fehler') { t = SU_TEXT[s.fehler] || SU_TEXT.nicht_erreichbar; fehler = true; }
    else if (s.zustand === 'laeuft') t = eingelesen + '. Noch nicht fertig.';
    else if (s.zustand === 'fertig') {
      t = 'SumUp: ' + zahlFmt(s.anzahl) + ' Zahlungen' + (s.bis ? ' bis ' + tagMonat(s.bis) : '')
        + (typeof s.bar === 'number' ? ' · davon bar ' + s.bar + '\u202F%' : '');
      var p = s.probe;
      if (p && p.geprueft > 0) {
        probe = 'Artikel in SumUp: ' + (p.mitProdukten > 0
          ? 'ja' + (p.beispiele && p.beispiele.length ? ', z. B. ' + p.beispiele.slice(0, 3).join(', ') : '')
          : 'nein');
      }
    } else t = 'Noch nicht mit SumUp abgeglichen.';
    // Artikel-Durchgang (Teil E): Fortschritt, dann Burger und Pommes; die Probe hat sich damit erledigt
    if (a && a.zustand === 'fertig') {
      // fehlend: Zahlungen ohne Artikel (404 oder übersprungen); über 2 % gilt SumUp nicht (artikel.gilt)
      artikel = 'Aus SumUp: ' + zahlFmt(a.burger) + ' Burger, ' + zahlFmt(a.pommes) + ' Pommes'
        + (a.fehlend > 0 ? '. ' + zahlFmt(a.fehlend) + ' Zahlungen nicht abrufbar.' : '');
      probe = '';
    } else if (a && a.zustand === 'laeuft') {
      artikel = 'Artikel: ' + zahlFmt(a.zahlungen) + ' von ' + zahlFmt(a.truck) + ' Zahlungen geprüft'
        + (SU.warten === 'pause' ? '. SumUp bremst, gleich geht es weiter.' : '');
    }
    if (a && a.unbekannt && a.unbekannt.length) unbekannt = 'Nicht zugeordnet: ' + a.unbekannt.join(', ');
    $('wrSumupStand').textContent = t;
    $('wrSumupStand').classList.toggle('wr-fehler', fehler);
    $('wrSumupProbe').textContent = probe;
    if ($('wrSumupArtikel')) $('wrSumupArtikel').textContent = artikel;
    if ($('wrSumupUnbekannt')) $('wrSumupUnbekannt').textContent = unbekannt;
    if (SU.aktiv) box.setAttribute('aria-busy', 'true'); else box.removeAttribute('aria-busy');
    busy($('wrSumupBtn'), SU.aktiv);
  }

  /* Fortschritt eines Stands: Zahlungen, bis wohin gelesen, Artikel geprüft */
  function markeVon(su) {
    var a = su && su.artikel;
    return su ? su.anzahl + '|' + su.bis + '|' + (a ? a.zahlungen : '') : null;
  }

  /* Eine Etappe nach der anderen, solange Zählen oder Artikel-Durchgang
     „laeuft“. Schließen oder Abmelden bricht harmlos ab, der Stand bleibt. */
  function sumupLos() {
    if (SU.aktiv || !D || !D.sumup || !admin()) return;
    var meine = seq, jahr = D.jahr;
    // SU.letzt beginnt mit dem geladenen Stand: Schon der erste Schritt ohne Fortschritt zählt
    SU.aktiv = true; SU.hinweis = null; SU.gleich = 0; SU.letzt = markeVon(D.sumup); SU.pausen = 0; SU.nochmal = 0; SU.warten = null;
    sumupZeile();
    ansage('SumUp-Abgleich gestartet.');
    var spaeter = function (ms) {
      setTimeout(function () { if (meine === seq && SU.aktiv) schritt(); }, ms);
    };
    var ende = function (hinweis) {
      SU.aktiv = false; SU.warten = null; SU.hinweis = hinweis || null; sumupZeile();
      var s = D && D.sumup;
      ansage(hinweis || (s && s.zustand === 'fehler' ? (SU_TEXT[s.fehler] || SU_TEXT.nicht_erreichbar) : 'SumUp-Abgleich beendet.'));
    };
    var schritt = function () {
      SU.warten = null;
      fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-gnc-sitzung': sitzung() },
        body: JSON.stringify({ jahr: jahr, sumup: 'weiter' }),
      }).then(function (res) {
        if (meine !== seq) return null;
        if (res.status === 429) { ende(SU_HTTP[429]); return null; }   // kein Sperr-Toast, die Zeile sagt es
        return res.json().catch(function () { return null; }).then(function (d) {
          if (meine !== seq) return;
          if (!res.ok || !d || !d.ok || !d.sumup) { ende(SU_HTTP[res.status] || SU_SONST); return; }
          SU.hinweis = null;   // erfolgreiche Etappe: alter Hinweis weg
          var su = d.sumup, a = su.artikel || null;
          if (D && D.jahr === jahr) D.sumup = su;
          // SumUp nicht erreichbar (beim Zählen gespeichert): bis zu dreimal nach 5 s neu versuchen
          var weg = su.zustand === 'fehler' && su.fehler === 'nicht_erreichbar';
          if (weg && SU.nochmal < SU_NOCHMAL_MAX) {
            SU.nochmal++;
            SU.warten = 'nochmal';
            sumupZeile();
            spaeter(SU_NOCHMAL_MS);
            return;
          }
          if (!weg) SU.nochmal = 0;   // ein erfolgreicher Schritt setzt den Zähler zurück
          // SumUp bremst (429 im Artikel-Durchgang, Stand davor gespeichert): 15 s warten
          if (su.pause === true) {
            if (SU.pausen >= SU_PAUSEN_MAX) { ende(SU_BREMST); return; }
            SU.pausen++;
            SU.warten = 'pause';
            sumupZeile();
            spaeter(SU_PAUSE_MS);
            return;
          }
          SU.pausen = 0;
          var nochOffen = su.zustand === 'laeuft' || (su.zustand === 'fertig' && a && a.zustand === 'laeuft');
          if (!nochOffen) {
            ende();
            if (su.zustand === 'fertig') { if (S.offen) SU.nachladen = true; else laden(true); }
            return;
          }
          // Kommt dreimal nichts dazu (auch bei den Artikeln), lieber anhalten als endlos fragen.
          // Gekoppelt an GRENZEN.haengtMax (3) in lib/sumup-jahr.js: Eine Zahlung, die immer
          // scheitert, zählt dort in der dritten Etappe als fehlend; bis dahin gibt es höchstens
          // zwei Schritte ohne Fortschritt, hier hält erst der dritte an (auch der erste Schritt
          // zählt, verglichen mit dem geladenen Stand). Steigt haengtMax über 3, hält diese
          // Schleife an, bevor die Zahlung übersprungen wird; werkzeug/wrapped-test.js prüft das.
          // Nach einem Schritt ohne Fortschritt 2 s warten statt 250 ms: So zählt eine Zahlung
          // nicht schon nach 1 bis 2 s Aussetzer bei SumUp als fehlend.
          var marke = markeVon(su);
          var still = marke === SU.letzt;
          SU.gleich = still ? SU.gleich + 1 : 0;
          SU.letzt = marke;
          if (SU.gleich >= 3) { ende(SU_TEXT.nicht_erreichbar); return; }
          sumupZeile();
          spaeter(still ? SU_STILL_MS : SU_WEITER_MS);
        });
      }).catch(function () {
        if (meine === seq) ende('Keine Verbindung. Der Stand bleibt, bitte später noch mal.');
      });
    };
    schritt();
  }

  /* Einmal am Tag von selbst weiter, wenn schon einmal abgeglichen wurde */
  function sumupAuto() {
    var s = D && D.sumup;
    if (SU.auto || SU.aktiv || !s || !s.aktualisiert) return;
    if (!(s.anzahl > 0 || s.zustand === 'fertig') || s.fehler === 'nicht_erlaubt' || s.fehler === 'nicht_eingerichtet' || s.fehler === 'reihenfolge' || s.fehler === 'abgelehnt') return;
    if (berlinTag(s.aktualisiert) === berlinTag(Date.now())) return;
    SU.auto = true;
    sumupLos();
  }

  /* ------------------------------------------------------------------
     KARTE UND TRUCK-ZAHLEN
     ------------------------------------------------------------------ */
  function karte(an) {
    var k = $('wrCard');
    if (k) k.classList.toggle('hidden', !an);
  }

  var formGeaendert = false;

  function formFuellen(erzwingen) {
    if (!D || (formGeaendert && !erzwingen)) return;
    var e = D.eingaben || {};
    FELDER.forEach(function (f) {
      var inp = $('wrF_' + f);
      if (inp) inp.value = Number.isInteger(e[f]) ? String(e[f]) : '';
    });
    var h = $('wrF_highlight');
    if (h) h.value = e.highlight || '';
    zaehler();
    var s = $('wrFormStand');
    if (s) {
      if (e.geaendertAm) {
        var t = new Date(e.geaendertAm);
        s.textContent = 'Zuletzt gespeichert am ' + t.toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' })
          + ' um ' + t.toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }) + ' Uhr.';
      } else s.textContent = 'Noch nichts eingetragen.';
    }
    formGeaendert = false;
  }

  function zaehler() {
    var h = $('wrF_highlight'), z = $('wrHighlightZaehler');
    if (h && z) z.textContent = Array.from(h.value).length + '/60';
  }

  function feldFehler(feld, text) {
    var inp = $('wrF_' + feld), p = $('wrF_' + feld + '_fehler');
    if (inp) inp.setAttribute('aria-invalid', text ? 'true' : 'false');
    if (p) p.textContent = text || '';
    if (text && inp) { try { inp.focus({ preventScroll: false }); } catch (e) { inp.focus(); } }
  }
  function fehlerWeg() {
    FELDER.concat(['highlight']).forEach(function (f) {
      var inp = $('wrF_' + f), p = $('wrF_' + f + '_fehler');
      if (inp) inp.removeAttribute('aria-invalid');
      if (p) p.textContent = '';
    });
  }

  function formAuf(auf) {
    var f = $('wrForm'), b = $('wrEintragen');
    if (!f || !b) return;
    var offen = auf == null ? f.hidden : !!auf;
    f.hidden = !offen;
    b.setAttribute('aria-expanded', offen ? 'true' : 'false');
    if (offen) {
      formFuellen(false);
      var erstes = $('wrF_burger');
      if (erstes) setTimeout(function () { try { erstes.focus({ preventScroll: true }); } catch (e) {} f.scrollIntoView({ block: 'nearest', behavior: ruhig() ? 'auto' : 'smooth' }); }, 30);
    }
  }

  function speichern(ev) {
    if (ev) ev.preventDefault();
    var btn = $('wrSpeichern');
    if (!btn || btn.classList.contains('is-busy')) return;
    fehlerWeg();
    var eingaben = {};
    for (var i = 0; i < FELDER.length; i++) {
      var f = FELDER[i];
      var roh = String($('wrF_' + f).value || '').replace(/[\s.'’]/g, '');
      if (!roh) { eingaben[f] = null; continue; }
      if (!/^\d{1,7}$/.test(roh)) { feldFehler(f, FEHLERTEXT.bad_number); return; }
      eingaben[f] = Number(roh);
    }
    var h = String($('wrF_highlight').value || '').trim();
    if (/[<>]/.test(h)) { feldFehler('highlight', FEHLERTEXT.bad_text); return; }
    if (Array.from(h).length > 60) { feldFehler('highlight', FEHLERTEXT.too_long); return; }
    eingaben.highlight = h;

    // Eine ältere Ladeantwort darf den gespeicherten Stand nicht überschreiben:
    // Speichern rückt die Folge vor, laufende Ladeanfragen gelten damit als alt.
    // Die Antwort aufs Speichern zählt immer (nur nicht nach dem Abmelden), und
    // ein laufender SumUp-Abgleich läuft unberührt weiter.
    var meine = seq;
    folge++;
    laeuft = null;
    $('wrCard').removeAttribute('aria-busy');
    busy(btn, true);
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gnc-sitzung': sitzung() },
      body: JSON.stringify({ jahr: D ? D.jahr : undefined, eingaben: eingaben }),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (d) {
        if (meine !== seq) return;
        if (res.ok && d.ok) folge++;   // jetzt noch laufende Ladeanfragen sind älter als dieser Stand
        if (res.status === 400 && d.feld) { feldFehler(d.feld, FEHLERTEXT[d.error] || 'Bitte prüfen.'); return; }
        if (res.status === 429) { meldung('Zu viele Anfragen. Gleich noch mal.', 'err'); return; }   // kein Sperr-Toast: der spräche von Fehlversuchen
        if (typeof window.sperreGemeldet === 'function' && window.sperreGemeldet(res)) return;
        if (!res.ok || !d.ok) { meldung(res.status === 403 ? 'Nur Admins dürfen das.' : 'Nicht gespeichert. Bitte noch einmal versuchen.', 'err'); return; }
        formGeaendert = false;
        uebernehmen(d);
        var n = (d.folien || []).length;
        meldung('Gespeichert. ' + n + ' Folien bereit.', 'ok');
      });
    }).catch(function () {
      if (meine === seq) meldung('Keine Verbindung. Nichts gespeichert, deine Eingaben bleiben.', 'err');
    }).then(function () { busy(btn, false); });
  }

  /* ------------------------------------------------------------------
     SCHRIFTEN UND BILDER
     ------------------------------------------------------------------ */
  var RES = { logo: null, bild: {} };
  var bereitFuer = null;

  function warte(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function bildLaden(src) {
    return new Promise(function (res) {
      if (!src) { res(null); return; }
      var img = new Image();
      var fertig = false;
      var ende = function (x) { if (!fertig) { fertig = true; res(x); } };
      setTimeout(function () { ende(null); }, 5000);
      img.onload = function () { ende(img); };
      img.onerror = function () { ende(null); };
      img.src = src;
    });
  }
  function schriften() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    var alle = Promise.all([
      document.fonts.load('400 100px "Bowlby One"', 'MEIN 2026 ÄÖÜ'),
      document.fonts.load('500 50px Inter', 'Burger für euch'),
      document.fonts.load('700 50px Inter', 'GRILL CHILL @'),
    ]).then(function () { return document.fonts.ready; });
    return Promise.race([alle, warte(4000)]).then(function () {}, function () {});
  }
  /* Schriften, Logo und das Foto der Nummer 1 laden, einmal je Datenstand */
  function vorbereiten() {
    if (bereitFuer && bereitFuer.stand === stand) return bereitFuer.p;
    var urls = [];
    (D && D.folien || []).forEach(function (f) {
      if (f.id === 'nummer1' && f.top && f.top[0] && f.top[0].bild) urls.push(f.top[0].bild);
    });
    var p = Promise.all([schriften(), RES.logo ? RES.logo : bildLaden('/logo.png')].concat(urls.map(function (u) {
      return RES.bild[u] ? RES.bild[u] : bildLaden(u).then(function (img) { if (img) RES.bild[u] = img; return img; });
    }))).then(function (r) { if (r[1]) RES.logo = r[1]; });
    bereitFuer = { stand: stand, p: p };
    return p;
  }

  /* ------------------------------------------------------------------
     ZEICHNEN: eine Quelle für Story, Vorschau und Export
     ------------------------------------------------------------------ */
  var MIT_SPERRUNG = null;
  function sperren(g, px) {
    if (MIT_SPERRUNG === null) MIT_SPERRUNG = 'letterSpacing' in g;
    if (MIT_SPERRUNG) g.letterSpacing = (Math.round(px * 10) / 10) + 'px';
  }

  /* Zeilen an Wortgrenzen, \n erzwingt einen Wechsel; null, wenn schon ein
     einzelnes Wort zu breit ist */
  function umbrechen(g, text, maxW) {
    var out = [];
    var absaetze = String(text).split('\n');
    for (var a = 0; a < absaetze.length; a++) {
      var woerter = absaetze[a].split(/[ \t]+/).filter(Boolean);   // ohne NBSP: „Grill'n Chill“ bleibt zusammen
      var z = '';
      for (var i = 0; i < woerter.length; i++) {
        var w = woerter[i];
        if (g.measureText(w).width > maxW) return null;
        var t = z ? z + ' ' + w : w;
        if (!z || g.measureText(t).width <= maxW) z = t;
        else { out.push(z); z = w; }
      }
      if (z) out.push(z);
    }
    return out;
  }
  /* Gleich lange Zeilen statt einer einsamen letzten: kleinste Breite mit
     derselben Zeilenzahl suchen (wie text-wrap: balance) */
  function ausgleichen(g, t, maxW, z) {
    if (z.length < 2) return z;
    var lo = maxW * 0.35, hi = maxW;
    for (var n = 0; n < 12; n++) {
      var mitte = (lo + hi) / 2, v = umbrechen(g, t, mitte);
      if (v && v.length === z.length) hi = mitte; else lo = mitte;
    }
    return umbrechen(g, t, hi) || z;
  }

  /**
   * Text setzen: größte Schrift ab o.start, bei der jedes Wort und jede Zeile
   * in o.maxW passt, höchstens o.maxZeilen Zeilen und o.maxH Höhe.
   * Nie mitten im Wort trennen: lieber kleiner.
   */
  var NBSP = String.fromCharCode(160);
  function setze(g, text, o) {
    var t = String(text).replace(/Grill'n Chill/g, "Grill'n" + NBSP + 'Chill');
    if (o.versal) t = t.toLocaleUpperCase('de-DE');
    var s = Math.round(o.start);
    var letzte = null;
    while (s >= 10) {
      var m = messen(g, t, s, o);
      if (m) {
        letzte = m;
        if (m.zeilen.length <= (o.maxZeilen || 9) && m.hoehe <= o.maxH) return m;
      }
      s -= Math.max(1, Math.round(s * 0.035));
    }
    return letzte || messen(g, t, 10, o) || { zeilen: [t], s: 10, lh: 12, asc: 8, desc: 3, hoehe: 11, o: o, breite: o.maxW };
  }
  function schrift(g, s, o) {
    g.font = o.gewicht + ' ' + s + 'px ' + o.familie;
    sperren(g, (o.sperrung || 0) * s);
  }
  function messen(g, t, s, o) {
    schrift(g, s, o);
    var z = umbrechen(g, t, o.maxW);
    if (!z || !z.length) return null;
    // Satzweise umbrechen, wenn das nicht mehr Zeilen kostet; sonst ausgleichen
    var saetze = o.saetze && /[.!?] \S/.test(t) ? umbrechen(g, t.replace(/([.!?]) (?=\S)/g, '$1\n'), o.maxW) : null;
    if (saetze && saetze.length <= z.length) z = saetze;
    else if (o.balance !== false) z = ausgleichen(g, t, o.maxW, z);
    var zh = o.zh || 1.2;
    if (o.tinte && z.slice(1).some(function (x) { return /[ÄÖÜ]/.test(x); })) zh = Math.max(zh, 1.24);
    var lh = s * zh, asc, desc;
    if (o.tinte) {
      var m0 = g.measureText(z[0]), m1 = g.measureText(z[z.length - 1]);
      asc = m0.actualBoundingBoxAscent || s * 0.78;
      desc = m1.actualBoundingBoxDescent || s * 0.05;
      desc = Math.max(desc, 0);
    } else {
      asc = s * 0.76;
      desc = s * 0.24;
    }
    var breite = 0;
    for (var i = 0; i < z.length; i++) breite = Math.max(breite, g.measureText(z[i]).width);
    return { zeilen: z, s: s, lh: lh, asc: asc, desc: desc, hoehe: asc + (z.length - 1) * lh + desc, o: o, breite: breite };
  }
  function schreibe(g, m, x, oben, ausrichtung, fuellung) {
    schrift(g, m.s, m.o);
    g.textAlign = ausrichtung;
    g.textBaseline = 'alphabetic';
    if (Array.isArray(fuellung)) {
      var gr = g.createLinearGradient(0, oben, 0, oben + m.hoehe);
      gr.addColorStop(0, fuellung[0]);
      gr.addColorStop(1, fuellung[1]);
      g.fillStyle = gr;
    } else g.fillStyle = fuellung;
    for (var i = 0; i < m.zeilen.length; i++) g.fillText(m.zeilen[i], x, oben + m.asc + i * m.lh);
    sperren(g, 0);
  }

  function rgba(c) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + c[3] + ')'; }

  function hintergrund(g, W, H, i, P) {
    g.fillStyle = P.grund;
    g.fillRect(0, 0, W, H);
    var pos = GLUT[i % GLUT.length], gegen = GLUT[(i + 3) % GLUT.length];
    var r = Math.max(W, H) * 0.78;
    var gr = g.createRadialGradient(pos[0] * W, pos[1] * H, 0, pos[0] * W, pos[1] * H, r);
    gr.addColorStop(0, rgba(P.glut[0]));
    gr.addColorStop(0.4, rgba(P.glut[1]));
    gr.addColorStop(1, rgba([P.glut[1][0], P.glut[1][1], P.glut[1][2], 0]));
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
    var r2 = Math.max(W, H) * 0.55;
    var gt = g.createRadialGradient(gegen[0] * W, gegen[1] * H, 0, gegen[0] * W, gegen[1] * H, r2);
    gt.addColorStop(0, rgba(P.tief));
    gt.addColorStop(1, rgba([P.tief[0], P.tief[1], P.tief[2], 0]));
    g.fillStyle = gt;
    g.fillRect(0, 0, W, H);
  }

  /* Zonen je Format. Story: oben 250 px und unten 320 px bleiben frei. */
  function geometrie(fmt) {
    var W = fmt.w, H = fmt.h;
    if (fmt.id === 'story') {
      return { W: W, H: H, k: 1, logo: { x: (W - 112) / 2, y: 270, d: 112 },
        fuss: { art: 'zwei', x: W / 2, y1: 1530, y2: 1578, s1: 27, s2: 34, ausr: 'center' },
        quelle: { x: W / 2, y: 1462, s: 30, ausr: 'center' },
        box: { x: 96, y: 422, w: 888, mitQuelle: 1404, ohne: 1452 } };
    }
    if (fmt.id === 'post') {
      return { W: W, H: H, k: 0.84, logo: { x: (W - 96) / 2, y: 54, d: 96 },
        fuss: { art: 'zwei', x: W / 2, y1: 1254, y2: 1298, s1: 25, s2: 31, ausr: 'center' },
        quelle: { x: W / 2, y: 1196, s: 26, ausr: 'center' },
        box: { x: 96, y: 186, w: 888, mitQuelle: 1146, ohne: 1196 } };
    }
    if (fmt.id === 'quadrat') {
      return { W: W, H: H, k: 0.72, logo: { x: (W - 84) / 2, y: 42, d: 84 },
        fuss: { art: 'eins', xl: 80, xr: W - 80, y: 1028, s1: 23, s2: 27 },
        quelle: { x: W / 2, y: 974, s: 23, ausr: 'center' },
        box: { x: 96, y: 152, w: 888, mitQuelle: 932, ohne: 972 } };
    }
    return { W: W, H: H, k: 0.9, logo: { x: 110, y: 80, d: 96 },
      fuss: { art: 'zwei', x: 110, y1: 966, y2: 1010, s1: 25, s2: 31, ausr: 'left' },
      quelle: { x: W - 110, y: 1010, s: 25, ausr: 'right' },
      links: { x: 110, y: 228, w: 760, h: 668 },
      rechts: { x: 960, y: 120, w: 850, h: 800 } };
  }
  function box(G, mitQuelle) {
    var b = G.box;
    var unten = mitQuelle ? b.mitQuelle : b.ohne;
    return { x: b.x, y: b.y, w: b.w, h: unten - b.y };
  }

  function istHell(liste, i) {
    if (!liste[i] || NIE_HELL[liste[i].id]) return false;
    var n = 0;
    for (var j = 0; j <= i; j++) {
      if (j % 4 === 2 && !NIE_HELL[liste[j].id]) {
        n++;
        if (j === i) return n <= 3;
      }
    }
    return false;
  }

  function inhalt(f) {
    return {
      kicker: f.kicker || null,
      hero: f.gross || '',
      zahl: !!ZAHL_IDS[f.id],
      sterne: f.id === 'google' && typeof f.rating === 'number' ? f.rating : null,
      text: f.text || null,
      extra: f.extra || null,
      ende: f.id === 'ende',
      highlight: f.id === 'highlight',
    };
  }

  /* Bausteine messen. k skaliert alle Startgrößen. */
  function bausteine(g, T, breite, hoehe, k, ohneHero) {
    var b = [];
    if (T.kicker) b.push({ art: 'kicker', m: setze(g, T.kicker, { familie: INTER, gewicht: 700, start: 34 * k, maxW: breite, maxH: hoehe * 0.16, maxZeilen: 2, zh: 1.3, sperrung: 0.16, versal: true }) });
    if (T.hero && !ohneHero) {
      var nurHero = !T.text && !T.extra;
      b.push({ art: 'hero', luft: 34 * k, m: setze(g, T.hero, {
        familie: BOWLBY, gewicht: 400, start: (T.zahl ? 330 : (T.highlight ? 150 : 210)) * k, maxW: breite,
        maxH: hoehe * (nurHero ? 0.8 : (T.sterne != null ? 0.42 : 0.56)), maxZeilen: T.zahl ? 2 : (T.highlight ? 6 : 4),
        zh: 1.02, sperrung: -0.02, versal: true, tinte: true }) });
    }
    if (T.sterne != null && !ohneHero) b.push({ art: 'sterne', luft: 40 * k, h: 70 * k });
    if (T.text) b.push({ art: 'text', luft: 46 * k, m: setze(g, T.text, { familie: INTER, gewicht: 500, start: 56 * k, maxW: breite, maxH: hoehe * 0.32, maxZeilen: T.textZeilen || 4, zh: 1.3, saetze: true, balance: !T.textZeilen }) });
    if (T.extra) b.push({ art: 'extra', luft: (T.ende ? 40 : 32) * k, m: setze(g, T.extra, { familie: INTER, gewicht: 700, start: (T.ende ? 56 : 46) * k, maxW: breite, maxH: hoehe * 0.16, maxZeilen: 2, zh: 1.25 }) });
    return b;
  }
  function hoeheVon(b) {
    var s = 0;
    for (var i = 0; i < b.length; i++) s += (i ? b[i].luft || 0 : 0) + (b[i].m ? b[i].m.hoehe : b[i].h);
    return s;
  }
  /* So lange verkleinern, bis der Stapel in die Höhe passt */
  function passend(g, T, breite, hoehe, k, ohneHero) {
    var b = bausteine(g, T, breite, hoehe, k, ohneHero);
    for (var n = 0; n < 16 && hoeheVon(b) > hoehe; n++) { k *= 0.93; b = bausteine(g, T, breite, hoehe, k, ohneHero); }
    return { b: b, k: k, h: hoeheVon(b) };
  }
  function stapel(g, S, x, y, ausr, P, T) {
    for (var i = 0; i < S.b.length; i++) {
      var t = S.b[i];
      if (i) y += t.luft || 0;
      if (t.art === 'kicker') schreibe(g, t.m, x, y, ausr, P.akzent);
      else if (t.art === 'hero') schreibe(g, t.m, x, y, ausr, T.zahl ? P.zahl : P.wort);
      else if (t.art === 'text') schreibe(g, t.m, x, y, ausr, P.text);
      else if (t.art === 'extra') schreibe(g, t.m, x, y, ausr, P.akzent);
      else if (t.art === 'sterne') sterne(g, T.sterne, x, y, t.h, ausr, P);
      y += t.m ? t.m.hoehe : t.h;
    }
  }

  function sternPfad(g, cx, cy, r) {
    g.beginPath();
    for (var i = 0; i < 10; i++) {
      var rr = i % 2 ? r * 0.45 : r;
      var w = -Math.PI / 2 + i * Math.PI / 5;
      if (i) g.lineTo(cx + Math.cos(w) * rr, cy + Math.sin(w) * rr);
      else g.moveTo(cx + Math.cos(w) * rr, cy + Math.sin(w) * rr);
    }
    g.closePath();
  }
  function sterne(g, wert, x, y, h, ausr, P) {
    var r = h / 2, abst = h * 0.22, breite = 5 * h + 4 * abst;
    var x0 = ausr === 'center' ? x - breite / 2 : (ausr === 'right' ? x - breite : x);
    for (var i = 0; i < 5; i++) {
      var cx = x0 + i * (h + abst) + r, cy = y + r * 1.04;
      sternPfad(g, cx, cy, r);
      g.fillStyle = P.sternLeer;
      g.fill();
      var anteil = Math.max(0, Math.min(1, wert - i));
      if (anteil > 0) {
        g.save();
        g.beginPath();
        g.rect(cx - r, cy - r, 2 * r * anteil, 2 * r);
        g.clip();
        sternPfad(g, cx, cy, r);
        g.fillStyle = P.stern;
        g.fill();
        g.restore();
      }
    }
  }

  function logo(g, G) {
    if (RES.logo) g.drawImage(RES.logo, G.logo.x, G.logo.y, G.logo.d, G.logo.d);
  }
  function fuss(g, G, P, ohneHandle) {
    var F = G.fuss;
    var o1 = { familie: INTER, gewicht: 700, sperrung: 0.16 };
    var o2 = { familie: INTER, gewicht: 700, sperrung: 0.01 };
    g.textBaseline = 'alphabetic';
    if (F.art === 'eins') {
      schrift(g, F.s1, o1); g.textAlign = 'left'; g.fillStyle = P.leise;
      g.fillText("GRILL'N CHILL · BIELEFELD", F.xl, F.y);
      if (!ohneHandle) { schrift(g, F.s2, o2); g.textAlign = 'right'; g.fillStyle = P.akzent; g.fillText('@grillnchill.bi', F.xr, F.y); }
      sperren(g, 0);
      return;
    }
    schrift(g, F.s1, o1); g.textAlign = F.ausr; g.fillStyle = P.leise;
    g.fillText("GRILL'N CHILL · BIELEFELD", F.x, ohneHandle ? F.y2 : F.y1);
    if (!ohneHandle) { schrift(g, F.s2, o2); g.fillStyle = P.akzent; g.fillText('@grillnchill.bi', F.x, F.y2); }
    sperren(g, 0);
  }
  function quelle(g, text, G, P) {
    var Q = G.quelle;
    schrift(g, Q.s, { familie: INTER, gewicht: 500, sperrung: 0.01 });
    g.textAlign = Q.ausr; g.textBaseline = 'alphabetic'; g.fillStyle = P.leise;
    g.fillText(text, Q.x, Q.y);
    sperren(g, 0);
  }

  /* Produktfoto randlos: nur der Bereich innerhalb von Rahmen und Logo.
     Die Ränder laufen über eine Alpha-Maske weich in den Grund aus, egal
     welche Farbe der Glutschein dort gerade hat. */
  function foto(g, img, x, y, w, h, kanten) {
    var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    var sx0 = iw * 0.1, sx1 = iw * 0.9, sy0 = ih * 0.12, sy1 = ih * 0.79;
    var a = w / h, sw = sx1 - sx0, sh = sw / a;
    if (sh > sy1 - sy0) { sh = sy1 - sy0; sw = sh * a; }
    var sx = Math.max(sx0, Math.min(iw * 0.5 - sw / 2, sx1 - sw));
    var sy = Math.max(sy0, Math.min(ih * (kanten.mitte || 0.47) - sh / 2, sy1 - sh));
    var m = g.getTransform ? g.getTransform() : { a: 1 };
    var o = document.createElement('canvas');
    o.width = Math.max(1, Math.round(w * m.a));
    o.height = Math.max(1, Math.round(h * m.a));
    var q = o.getContext('2d');
    q.drawImage(img, sx, sy, sw, sh, 0, 0, o.width, o.height);
    q.globalCompositeOperation = 'destination-in';
    var maske = function (x1, y1, anfang, ende) {
      var gr = q.createLinearGradient(0, 0, x1, y1);
      gr.addColorStop(0, anfang ? 'rgba(0,0,0,0)' : '#000');
      if (anfang) { gr.addColorStop(anfang * 0.45, 'rgba(0,0,0,.55)'); gr.addColorStop(anfang, '#000'); }
      if (ende) { gr.addColorStop(1 - ende, '#000'); gr.addColorStop(1 - ende * 0.45, 'rgba(0,0,0,.55)'); }
      gr.addColorStop(1, ende ? 'rgba(0,0,0,0)' : '#000');
      q.fillStyle = gr;
      q.fillRect(0, 0, o.width, o.height);
    };
    if (kanten.oben || kanten.unten) maske(0, o.height, kanten.oben || 0, kanten.unten || 0);
    if (kanten.links || kanten.rechts) maske(o.width, 0, kanten.links || 0, kanten.rechts || 0);
    g.drawImage(o, x, y, w, h);
    o.width = 0; o.height = 0;
  }

  function nummer1(g, f, G, P, fmt) {
    var T = inhalt(f);
    // Platz 2 und Platz 3 je in eine eigene Zeile, nie mitten im Namen trennen
    var plaetze = T.text ? T.text.replace(/ · /g, '\n') : null;
    var zeilen = plaetze ? plaetze.split('\n').length : 0;
    var img = f.top && f.top[0] ? RES.bild[f.top[0].bild] : null;
    if (fmt.id === 'breit') {
      if (img) foto(g, img, 820, 0, fmt.w - 820, fmt.h, { oben: 0.1, unten: 0.14, links: 0.36 });
      var L = G.links;
      var S = passend(g, { kicker: T.kicker, hero: T.hero, text: plaetze, textZeilen: zeilen, zahl: false }, L.w, L.h, 0.88);
      stapel(g, S, L.x, L.y + (L.h - S.h) * 0.48, 'left', P, { zahl: false });
      return;
    }
    var B = box(G, true);
    var cx = B.x + B.w / 2;
    if (!img) {
      var S0 = passend(g, { kicker: T.kicker, hero: T.hero, text: plaetze, textZeilen: zeilen, zahl: false }, B.w, B.h, G.k);
      stapel(g, S0, cx, B.y + (B.h - S0.h) * 0.5, 'center', P, { zahl: false });
      return;
    }
    var k = G.k, kick, hero, text, unten, luft, bildH;
    for (var n = 0; n < 14; n++) {
      luft = 40 * k;
      kick = setze(g, T.kicker, { familie: INTER, gewicht: 700, start: 34 * k, maxW: B.w, maxH: 120, maxZeilen: 1, zh: 1.3, sperrung: 0.16, versal: true });
      hero = setze(g, T.hero, { familie: BOWLBY, gewicht: 400, start: 150 * k, maxW: B.w, maxH: B.h * 0.24, maxZeilen: 2, zh: 1.02, sperrung: -0.02, versal: true, tinte: true });
      text = plaetze ? setze(g, plaetze, { familie: INTER, gewicht: 500, start: 44 * k, maxW: B.w, maxH: B.h * 0.16, maxZeilen: zeilen, zh: 1.3, balance: false }) : null;
      unten = hero.hoehe + (text ? 30 * k + text.hoehe : 0);
      bildH = B.h - kick.hoehe - unten - 2 * luft;
      if (bildH >= B.h * 0.5) break;
      k *= 0.93;
    }
    // Das Bild reicht oben etwas über seinen Platz hinaus und läuft weich aus,
    // unten endet es mit Abstand zum Namen
    var bildOben = B.y + kick.hoehe + luft * 0.5;
    var ueber = bildH * 0.12;
    foto(g, img, 0, bildOben - ueber, G.W, bildH + luft * 0.5 + ueber, { oben: 0.22, unten: 0.2, links: 0.17, rechts: 0.17 });
    schreibe(g, kick, cx, B.y, 'center', P.akzent);
    var y = B.y + B.h - unten;
    schreibe(g, hero, cx, y, 'center', P.wort);
    if (text) schreibe(g, text, cx, y + hero.hoehe + 30 * k, 'center', P.text);
  }

  /* Breit 16:9: Text links, Zahl rechts. Highlight und Ende ohne Zahl stehen
     als ein Block links, damit sie in Lesereihenfolge bleiben. */
  function breit(g, f, G, P) {
    var T = inhalt(f);
    var R = G.rechts, L = G.links;
    if (f.id === 'highlight' || f.id === 'ende') {
      var SB = passend(g, T, 1360, L.h, 1);
      stapel(g, SB, L.x, L.y + (L.h - SB.h) * 0.48, 'left', P, T);
      return;
    }
    var heroT = { hero: T.hero, zahl: T.zahl, sterne: T.sterne, highlight: T.highlight };
    var SR = passend(g, heroT, R.w, R.h, G.k);
    stapel(g, SR, R.x + R.w / 2, R.y + (R.h - SR.h) * 0.5, 'center', P, T);
    var linksT = { kicker: T.kicker, text: T.text, extra: T.extra, ende: T.ende };
    if (linksT.kicker || linksT.text || linksT.extra) {
      var SL = passend(g, linksT, L.w, L.h, 1.2, true);
      stapel(g, SL, L.x, L.y + (L.h - SL.h) * 0.48, 'left', P, T);
    }
  }

  /**
   * Eine Folie zeichnen. g ist ein 2D-Kontext, dessen Koordinaten dem
   * Format in voller Größe entsprechen (Vorschauen setzen vorher scale).
   */
  function zeichne(g, liste, i, fmt) {
    var f = liste[i];
    var G = geometrie(fmt);
    var P = istHell(liste, i) ? PAL.hell : PAL.dunkel;
    g.save();
    hintergrund(g, fmt.w, fmt.h, i, P);
    if (f.id === 'nummer1') nummer1(g, f, G, P, fmt);
    else if (fmt.id === 'breit') breit(g, f, G, P);
    else {
      var T = inhalt(f);
      var B = box(G, !!f.quelle);
      var S = passend(g, T, B.w, B.h, G.k);
      stapel(g, S, B.x + B.w / 2, B.y + (B.h - S.h) * (fmt.id === 'story' ? 0.5 : 0.46), 'center', P, T);
    }
    logo(g, G);
    if (f.quelle) quelle(g, f.quelle, G, P);
    fuss(g, G, P, f.id === 'ende');
    g.restore();
  }

  /* Folie als Canvas; breite = Pixelbreite (Vorschau kleiner) */
  function leinwand(i, fmtId, breite, c) {
    var fmt = FMT[fmtId];
    var sk = breite ? breite / fmt.w : 1;
    c = c || document.createElement('canvas');
    c.width = Math.round(fmt.w * sk);
    c.height = Math.round(fmt.h * sk);
    var g = c.getContext('2d');
    g.setTransform(sk, 0, 0, sk, 0, 0);
    zeichne(g, D.folien, i, fmt);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return c;
  }

  function beschreibung(f) {
    return [f.kicker, f.gross, f.text, f.extra, f.quelle].filter(Boolean).join('. ').replace(/\.\./g, '.');
  }
  function dateiname(i, fmtId) {
    var nr = String(i + 1);
    if (nr.length < 2) nr = '0' + nr;
    return 'burger-wrapped-' + D.jahr + '-' + nr + '-' + D.folien[i].id + '-' + fmtId + '.png';
  }
  function alsDatei(i, fmtId) {
    var c = leinwand(i, fmtId);
    return new Promise(function (res, rej) {
      try {
        c.toBlob(function (b) {
          c.width = 0; c.height = 0;   // Speicher auf dem Handy gleich wieder freigeben
          if (!b) { rej(new Error('kein Bild')); return; }
          try { res(new File([b], dateiname(i, fmtId), { type: 'image/png' })); } catch (e) { b.name = dateiname(i, fmtId); res(b); }
        }, 'image/png');
      } catch (e) { rej(e); }
    });
  }

  /* ------------------------------------------------------------------
     STORY
     ------------------------------------------------------------------ */
  var S = {
    offen: false, i: 0, vergangen: 0, letzt: 0, raf: 0, vorn: null, hinten: null,
    halten: false, taste: false, blatt: false, weg: false, druck: null, opener: null, leer: false,
  };
  function pausiert() { return S.halten || S.taste || S.blatt || S.weg; }

  function storyAuf(opener) {
    if (S.offen) return;
    S.opener = opener || document.activeElement;
    var start = function () {
      if (!D || !D.folien || !D.folien.length) { meldung('Noch keine Daten. Bitte gleich noch einmal.', 'err'); return; }
      var ov = $('wrStory');
      S.offen = true; S.i = 0; S.vergangen = 0; S.taste = false; S.blatt = false; S.halten = false;
      S.vorn = $('wrBildA'); S.hinten = $('wrBildB');
      S.vorn.classList.remove('vorne'); S.hinten.classList.remove('vorne');
      ov.setAttribute('aria-label', 'Burger Wrapped ' + D.jahr);
      fortschrittBauen();
      ov.hidden = false;
      document.body.style.overflow = 'hidden';
      $('wrWarte').hidden = false;
      setTimeout(function () { if (S.offen) { try { $('wrWeiter').focus({ preventScroll: true }); } catch (e) {} } }, 40);
      vorbereiten().then(function () {
        if (!S.offen) return;
        $('wrWarte').hidden = true;
        zeige(0, true);
        S.letzt = jetzt();
        schleife();
      });
    };
    if (D) start();
    else {
      busy(S.opener, true);
      laden().then(function () { busy(S.opener, false); start(); });
    }
  }
  function storyZu() {
    if (!S.offen) return;
    exportZu(true);
    S.offen = false;
    cancelAnimationFrame(S.raf);
    $('wrStory').hidden = true;
    document.body.style.overflow = '';
    // Zwei Bilder in voller Größe belegen auf dem Handy spürbar Speicher
    ['wrBildA', 'wrBildB'].forEach(function (id) { var c = $(id); c.width = 0; c.height = 0; c.classList.remove('vorne'); });
    var o = S.opener && S.opener.isConnected ? S.opener : $('wrAnsehen');
    if (o) { try { o.focus({ preventScroll: true }); } catch (e) { o.focus(); } }
    // Abgleich während der Story fertig geworden: jetzt die neuen Folien holen
    if (SU.nachladen) { SU.nachladen = false; laden(true); }
  }

  function fortschrittBauen() {
    var f = $('wrFortschritt');
    var h = '';
    for (var i = 0; i < D.folien.length; i++) h += '<span><i></i></span>';
    f.innerHTML = h;
  }
  function fortschritt() {
    var teile = $('wrFortschritt').children;
    var anteil = ruhig() ? 1 : Math.min(1, S.vergangen / DAUER_MS);
    for (var j = 0; j < teile.length; j++) {
      var w = j < S.i ? 1 : (j === S.i ? anteil : 0);
      teile[j].firstChild.style.transform = 'scaleX(' + w + ')';
    }
  }

  /* hand: Blättern per Hand wird mit dem Inhalt angesagt, das automatische
     Weiterblättern nie (sonst redet der Screenreader alle 5 s dazwischen) */
  function zeige(i, sofort, hand) {
    var n = D.folien.length;
    S.i = Math.max(0, Math.min(n - 1, i));
    S.vergangen = 0;
    var ziel = S.hinten;
    leinwand(S.i, 'story', 0, ziel);
    ziel.setAttribute('aria-label', 'Folie ' + (S.i + 1) + ' von ' + n + ': ' + beschreibung(D.folien[S.i]));
    ziel.removeAttribute('aria-hidden');
    S.vorn.setAttribute('aria-hidden', 'true');
    // Überblendung: die neue Folie kommt nach vorn, die alte blendet aus.
    // Mitten in einer Überblendung übernimmt CSS den aktuellen Wert.
    ziel.classList.toggle('sofort', !!sofort);
    S.vorn.classList.toggle('sofort', !!sofort);
    ziel.classList.add('vorne');
    S.vorn.classList.remove('vorne');
    S.hinten = S.vorn;
    S.vorn = ziel;
    $('wrStand').textContent = 'Folie ' + (S.i + 1) + ' von ' + n;
    $('wrAnsageStory').textContent = hand ? 'Folie ' + (S.i + 1) + ' von ' + n + ': ' + beschreibung(D.folien[S.i]) : '';
    fortschritt();
  }
  function weiter() {
    if (S.i < D.folien.length - 1) zeige(S.i + 1, false, true);
    else { S.vergangen = DAUER_MS; fortschritt(); }
  }
  function zurueck() {
    if (S.i > 0) zeige(S.i - 1, false, true);
    else { S.vergangen = 0; fortschritt(); }
  }

  function schleife() {
    cancelAnimationFrame(S.raf);
    var tick = function () {
      if (!S.offen) return;
      var t = jetzt(), dt = Math.min(100, t - S.letzt);
      S.letzt = t;
      if (!pausiert() && !ruhig() && S.vergangen < DAUER_MS) {
        S.vergangen += dt;
        if (S.vergangen >= DAUER_MS) {
          if (S.i < D.folien.length - 1) zeige(S.i + 1);
          else S.vergangen = DAUER_MS;
        }
        fortschritt();
      }
      $('wrPausiert').hidden = !(S.taste && !ruhig());
      S.raf = requestAnimationFrame(tick);
    };
    S.raf = requestAnimationFrame(tick);
  }

  /* Tippen links zurück, rechts weiter; gedrückt halten pausiert */
  function druckStart(e) {
    if (e.button !== undefined && e.button !== 0) return;
    S.druck = { x: e.clientX, y: e.clientY, t: jetzt(), ziel: e.currentTarget, id: e.pointerId, bewegt: false };
    S.halten = true;
    $('wrRahmen').classList.add('gedrueckt');
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (x) {}
  }
  function druckZug(e) {
    var d = S.druck;
    if (!d || d.id !== e.pointerId) return;
    if (Math.abs(e.clientX - d.x) > 10 || Math.abs(e.clientY - d.y) > 10) d.bewegt = true;
  }
  function druckEnde(e, abbruch) {
    var d = S.druck;
    if (!d || d.id !== e.pointerId) return;
    S.druck = null;
    S.halten = false;
    $('wrRahmen').classList.remove('gedrueckt');
    S.letzt = jetzt();
    if (abbruch || d.bewegt || jetzt() - d.t > 350) return;
    if (d.ziel.id === 'wrZurueck') zurueck(); else weiter();
  }
  /* Tastatur auf den Zonen (Enter): click mit detail 0 */
  function zonenKlick(e) {
    if (e.detail !== 0 || S.leer) return;   // Leertaste pausiert nur, blättert nicht
    if (e.currentTarget.id === 'wrZurueck') zurueck(); else weiter();
  }

  /* ------------------------------------------------------------------
     EXPORT
     ------------------------------------------------------------------ */
  var X = { offen: false, fmt: 'story', aus: {}, dateien: {}, arbeit: 0, opener: null, gross: -1, kannTeilen: null };

  function kannTeilen() {
    if (X.kannTeilen !== null) return X.kannTeilen;
    var ja = false;
    try {
      var probe = new File([new Blob(['x'], { type: 'image/png' })], 'probe.png', { type: 'image/png' });
      ja = !!(navigator.canShare && navigator.share && navigator.canShare({ files: [probe] }));
    } catch (e) { ja = false; }
    X.kannTeilen = ja;
    return ja;
  }

  function exportAuf() {
    if (!D || X.offen) return;
    X.offen = true;
    X.opener = document.activeElement;
    S.blatt = true;
    X.aus = {};
    D.folien.forEach(function (f, i) { X.aus[i] = true; });
    var teilen = kannTeilen();
    $('wrTeilen').hidden = !teilen;
    $('wrTeilen').className = teilen ? 'btn' : 'btn-ghost';
    $('wrLadenBtn').className = teilen ? 'btn-ghost' : 'btn';
    formatSetzen(X.fmt);
    $('wrExportOv').hidden = false;
    setTimeout(function () { if (X.offen) $('wrExportSheet').focus(); }, 40);
  }
  function exportZu(still) {
    if (!X.offen) return;
    grossZu(true);
    X.offen = false;
    X.arbeit++;
    $('wrExportOv').hidden = true;
    $('wrRaster').innerHTML = '';
    S.blatt = false;
    S.letzt = jetzt();
    if (!still) {
      var o = X.opener && X.opener.isConnected ? X.opener : $('wrExportieren');
      if (o) { try { o.focus({ preventScroll: true }); } catch (e) {} }
    }
  }

  function formatSetzen(id) {
    X.fmt = FMT[id] ? id : 'story';
    // Vorbereitete Teilen-Dateien nur für das gewählte Format behalten
    var behalten = X.dateien[X.fmt];
    X.dateien = {};
    if (behalten) X.dateien[X.fmt] = behalten;
    var knoepfe = $('wrFormate').querySelectorAll('[data-wr-format]');
    for (var i = 0; i < knoepfe.length; i++) knoepfe[i].setAttribute('aria-pressed', knoepfe[i].getAttribute('data-wr-format') === X.fmt ? 'true' : 'false');
    rasterBauen();
    if (kannTeilen()) dateienVorbereiten();
  }

  function auswahlText() {
    var n = D.folien.length, a = 0;
    for (var i = 0; i < n; i++) if (X.aus[i]) a++;
    $('wrAuswahl').textContent = a + ' von ' + n + ' Folien ausgewählt';
    $('wrLadenBtn').disabled = !a;
    $('wrTeilen').disabled = !a;
  }

  function rasterBauen() {
    var r = $('wrRaster');
    var fmt = FMT[X.fmt];
    r.setAttribute('data-format', X.fmt);
    var h = '';
    D.folien.forEach(function (f, i) {
      var name = 'Folie ' + (i + 1);
      h += '<div class="wr-kachel' + (X.aus[i] ? '' : ' aus') + '" data-wr-i="' + i + '">'
        + '<button type="button" class="wr-vorschau" data-wr-gross="' + i + '" aria-label="' + name + ' groß ansehen" style="aspect-ratio:' + fmt.w + '/' + fmt.h + '"></button>'
        + '<label class="wr-haken"><input type="checkbox" data-wr-haken="' + i + '"' + (X.aus[i] ? ' checked' : '') + '><span class="sr-only">' + name + ' auswählen</span></label>'
        + '</div>';
    });
    r.innerHTML = h;
    // Label mit Inhalt der Folie (als Attribut gesetzt, nicht in den HTML-Text gebaut)
    D.folien.forEach(function (f, i) {
      var b = r.querySelector('[data-wr-gross="' + i + '"]');
      if (b) b.setAttribute('aria-label', 'Folie ' + (i + 1) + ': ' + beschreibung(f) + ', groß ansehen');
    });
    auswahlText();
    var arbeit = ++X.arbeit;
    var breite = X.fmt === 'breit' ? 480 : 300;
    vorbereiten().then(function () {
      var i = 0;
      var naechste = function () {
        if (arbeit !== X.arbeit || !X.offen || i >= D.folien.length) return;
        var ziel = r.querySelector('[data-wr-gross="' + i + '"]');
        if (ziel) {
          var c = leinwand(i, X.fmt, breite);
          c.setAttribute('aria-hidden', 'true');
          ziel.appendChild(c);
        }
        i++;
        requestAnimationFrame(naechste);
      };
      naechste();
    });
  }

  /* Für Teilen vorab erzeugen: navigator.share braucht den frischen Tipp */
  function dateienVorbereiten() {
    var fmt = X.fmt, arbeit = X.arbeit, st = stand;
    var ablage = X.dateien[fmt] || (X.dateien[fmt] = {});
    vorbereiten().then(function () {
      var i = 0;
      var naechste = function () {
        // neues Format, neuer Datenstand oder Blatt zu: diese Kette endet
        if (!X.offen || arbeit !== X.arbeit || st !== stand || i >= D.folien.length) return;
        var j = i++;
        if (ablage[j]) { naechste(); return; }
        alsDatei(j, fmt).then(function (d) { if (st === stand) ablage[j] = d; }, function () {}).then(function () { setTimeout(naechste, 30); });
      };
      setTimeout(naechste, 200);
    });
  }
  function gewaehlteDateien(fmt) {
    var ablage = X.dateien[fmt] || (X.dateien[fmt] = {});
    var liste = [];
    var kette = Promise.resolve();
    D.folien.forEach(function (f, i) {
      if (!X.aus[i]) return;
      kette = kette.then(function () {
        if (ablage[i]) { liste.push(ablage[i]); return; }
        return alsDatei(i, fmt).then(function (d) { ablage[i] = d; liste.push(d); });
      });
    });
    return kette.then(function () { return liste; });
  }
  function bereitAlle(fmt) {
    var ablage = X.dateien[fmt] || {};
    for (var i = 0; i < D.folien.length; i++) if (X.aus[i] && !ablage[i]) return null;
    var liste = [];
    for (var j = 0; j < D.folien.length; j++) if (X.aus[j]) liste.push(ablage[j]);
    return liste;
  }

  function teilen() {
    var btn = $('wrTeilen');
    if (btn.classList.contains('is-busy')) return;
    var fmt = X.fmt;
    var fertig = bereitAlle(fmt);
    var los = function (dateien) {
      return navigator.share({ files: dateien, title: 'Burger Wrapped ' + D.jahr }).catch(function (e) {
        if (e && e.name === 'AbortError') return;
        if (e && e.name === 'NotAllowedError') { meldung('Bilder sind bereit. Bitte noch einmal auf Teilen tippen.'); return; }
        meldung('Teilen hat nicht geklappt. Lade die Bilder stattdessen.', 'err');
      });
    };
    if (fertig) { los(fertig); return; }
    busy(btn, true);
    gewaehlteDateien(fmt).then(function (d) { busy(btn, false); return los(d); }, function () {
      busy(btn, false);
      meldung('Die Bilder ließen sich nicht erstellen.', 'err');
    });
  }

  function herunterladen() {
    var btn = $('wrLadenBtn');
    if (btn.classList.contains('is-busy')) return;
    var fmt = X.fmt;
    var nummern = [];
    D.folien.forEach(function (f, i) { if (X.aus[i]) nummern.push(i); });
    if (!nummern.length) return;
    busy(btn, true);
    var ablage = X.dateien[fmt] || (X.dateien[fmt] = {});
    var kette = Promise.resolve();
    nummern.forEach(function (i, n) {
      kette = kette.then(function () {
        return (ablage[i] ? Promise.resolve(ablage[i]) : alsDatei(i, fmt)).then(function (d) {
          ablage[i] = d;
          var url = URL.createObjectURL(d);
          var a = document.createElement('a');
          a.href = url;
          a.download = dateiname(i, fmt);
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
          $('wrAuswahl').textContent = 'Bild ' + (n + 1) + ' von ' + nummern.length + ' geladen';
          return warte(380);
        });
      });
    });
    kette.then(function () { meldung(nummern.length === 1 ? '1 Bild geladen' : nummern.length + ' Bilder geladen', 'ok'); }, function () {
      meldung('Ein Bild ließ sich nicht erstellen.', 'err');
    }).then(function () { busy(btn, false); setTimeout(function () { if (X.offen) auswahlText(); }, 1500); });
  }

  function haken(i, an) {
    X.aus[i] = !!an;
    var k = $('wrRaster').querySelector('[data-wr-i="' + i + '"]');
    if (k) {
      k.classList.toggle('aus', !an);
      var cb = k.querySelector('input');
      if (cb) cb.checked = !!an;
    }
    if (X.gross === i) $('wrGrossHaken').checked = !!an;
    auswahlText();
  }

  function grossAuf(i) {
    X.gross = i;
    var fmt = FMT[X.fmt];
    var platz = $('wrGrossBild');
    platz.innerHTML = '';
    platz.setAttribute('data-format', X.fmt);
    var c = leinwand(i, X.fmt);
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', beschreibung(D.folien[i]));
    c.style.width = 'min(100cqw, calc(100cqh * ' + (fmt.w / fmt.h).toFixed(4) + '))';
    platz.appendChild(c);
    $('wrGrossTitel').textContent = 'Folie ' + (i + 1) + ' von ' + D.folien.length + ' · ' + fmt.name;
    $('wrGrossHaken').checked = !!X.aus[i];
    $('wrGross').hidden = false;
    setTimeout(function () { try { $('wrGrossZu').focus({ preventScroll: true }); } catch (e) {} }, 30);
  }
  function grossZu(still) {
    if (X.gross < 0) return;
    var i = X.gross;
    X.gross = -1;
    var c = $('wrGrossBild').querySelector('canvas');
    if (c) { c.width = 0; c.height = 0; }
    $('wrGrossBild').innerHTML = '';
    $('wrGross').hidden = true;
    if (!still) {
      var b = $('wrRaster').querySelector('[data-wr-gross="' + i + '"]');
      if (b) { try { b.focus({ preventScroll: true }); } catch (e) {} }
    }
  }

  /* ------------------------------------------------------------------
     FOKUS UND TASTEN
     ------------------------------------------------------------------ */
  function fokusFalle(e, wurzel) {
    var liste = Array.prototype.filter.call(wurzel.querySelectorAll('button:not([disabled]),input:not([disabled]),[tabindex="0"]'), function (x) {
      return x.offsetParent !== null && !x.closest('[hidden]');
    });
    if (!liste.length) return;
    var erster = liste[0], letzter = liste[liste.length - 1];
    if (e.shiftKey && (document.activeElement === erster || !wurzel.contains(document.activeElement))) { e.preventDefault(); letzter.focus(); }
    else if (!e.shiftKey && (document.activeElement === letzter || !wurzel.contains(document.activeElement))) { e.preventDefault(); erster.focus(); }
  }

  function taste(e) {
    if (X.gross >= 0) {
      if (e.key === 'Escape') { e.preventDefault(); grossZu(); }
      else if (e.key === 'Tab') fokusFalle(e, $('wrGross'));
      return;
    }
    if (X.offen) {
      if (e.key === 'Escape') { e.preventDefault(); exportZu(); }
      else if (e.key === 'Tab') fokusFalle(e, $('wrExportSheet'));
      return;
    }
    if (!S.offen) return;
    var ziel = e.target;
    if (e.key === 'Escape') { e.preventDefault(); storyZu(); return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); weiter(); return; }
    if (e.key === 'ArrowLeft') { e.preventDefault(); zurueck(); return; }
    if ((e.key === ' ' || e.key === 'Spacebar') && !(ziel && (ziel.id === 'wrExportieren' || ziel.id === 'wrStoryZu'))) {
      e.preventDefault();
      S.leer = true;
      if (!e.repeat) { S.taste = !S.taste; S.letzt = jetzt(); }
      return;
    }
    if (e.key === 'Tab') fokusFalle(e, $('wrStory'));
  }

  /* ------------------------------------------------------------------
     START
     ------------------------------------------------------------------ */
  function verbinden() {
    if (!$('wrCard')) return;
    $('wrAnsehen').addEventListener('click', function () { storyAuf($('wrAnsehen')); });
    $('wrSumupBtn').addEventListener('click', sumupLos);
    $('wrEintragen').addEventListener('click', function () { formAuf(); });
    $('wrForm').addEventListener('submit', speichern);
    $('wrForm').addEventListener('input', function (e) {
      formGeaendert = true;
      if (e.target && e.target.id === 'wrF_highlight') zaehler();
      if (e.target && e.target.getAttribute('aria-invalid') === 'true') {
        e.target.removeAttribute('aria-invalid');
        var p = $(e.target.id + '_fehler');
        if (p) p.textContent = '';
      }
    });

    $('wrStoryZu').addEventListener('click', storyZu);
    ['wrZurueck', 'wrWeiter'].forEach(function (id) {
      var z = $(id);
      z.addEventListener('pointerdown', druckStart);
      z.addEventListener('pointermove', druckZug);
      z.addEventListener('pointerup', function (e) { druckEnde(e, false); });
      z.addEventListener('pointercancel', function (e) { druckEnde(e, true); });
      z.addEventListener('lostpointercapture', function (e) { druckEnde(e, true); });
      z.addEventListener('click', zonenKlick);
      z.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    });
    $('wrExportieren').addEventListener('click', exportAuf);

    $('wrExportZu').addEventListener('click', function () { exportZu(); });
    $('wrExportOv').addEventListener('click', function (e) {
      if (e.target === $('wrExportOv')) { exportZu(); return; }
      var fb = e.target.closest('[data-wr-format]');
      if (fb) { formatSetzen(fb.getAttribute('data-wr-format')); return; }
      var gb = e.target.closest('[data-wr-gross]');
      if (gb) { grossAuf(Number(gb.getAttribute('data-wr-gross'))); return; }
    });
    $('wrRaster').addEventListener('change', function (e) {
      var h = e.target.closest('[data-wr-haken]');
      if (h) haken(Number(h.getAttribute('data-wr-haken')), h.checked);
    });
    $('wrTeilen').addEventListener('click', teilen);
    $('wrLadenBtn').addEventListener('click', herunterladen);
    $('wrGrossZu').addEventListener('click', function () { grossZu(); });
    $('wrGross').addEventListener('click', function (e) { if (e.target === $('wrGross') || e.target === $('wrGrossBild')) grossZu(); });
    $('wrGrossHaken').addEventListener('change', function () { if (X.gross >= 0) haken(X.gross, $('wrGrossHaken').checked); });

    document.addEventListener('keydown', taste);
    document.addEventListener('keyup', function (e) {
      if (e.key === ' ' || e.key === 'Spacebar') setTimeout(function () { S.leer = false; }, 0);
    });
    document.addEventListener('visibilitychange', function () { S.weg = document.hidden; S.letzt = jetzt(); });

    // Reiter „Zahlen“ war schon offen, bevor diese Datei geladen war (?tab=stats)
    var pane = $('pane-stats');
    if (pane && !pane.classList.contains('hidden') && admin() && sitzung()) { rolle(); laden(); }
  }

  /* Rolle gewechselt: Karte nur für admin und superadmin */
  function rolle() {
    var an = admin();
    karte(an);
    if (!an) { storyZu(); D = null; }
  }

  /* Abmelden: nichts vom letzten Admin stehen lassen */
  function reset() {
    seq++;
    laeuft = null;
    storyZu();
    D = null;
    stand++;
    X.dateien = {};
    RES.bild = {};
    formGeaendert = false;
    SU.aktiv = false; SU.auto = false; SU.hinweis = null; SU.nachladen = false; SU.pausen = 0; SU.nochmal = 0; SU.warten = null;
    busy($('wrSumupBtn'), false);
    platzhalter(null);
    if ($('wrSumup')) $('wrSumup').hidden = true;
    karte(false);
    if ($('wrTitel')) $('wrTitel').textContent = 'Burger Wrapped';
    basisZeile('');
    if ($('wrForm')) {
      FELDER.concat(['highlight']).forEach(function (f) { var i = $('wrF_' + f); if (i) i.value = ''; });
      fehlerWeg();
      formAuf(false);
    }
  }

  window.GNCWrapped = {
    laden: function () { rolle(); return laden(); },
    rolle: rolle,
    reset: reset,
    // Für Prüfungen: eine Folie als Canvas (Format story, post, quadrat, breit)
    leinwand: function (i, fmtId, breite) { return vorbereiten().then(function () { return leinwand(i, fmtId, breite); }); },
    daten: function () { return D; },
    dateiFormate: function () { return Object.keys(X.dateien); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', verbinden);
  else verbinden();
})();
