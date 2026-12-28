/**
 * feinschliff.js – Verhalten zu feinschliff.css (19.11.2026)
 * ----------------------------------------------------------------------------
 * 1. Sheets wegziehen: Menü-Baukasten, Dip-Auswahl, Rechtstexte, Konto und
 *    Gruppenbestellung sind auf dem Handy Bottom-Sheets. Ganz oben im Inhalt
 *    nach unten ziehen schiebt das Sheet mit dem Finger mit (1:1), beim
 *    Loslassen entscheiden Weg und Schwung: schließen oder zurückfedern.
 *    Greift man ein laufendes Zurückfedern, übernimmt die Geste den
 *    aktuellen Stand (unterbrechbar). Nach oben gibt es Gummiband-Widerstand.
 *    Feder und Gummiband teilt sich das mit dem Warenkorb (window.__gncMotion).
 * 2. Einmalcodes (autocomplete="one-time-code"): nur Ziffern, eingefügte Codes
 *    mit Leerzeichen werden gesäubert, bei 6 Ziffern bestätigt das Feld von
 *    selbst, Enter bestätigt ebenfalls. Sechs gezeichnete Zellen rücken mit,
 *    das Eingabefeld bleibt ein einziges (Autofill, Einfügen, Vorlesen).
 * 3. Speisekarte filtern: Karten gleiten an ihren neuen Platz.
 * 4. Inhalt tauschen (Slider, Kassenschritte): Alt und Neu überlappen sich.
 * 5. Gemeinsam mit den Unterseiten: schrumpfender Kopf, Navigationslinie,
 *    Lichtkante, Einblenden beim Scrollen, Akkordeons. Der Block zwischen
 *    GEMEINSAM:START und :ENDE wird beim Bauen nach seitenkopf.js kopiert.
 * ----------------------------------------------------------------------------
 */
(function () {
  'use strict';
  if (document.documentElement) document.documentElement.classList.add('fein');   // Stile, die dieses Skript brauchen

  /* ---- 1. Sheets wegziehen --------------------------------------------- */
  var SHEETS = [
    { ov: 'upsellOverlay', sheet: '.upsell-modal', zu: 'closeUpsell' },
    { ov: 'dipOverlay', sheet: '.upsell-modal', zu: 'closeDipConfig' },
    { ov: 'modalOverlay', sheet: '.modal', zu: 'closeModal' },
    { ov: 'accountOverlay', sheet: ':scope > div', zu: 'closeAccountOverlay' },
    { ov: 'groupOverlay', sheet: ':scope > div', zu: 'closeGroupOverlay' },
  ];
  var schmal = window.matchMedia ? matchMedia('(max-width: 640px)') : { matches: false };
  var HYST = 10, FLICK_V = 700, FLICK_MIN = 40, VMAX = 4000;

  function sheetEinrichten(cfg) {
    var ov = document.getElementById(cfg.ov);
    if (!ov) return;
    var sheet = ov.querySelector(cfg.sheet);
    if (!sheet) return;
    var g = null, stopp = null, y = 0, grund = null;

    function M() { return window.__gncMotion || {}; }
    function hoehe() { return sheet.getBoundingClientRect().height || window.innerHeight; }
    function malen(wert) {
      y = wert;
      sheet.style.transform = wert ? 'translate3d(0,' + wert + 'px,0)' : '';
      // Der Schleier lichtet sich mit dem Weg, Rückmeldung während der Geste
      var anteil = Math.max(0, Math.min(1, wert / hoehe()));
      ov.style.transition = 'none';
      ov.style.opacity = wert > 0 ? String(1 - anteil * 0.85) : '';
    }
    function aufraeumen() {
      sheet.classList.remove('sheet-zieht');
      sheet.style.transform = '';
      ov.style.opacity = '';
      ov.style.transition = '';
      y = 0;
    }

    sheet.addEventListener('touchstart', function (e) {
      if (!schmal.matches || e.touches.length !== 1) return;
      if (stopp) { stopp(); stopp = null; }        // laufende Feder greifen
      var p = e.touches[0];
      g = { x: p.clientX, y: p.clientY, basis: y, scharf: false, aus: false, verlauf: [{ y: p.clientY, t: performance.now() }] };
    }, { passive: true });

    sheet.addEventListener('touchmove', function (e) {
      if (!g || g.aus) return;
      var p = e.touches[0], dx = p.clientX - g.x, dy = p.clientY - g.y;
      if (!g.scharf) {
        if (Math.abs(dx) < HYST && Math.abs(dy) < HYST) return;
        // Nur nach unten, nur wenn der Inhalt oben steht, nicht in Feldern
        var feld = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]');
        if (Math.abs(dx) > Math.abs(dy) || (dy < 0 && g.basis === 0) || sheet.scrollTop > 0 || feld) { g.aus = true; return; }
        g.scharf = true;
        g.y = p.clientY;                          // ab hier 1:1, ohne Sprung um die Hysterese
        sheet.classList.add('sheet-zieht');
        dy = 0;
      }
      e.preventDefault();
      var wert = g.basis + dy;
      if (wert < 0) wert = M().rubber ? -M().rubber(-wert, hoehe()) : wert * 0.3;
      malen(wert);
      var jetzt = performance.now(), letzter = g.verlauf[g.verlauf.length - 1];
      if (jetzt - letzter.t >= 25) { g.verlauf.push({ y: p.clientY, t: jetzt }); if (g.verlauf.length > 5) g.verlauf.shift(); }
    }, { passive: false });

    function ende() {
      if (!g) return;
      var geste = g; g = null;
      if (!geste.scharf && !y) return;             // nur ein Tipp. Unterwegs gegriffen: weiter an den Platz
      var a = geste.verlauf[0], b = geste.verlauf[geste.verlauf.length - 1];
      var v = b.t > a.t ? Math.max(-VMAX, Math.min(VMAX, (b.y - a.y) / (b.t - a.t) * 1000)) : 0;
      if (performance.now() - b.t > 100 || (y < 0 && v < 0)) v = 0;   // Finger stand still oder oben am Anschlag
      var h = hoehe();
      var zu = y > h * 0.33 || (v >= FLICK_V && y >= FLICK_MIN);
      var feder = M().spring;
      if (zu) {
        if (window.hapticTick) window.hapticTick(10);
        var fertig = function () {
          if (typeof window[cfg.zu] === 'function') window[cfg.zu]();
          // Erst aufräumen, wenn das Fenster zu ist, sonst blitzt es kurz auf
          setTimeout(aufraeumen, 260);
        };
        if (feder) stopp = feder(y, h, Math.max(v, 0), malen, fertig); else { malen(h); fertig(); }
      } else if (feder) {
        stopp = feder(y, 0, v, malen, function () { stopp = null; aufraeumen(); });
      } else { aufraeumen(); }
    }
    sheet.addEventListener('touchend', ende, { passive: true });
    sheet.addEventListener('touchcancel', ende, { passive: true });
  }

  function sheetsStart() { SHEETS.forEach(sheetEinrichten); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sheetsStart); else sheetsStart();

  /* ---- 2. Einmalcodes ---------------------------------------------------- */
  var CODE = 'input[autocomplete="one-time-code"]';
  // Was die sechs Zellen zeigen: Ziffern, und wo die nächste hinkommt
  function codeZellen(wert, fokus) {
    var z = [];
    for (var i = 0; i < 6; i++) z.push({ zeichen: wert.charAt(i), aktiv: !!fokus && i === wert.length });
    return z;
  }
  function codeMalen(feld) {
    var huelle = feld.closest('.code-feld');
    if (!huelle) return;
    var stand = codeZellen(feld.value, document.activeElement === feld);
    Array.prototype.forEach.call(huelle.querySelectorAll('.code-zellen > span'), function (el, i) {
      if (el.textContent !== stand[i].zeichen) el.textContent = stand[i].zeichen;
      el.classList.toggle('voll', !!stand[i].zeichen);
      el.classList.toggle('aktiv', stand[i].aktiv);
    });
  }
  // Der Cursor steht immer hinter der letzten Ziffer, auch beim Tipp in die Mitte
  function codeCursor(feld) {
    try { feld.setSelectionRange(feld.value.length, feld.value.length); } catch (e) {}
  }
  // Nach einem falschen Code: leer und bereit für den nächsten Versuch
  window.codeFeldLeeren = function (feld) {
    if (!feld) return;
    feld.value = '';
    delete feld.dataset.gncCode;
    try { feld.focus({ preventScroll: true }); } catch (e) {}
    codeMalen(feld);
  };
  function bestaetigenKnopf(feld) {
    for (var n = (feld.closest('.code-feld') || feld).nextElementSibling; n; n = n.nextElementSibling) {
      if (n.matches('button')) return n;
      var b = n.querySelector && n.querySelector('button');
      if (b) return b;
    }
    return null;
  }
  function bestaetigen(feld) {
    var k = bestaetigenKnopf(feld);
    if (k && !k.disabled && !k.classList.contains('is-busy')) k.click();
  }
  document.addEventListener('focusin', function (e) {
    var f = e.target;
    if (!f.matches || !f.matches(CODE)) return;
    f.setAttribute('enterkeyhint', 'go');
    f.setAttribute('autocapitalize', 'off');
    f.setAttribute('spellcheck', 'false');
    if (!f.getAttribute('pattern')) f.setAttribute('pattern', '[0-9]*');
    // Platz für eingefügte Codes wie „123 456“: Der Browser würde sie sonst
    // vor dem Säubern auf 6 Zeichen kürzen („123 45“)
    if (f.maxLength > 0 && f.maxLength < 12) f.maxLength = 12;
    codeCursor(f);
    codeMalen(f);
  });
  document.addEventListener('focusout', function (e) {
    if (e.target.matches && e.target.matches(CODE)) setTimeout(codeMalen, 0, e.target);
  });
  document.addEventListener('click', function (e) {
    if (e.target.matches && e.target.matches(CODE)) codeCursor(e.target);
  });
  document.addEventListener('input', function (e) {
    var f = e.target;
    if (!f.matches || !f.matches(CODE)) return;
    var ziffern = f.value.replace(/\D/g, '').slice(0, 6);
    if (ziffern !== f.value) f.value = ziffern;
    codeMalen(f);
    if (ziffern.length === 6) {
      if (f.dataset.gncCode !== ziffern) {           // denselben Code nicht zweimal schicken
        f.dataset.gncCode = ziffern;
        setTimeout(function () { bestaetigen(f); }, 80);
      }
    } else {
      delete f.dataset.gncCode;
    }
  });
  document.addEventListener('keydown', function (e) {
    var f = e.target;
    if (e.key === 'Enter' && f.matches && f.matches(CODE)) { e.preventDefault(); bestaetigen(f); }
  });

  /* ---- 3. Speisekarte filtern --------------------------------------------
     Der Filter baut die Karten neu auf. Vorher und nachher wird gemessen:
     Bleibende Karten gleiten vom alten Platz an den neuen, neue blenden
     nacheinander ein, wegfallende blenden aus. Gemessen wird der sichtbare
     Stand, deshalb darf der nächste Tipp jederzeit dazwischenkommen. */
  function kartenPlan(alt, neu, hoehe) {
    var vorher = {}, plan = [], kommt = 0;
    function imBild(r) { return r.bottom > 0 && r.top < hoehe; }
    alt.forEach(function (a, i) { if (a.k) vorher[a.k] = { r: a.r, i: i }; });
    neu.forEach(function (n, i) {
      if (!n.k) return;
      var a = vorher[n.k];
      delete vorher[n.k];
      if (a && imBild(a.r)) {
        var dx = a.r.left - n.r.left, dy = a.r.top - n.r.top;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) plan.push({ k: n.k, i: i, art: 'gleiten', dx: dx, dy: dy, warten: 0 });
      } else if (imBild(n.r)) {
        plan.push({ k: n.k, i: i, art: 'kommt', warten: Math.min(kommt++ * 24, 180) });
      }
    });
    Object.keys(vorher).forEach(function (k) {
      if (imBild(vorher[k].r)) plan.push({ k: k, i: vorher[k].i, art: 'geht', warten: 0 });
    });
    return plan;
  }
  var rasterLauf = null;
  window.gncFilterFluss = function (raster, neuAufbauen) {
    if (!raster || !raster.animate) { neuAufbauen(); return; }
    if (gemeinsam.ruhig) {
      neuAufbauen();
      raster.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
      return;
    }
    function karten() {
      return Array.prototype.filter.call(raster.children, function (el) { return !el.classList.contains('karte-geht'); });
    }
    function messen(el) { return { k: el.dataset.karte || '', r: el.getBoundingClientRect() }; }
    var KURVE = 'cubic-bezier(0.32, 0.72, 0, 1)';
    var altEl = karten(), alt = altEl.map(messen), hoeheAlt = raster.getBoundingClientRect().height;
    if (rasterLauf) { rasterLauf.cancel(); rasterLauf = null; }
    neuAufbauen();
    var kasten = raster.getBoundingClientRect(), neuEl = karten(), neu = neuEl.map(messen);
    kartenPlan(alt, neu, window.innerHeight).forEach(function (p) {
      if (p.art === 'gleiten') {
        neuEl[p.i].animate([{ translate: p.dx + 'px ' + p.dy + 'px', zIndex: 1 }, { translate: '0px 0px', zIndex: 1 }], { duration: 380, easing: KURVE });
      } else if (p.art === 'kommt') {
        neuEl[p.i].animate([{ opacity: 0, scale: '0.96' }, { opacity: 1, scale: '1' }], { duration: 260, delay: 70 + p.warten, easing: KURVE, fill: 'backwards' });
      } else {
        var el = altEl[p.i], r = alt[p.i].r;
        el.classList.add('karte-geht');
        el.setAttribute('aria-hidden', 'true');
        el.inert = true;
        el.style.cssText = 'left:' + (r.left - kasten.left) + 'px;top:' + (r.top - kasten.top) + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
        raster.appendChild(el);
        var weg = el.animate([{ opacity: 1, scale: '1' }, { opacity: 0, scale: '0.96' }], { duration: 130, easing: 'ease-out', fill: 'forwards' });
        weg.onfinish = weg.oncancel = function () { el.remove(); };
      }
    });
    // Wird die Liste kürzer, rückt der nächste Abschnitt mit, statt hochzuspringen
    var sichtbar = Math.min(hoeheAlt, window.innerHeight - kasten.top);
    if (kasten.height < sichtbar) {
      rasterLauf = raster.animate([{ paddingBottom: (sichtbar - kasten.height) + 'px' }, { paddingBottom: '0px' }], { duration: 380, easing: KURVE });
    }
  };

  /* ---- 4. Inhalt tauschen: Alt und Neu überlappen sich ---------------------
     Das Alte bleibt als stilles Abbild am selben Platz stehen und geht in
     150 ms, das Neue kommt ab 50 ms in 200 ms. So gibt es keine leere Lücke.
     Das Abbild nimmt keine Klicks an, ist weder ansteuerbar noch vorlesbar und
     trägt weder id noch name. Kommt der nächste Wechsel dazwischen, beginnt er
     beim sichtbaren Stand. */
  var SANFT = 'cubic-bezier(0.16, 1, 0.3, 1)';
  function abbild(el) {
    if (!el || !el.offsetParent || !el.animate || el.querySelector('video, iframe')) return null;
    var k = el.cloneNode(true), auswahl = el.querySelectorAll('select');
    Array.prototype.forEach.call(k.querySelectorAll('select'), function (s, i) { s.selectedIndex = auswahl[i].selectedIndex; });
    [k].concat(Array.prototype.slice.call(k.querySelectorAll('*'))).forEach(function (n) {
      ['id', 'name', 'for', 'autofocus', 'aria-live', 'role'].forEach(function (a) { n.removeAttribute(a); });
    });
    k.setAttribute('aria-hidden', 'true');
    k.inert = true;
    k.classList.add('altbild');
    k.style.cssText += ';animation:none;left:' + el.offsetLeft + 'px;top:' + el.offsetTop + 'px;width:' + el.offsetWidth + 'px;height:' + el.offsetHeight + 'px;opacity:' + getComputedStyle(el).opacity;
    return k;
  }
  function abbildWeg(k, dx) {
    var ende = { opacity: 0 };
    if (dx) ende.translate = dx + 'px 0px';
    var lauf = k.animate([ende], { duration: 150, easing: 'ease-out', fill: 'forwards' });
    lauf.onfinish = lauf.oncancel = function () { k.remove(); };
  }
  window.gncAbbild = abbild;
  window.gncAbbildWeg = abbildWeg;
  var tauschNr = 0;
  window.gncTausch = function (elemente, tauschen) {
    var nr = ++tauschNr;
    var paare = elemente.filter(function (el) { return el && el.offsetParent && el.animate; }).map(function (el) {
      // Wartet das alte Bild noch auf seinen Nachfolger, bleibt es einfach stehen.
      // Was schon ausblendet, blendet weiter aus: So reißt schnelles Tippen kein Loch.
      if (el.gncWartet) return { el: el, alt: el.gncWartet };
      return { el: el, alt: +getComputedStyle(el).opacity > 0.01 ? abbild(el) : null, neu: true };
    });
    // Erst alle messen, dann einsetzen
    paare.forEach(function (p) {
      if (p.el.gncKommt) { p.el.gncKommt.cancel(); p.el.gncKommt = null; }
      if (p.alt && p.neu) p.el.offsetParent.appendChild(p.alt);
    });
    tauschen();
    paare.forEach(function (p) {
      function los() {
        if (nr !== tauschNr) return;              // inzwischen ist schon die nächste Auswahl dran
        if (p.alt) abbildWeg(p.alt);
        if (p.el.gncKommt) p.el.gncKommt.cancel();
        p.el.gncWartet = null;
        p.el.gncKommt = p.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 50, easing: SANFT, fill: 'backwards' });
      }
      // Bilder: Das alte bleibt stehen, bis das neue geladen ist
      if (p.el.tagName === 'IMG' && p.el.decode) {
        p.el.gncWartet = p.alt;
        p.el.gncKommt = p.el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: 'forwards' });
        p.el.decode().then(los, los);
      } else los();
    });
  };

  /* ---- 5. Gemeinsam mit den Unterseiten ----------------------------------- */
/* GEMEINSAM:START (Kopie in seitenkopf.js, siehe werkzeug/seiten-bauen.js) */
  var gemeinsam = (function () {
    var ruhig = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var KURVE = 'cubic-bezier(0.32, 0.72, 0, 1)', REIN = 'cubic-bezier(0.16, 1, 0.3, 1)';
    function alle(auswahl, tun) { Array.prototype.forEach.call(document.querySelectorAll(auswahl), tun); }

    /* Kopf wird beim Scrollen flacher. Zwei Schwellen, damit er an der Grenze
       nicht flattert. Bewegt wird nur per transform, der Inhalt rückt nicht. */
    function kopfKlein(klein, y, start) { return klein ? y > start + 24 : y > start + 80; }
    function kopf() {
      var leiste = document.querySelector('.nav, .sk-kopf');
      if (!leiste || ruhig) return;
      var klein = false, bild = 0;
      function pruefen() {
        bild = 0;
        // In der App blendet sich die Leiste selbst aus
        var app = document.body.classList.contains('app-forced') || document.documentElement.classList.contains('sk-app');
        var davor = leiste.previousElementSibling;
        var start = davor && davor.offsetHeight ? Math.max(0, davor.getBoundingClientRect().bottom + window.scrollY) : 0;
        var soll = !app && kopfKlein(klein, window.scrollY, start);
        if (soll !== klein) { klein = soll; leiste.classList.toggle('kopf-klein', klein); }
      }
      window.addEventListener('scroll', function () { if (!bild) bild = requestAnimationFrame(pruefen); }, { passive: true });
      pruefen();
    }

    /* Navigationslinie: eine Linie für alle Punkte. Sie läuft zum aktiven
       Abschnitt oder zum Punkt unter der Maus, die hintere Kante eilt nach. */
    function linienWeg(liste, ziel, vorher) {
      var left = ziel.left - liste.left, right = liste.right - ziel.right;
      return { left: left, right: right, richtung: !vorher || left >= vorher.left ? 'rechts' : 'links' };
    }
    function linie() {
      alle('.nav-links, .sk-links', function (liste) {
        var strich = document.createElement(liste.tagName === 'UL' ? 'li' : 'span');
        strich.className = 'linie';
        strich.setAttribute('aria-hidden', 'true');
        liste.appendChild(strich);
        liste.classList.add('hat-linie');
        var maus = null, stand = null;
        function malen(ohneWeg) {
          var ziel = maus || liste.querySelector('a[aria-current]');
          if (!ziel || !ziel.offsetWidth) { strich.classList.remove('an'); stand = null; return; }
          var weg = linienWeg(liste.getBoundingClientRect(), ziel.getBoundingClientRect(), stand);
          var frisch = !stand || ohneWeg === true;
          strich.classList.remove('linie-rechts', 'linie-links');
          if (!frisch) strich.classList.add('linie-' + weg.richtung);
          strich.style.left = weg.left + 'px';
          strich.style.right = weg.right + 'px';
          if (frisch) void strich.offsetWidth;      // Lage sofort, dann erst aufziehen
          strich.classList.add('an');
          stand = weg;
        }
        liste.addEventListener('pointerover', function (e) {
          var a = e.pointerType === 'mouse' && e.target.closest ? e.target.closest('a') : null;
          if (a && a !== maus) { maus = a; malen(); }
        });
        liste.addEventListener('pointerleave', function () { if (maus) { maus = null; malen(); } });
        if (window.MutationObserver) new MutationObserver(function () { malen(); }).observe(liste, { subtree: true, attributes: true, attributeFilter: ['aria-current'] });
        if (window.ResizeObserver) new ResizeObserver(function () { malen(true); }).observe(liste);
        document.addEventListener('gnc-sprache', function () { malen(true); });
        malen(true);
      });
    }

    /* Lichtkante: Der Rand der Karte unter der Maus ist dort hell, wo die Maus ist. */
    function licht() {
      if (ruhig || !window.matchMedia || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
      var karte = null, x = 0, y = 0, bild = 0;
      document.addEventListener('pointermove', function (e) {
        var k = e.target.closest ? e.target.closest('.menu-card, .comparison-card, .cat-card') : null;
        if (!k) return;
        karte = k; x = e.clientX; y = e.clientY;
        if (!bild) bild = requestAnimationFrame(function () {
          bild = 0;
          var r = karte.getBoundingClientRect();
          karte.style.setProperty('--licht-x', (x - r.left).toFixed(1) + 'px');
          karte.style.setProperty('--licht-y', (y - r.top).toFixed(1) + 'px');
        });
      }, { passive: true });
    }

    /* Einblenden beim Scrollen: nur was beim Laden unterhalb des Bildes liegt,
       einmal, in Leserichtung gestaffelt. Die Speisekarte bleibt außen vor,
       dort wird schnell geblättert und jede Mengenänderung baut sie neu auf.
       Eigenes, ruhiges Tempo: 250 ms gehören zu Knöpfen und Menüs, große
       Blöcke ploppen damit auf. */
    var RUHIG = 'cubic-bezier(0.33, 1, 0.68, 1)';
    var ZIELE = '.reveal, .faq-item, main .card, main .step, main .schritt, main .gruppe, main .zone, main .term, main details';
    function staffeln(eintraege) {
      return eintraege.slice().sort(function (a, b) {
        var oben = a.boundingClientRect.top - b.boundingClientRect.top;
        return Math.abs(oben) > 8 ? oben : a.boundingClientRect.left - b.boundingClientRect.left;
      }).map(function (e, i) { return { e: e, warten: Math.min(i * 60, 240) }; });
    }
    var DETAIL = '.comparison-badge, .cat-badge, .badge';
    /* Foto aufdecken: Die Kante läuft von unten nach oben, das Bild steht still.
       Erst wenn es geladen ist, sonst würde eine leere Fläche aufgedeckt. */
    function aufdecken(el, warten) {
      var bild = el.querySelector('img'), los = false;
      function start() {
        if (los) return;
        los = true;
        el.classList.remove('rv-warte');
        el.animate([{ clipPath: 'inset(100% 0 0 0)', opacity: 1 }, { clipPath: 'inset(0 0 0 0)', opacity: 1 }],
          { duration: 700, delay: warten, easing: 'ease-in-out', fill: 'backwards' });
      }
      if (!bild || (bild.complete && bild.naturalWidth)) { start(); return; }
      bild.addEventListener('load', start, { once: true });
      bild.addEventListener('error', start, { once: true });
      setTimeout(start, 3000);                    // nie länger verstecken als nötig
    }
    function einblenden() {
      if (ruhig || !('IntersectionObserver' in window) || !document.body.animate) return;
      var warten = Array.prototype.filter.call(document.querySelectorAll(ZIELE), function (el) {
        return !el.closest('#menuGrid, #menuFilters') && !el.parentElement.closest(ZIELE) && el.getBoundingClientRect().top > window.innerHeight;
      });
      var waechter = new IntersectionObserver(function (eintraege) {
        staffeln(eintraege.filter(function (e) { return e.isIntersecting; })).forEach(function (s) {
          var el = s.e.target;
          waechter.unobserve(el);
          if (el.classList.contains('aufdecken')) { aufdecken(el, s.warten); return; }
          el.classList.remove('rv-warte');
          el.animate([{ opacity: 0, translate: '0px 16px' }, { opacity: 1, translate: '0px 0px' }],
            { duration: 600, delay: s.warten, easing: RUHIG, fill: 'backwards' });
          // Das eine Detail der Karte (Plakette) kommt einen Wimpernschlag später
          var detail = el.querySelector(DETAIL);
          if (detail) detail.animate([{ opacity: 0, scale: '0.95' }, { opacity: 1, scale: '1' }],
            { duration: 350, delay: s.warten + 150, easing: RUHIG, fill: 'backwards' });
        });
      }, { rootMargin: '0px 0px -8% 0px' });
      warten.forEach(function (el) { el.classList.add('rv-warte'); waechter.observe(el); });
    }

    /* Akkordeons der Unterseiten (<details>): Höhe gleitet auf und zu, ein
       zweiter Tipp kehrt die laufende Bewegung um. */
    function akkordeon() {
      if (ruhig || !document.body.animate) return;
      alle('main details', function (d) {
        var zeile = d.querySelector('summary'), lauf = null, zu = false;
        if (!zeile) return;
        zeile.addEventListener('click', function (e) {
          if (e.target.closest('a, button')) return;
          e.preventDefault();
          var von = d.getBoundingClientRect().height;
          var auf = lauf ? zu : !d.open;
          if (lauf) lauf.cancel();
          zu = !auf;
          if (auf) d.open = true;
          d.classList.toggle('klappt-zu', zu);
          var nach = auf ? d.getBoundingClientRect().height : zeile.offsetHeight + d.offsetHeight - d.clientHeight;
          lauf = d.animate([{ height: von + 'px' }, { height: nach + 'px' }], { duration: 320, easing: KURVE });
          lauf.onfinish = function () {
            lauf = null;
            if (zu) d.open = false;
            d.classList.remove('klappt-zu');
          };
        });
      });
    }

    /* Kopfleiste prüft selbst, ob alles in die Breite passt. Gemessen statt nach
       Bildschirmbreite, denn „Commander“ oder „Öffnet Mo 16:00“ brauchen je
       Sprache und Uhrzeit anders viel Platz. stufen: Klassen für die Leiste,
       von „fast alles da“ bis „nur das Nötigste“; es gilt die erste, die passt.
       text: Beschriftung, die sich sonst mit „…“ kürzen würde (Handy). */
    function leisteMessen(innen, aktionen, stufen, text) {
      var klassen = stufen.join(' ').split(' ').filter(function (k, i, a) { return a.indexOf(k) === i; });
      function setzen(stufe) {
        klassen.forEach(function (k) { innen.classList.toggle(k, stufe.split(' ').indexOf(k) >= 0); });
      }
      function zuViel() {
        var rand = innen.getBoundingClientRect().right - parseFloat(getComputedStyle(innen).paddingRight);
        return Math.max(aktionen.getBoundingClientRect().right - rand - 0.5, text ? text.scrollWidth - text.clientWidth - 1 : 0);
      }
      function passen() {
        var beste = '', wenigste = Infinity;
        for (var i = -1; i < stufen.length; i++) {
          var stufe = i < 0 ? '' : stufen[i];
          setzen(stufe);
          var z = zuViel();
          if (z <= 0) return;
          if (z < wenigste) { wenigste = z; beste = stufe; }
        }
        setzen(beste);
      }
      // Text, Sprache, Schrift, Zurück-Knopf der App: Jede Änderung ändert eine Breite.
      // Erst im nächsten Bild: passen() ändert selbst die beobachteten Breiten
      if (window.ResizeObserver) {
        var bild = 0;
        var breiten = new ResizeObserver(function () {
          if (!bild) bild = requestAnimationFrame(function () { bild = 0; passen(); });
        });
        breiten.observe(innen);
        Array.prototype.forEach.call(innen.children, function (el) { breiten.observe(el); });
      } else window.addEventListener('resize', passen);
      return passen;
    }

    function start() { kopf(); linie(); licht(); einblenden(); akkordeon(); }
    return { ruhig: ruhig, start: start, leisteMessen: leisteMessen, kopfKlein: kopfKlein, linienWeg: linienWeg, staffeln: staffeln };
  })();
/* GEMEINSAM:ENDE */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', gemeinsam.start); else gemeinsam.start();

  // Leiste der Startseite: erst enger gesetzt, dann ohne Schriftzug neben dem Logo,
  // dann kurzer Status, zuletzt ohne Status
  var navInnen = document.querySelector('.nav-inner');
  if (navInnen) {
    window.navPassen = gemeinsam.leisteMessen(navInnen, navInnen.querySelector('.nav-actions'),
      ['nav-dicht', 'nav-dicht nav-ohne-name', 'nav-dicht nav-ohne-name nav-eng', 'nav-dicht nav-ohne-name nav-enger'], document.getElementById('navStatusText'));
    window.navPassen();
  }

  // Rechenteile für werkzeug/bewegung-test.js
  window.gncBewegung = { kartenPlan: kartenPlan, codeZellen: codeZellen, kopfKlein: gemeinsam.kopfKlein, linienWeg: gemeinsam.linienWeg, staffeln: gemeinsam.staffeln };
})();
