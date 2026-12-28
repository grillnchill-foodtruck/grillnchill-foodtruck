/**
 * seitenkopf.js
 * ----------------------------------------------------------------------------
 * ERZEUGT von werkzeug/seiten-bauen.js aus werkzeug/seitenkopf-vorlage.js.
 * Nicht von Hand ändern: Die Öffnungszeiten (HOURS, DAY_OVERRIDES, Feiertage)
 * kopiert der Build bei jedem Deploy aus index.html. So zeigt die Pille auf
 * den Unterseiten nie andere Zeiten als die Startseite.
 *
 * Kopf der Unterseiten (Halal, Liefergebiet, Catering, Firmen, Gutscheine):
 *  - Status-Pille wie auf der Startseite: „Offen bis 20:30“, „Öffnet Mo 12:00“
 *  - Menü (<details>): schließt bei Escape, bei Tipp daneben und nach Linkwahl
 *  - Bewegung wie auf der Startseite: flacherer Kopf beim Scrollen,
 *    Navigationslinie, Einblenden, Akkordeons (kopiert aus feinschliff.js)
 *  - weicher Schatten unter der Leiste, sobald Inhalt darunter liegt
 *  - in der App (?app=1, iOS-Brücke, Vollbild) führen Links zur Startseite
 *    nach /?app=1…, damit man nicht in der Website-Ansicht landet
 * ----------------------------------------------------------------------------
 */
(function () {
  'use strict';

  /* ---- Öffnungszeiten, kopiert aus index.html ---- */
  const HOURS = {
    0: null, // Sonntag
    1: { open: '12:00', close: '20:30' },
    2: { open: '12:00', close: '20:30' },
    3: { open: '12:00', close: '20:30' },
    4: { open: '12:00', close: '20:30' },
    5: { open: '12:00', close: '20:30', deliveryFrom: '14:30' }, // Freitag: Lieferung erst ab 14:30, Abholung ab Öffnung
    6: { open: '12:00', close: '20:30' },
  };

  // Einmalige Tages-Ausnahmen (lokales Datum YYYY-MM-TT). Überschreibt die regulären
  // Öffnungszeiten NUR für den genannten Tag und läuft danach automatisch ab.
  // pickupOnly:true → an diesem Tag ist ausschließlich Abholung möglich (Lieferung aus).
  // closed:true → ganzer Tag zu. Kommende Ausnahmen stehen im Standort-Abschnitt als
  // „Feiertagszeiten“ (sonderzeitenZeigen). Dieselben Tage gehören nach AUSNAHMEN in
  // netlify/functions/lib/standing.js und ins JSON-LD oben (specialOpeningHoursSpecification);
  // werkzeug/feiertage-test.js vergleicht alle drei.
  const DAY_OVERRIDES = {
    '2026-12-24': { closed: true },
    '2026-12-25': { closed: true },
    '2026-12-26': { closed: true },
    '2026-12-27': { closed: true },
    '2026-12-28': { open: '16:00', close: '20:30' },
    '2026-12-29': { open: '16:00', close: '20:30' },
    '2026-12-30': { open: '16:00', close: '20:30' },
    '2026-12-31': { closed: true },
    '2027-01-01': { closed: true },
    '2027-01-02': { open: '16:00', close: '20:30' },
  };
  function dateKey(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  // Öffnungszeiten für ein Datum unter Berücksichtigung der Ausnahmen
  function hoursFor(d) {
    const ov = DAY_OVERRIDES[dateKey(d)];
    if (ov) return ov.closed ? null : { open: ov.open, close: ov.close };
    return HOURS[d.getDay()];
  }
  // Ist an diesem Datum nur Abholung erlaubt?
  function pickupOnlyFor(d) {
    const ov = DAY_OVERRIDES[dateKey(d)];
    return !!(ov && ov.pickupOnly);
  }
  // Frühester Lieferzeitpunkt ("HH:MM") an einem Datum – Tages-Ausnahmen ersetzen die Regel
  function deliveryFromFor(d) {
    const ov = DAY_OVERRIDES[dateKey(d)];
    if (ov) return ov.closed ? null : ov.open;
    const h = HOURS[d.getDay()];
    return h ? (h.deliveryFrom || h.open) : null;
  }

  // Berechnet Ostersonntag (Gauß'sche Osterformel) für ein Jahr → {month, day}
  function getEasterSunday(year) {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=März, 4=April
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return { month: month - 1, day }; // month 0-indexiert für JS Date
  }

  // Prüft, ob ein Date ein gesetzlicher Feiertag in NRW ist. Rückgabe: Feiertagsname oder null
  function getNRWHoliday(date) {
    const y = date.getFullYear();
    const mo = date.getMonth(); // 0-indexiert
    const d = date.getDate();
    const key = `${mo}-${d}`;

    // Feste Feiertage in NRW (gesetzlich)
    const fixed = {
      '0-1':   'Neujahr',
      '4-1':   'Tag der Arbeit',
      '9-3':   'Tag der Deutschen Einheit',
      '10-1':  'Allerheiligen',
      '11-25': '1. Weihnachtstag',
      '11-26': '2. Weihnachtstag',
    };
    if (fixed[key]) return fixed[key];

    // Bewegliche Feiertage (abhängig von Ostern)
    const easter = getEasterSunday(y);
    const easterDate = new Date(y, easter.month, easter.day);
    const offsets = {
      '-2': 'Karfreitag',
      '1':  'Ostermontag',
      '39': 'Christi Himmelfahrt',
      '50': 'Pfingstmontag',
      '60': 'Fronleichnam',
    };
    for (const [off, name] of Object.entries(offsets)) {
      const fd = new Date(easterDate);
      fd.setDate(fd.getDate() + parseInt(off));
      if (fd.getMonth() === mo && fd.getDate() === d) return name;
    }
    return null;
  }

  function parseTime(str) {
    const [h, m] = str.split(':').map(Number);
    return h * 60 + m;
  }

  function findNextOpening(now) {
    const day = now.getDay();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const todayH = hoursFor(now);
    if (todayH && !getNRWHoliday(now) && nowMin < parseTime(todayH.open)) {
      return { offset: 0, dayIdx: day, open: todayH.open };
    }
    for (let i = 1; i <= 9; i++) {
      const d = new Date(now); d.setDate(now.getDate() + i);
      const di = d.getDay();
      const dh = hoursFor(d);
      if (dh && !getNRWHoliday(d)) return { offset: i, dayIdx: di, open: dh.open };
    }
    return null;
  }

  /* ---- Bewegung, kopiert aus feinschliff.js ---- */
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
  gemeinsam.start();

  var kopf = document.getElementById('seitenkopf');
  if (!kopf) return;

  // Übersetzung nur, wo i18n.js geladen ist (/firmen); sonst Deutsch
  function tx(k, de) {
    if (typeof window.t === 'function') {
      try { var v = window.t(k); if (v && v !== k) return v; } catch (e) {}
    }
    return de;
  }
  function tag(dayIdx) {
    try {
      var loc = document.documentElement.lang || 'de';
      var s = new Intl.DateTimeFormat(loc, { weekday: 'short' }).format(new Date(2024, 0, 7 + dayIdx)).replace(/\.$/, '');
      return s.length > 4 ? s.slice(0, 3) : s;
    } catch (e) { return ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][dayIdx]; }
  }

  /* ---- Status-Pille ------------------------------------------------------ */
  function status() {
    var el = document.getElementById('skStatus');
    if (!el) return;
    try {
      var now = new Date();
      var mins = now.getHours() * 60 + now.getMinutes();
      var offen = false, h = null;
      if (!getNRWHoliday(now)) {
        h = hoursFor(now);
        if (h && mins >= parseTime(h.open) && mins < parseTime(h.close)) offen = true;
      }
      var lang, kurz;
      if (offen) {
        lang = tx('nav.open_until', 'Offen bis {time}').replace('{time}', h.close);
        kurz = tx('nav.open_short', 'Offen');
      } else {
        var nx = findNextOpening(now);
        if (nx && nx.offset === 0) lang = tx('nav.opens', 'Öffnet {time}').replace('{time}', nx.open);
        else if (nx) lang = tx('nav.opens_day', 'Öffnet {day} {time}').replace('{day}', tag(nx.dayIdx)).replace('{time}', nx.open);
        else lang = tx('nav.closed', 'Geschlossen');
        kurz = tx('nav.closed_short', 'Zu');
      }
      el.classList.toggle('offen', offen);
      el.querySelector('.sk-status-lang').textContent = lang;
      el.querySelector('.sk-status-kurz').textContent = kurz;
      el.setAttribute('aria-label', lang + ', ' + tx('nav.hours_all', 'Alle Zeiten'));
      el.hidden = false;
    } catch (e) { el.hidden = true; }
    passen();
  }
  /* Passt die Leiste nicht in die Breite, rücken am Rechner erst die Links
     zusammen, dann wird der Status kurz („Zu“), dann weicht er ganz. Reicht auch das am Rechner nicht, klappen die Links ins Menü,
     damit ist wieder Platz für den Status. Bestellen, Sprache, Menü und Zurück
     bleiben immer sichtbar. */
  var passen = gemeinsam.leisteMessen(kopf.querySelector('.sk-innen'), kopf.querySelector('.sk-aktionen'),
    ['sk-dicht', 'sk-dicht sk-eng', 'sk-dicht sk-eng sk-enger', 'sk-klapp']);
  // Titel mit Umlaut brauchen mehr Zeilenabstand (seitenkopf.css, .sk-luft).
  // Für Deutsch steht die Klasse schon im HTML, nach einem Sprachwechsel
  // (/firmen) kann sich das ändern.
  var AKZENT = /[\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u017F]/;
  function luft() {
    Array.prototype.forEach.call(document.querySelectorAll('main h1, main h2'), function (h) {
      h.classList.toggle('sk-luft', AKZENT.test(h.textContent));
    });
  }
  status();
  setInterval(status, 60000);
  // Nach jedem Sprachwechsel (i18n.js meldet „gnc-sprache“) Pille und Titel neu
  // Store-Badges in der Fußzeile gibt es je Sprache (/badges/app-store-en.svg …)
  function badges() {
    var l = document.documentElement.lang || 'de';
    if (!/^(de|en|tr|it|es|pt|fr|nl)$/.test(l)) l = 'de';
    Array.prototype.forEach.call(document.querySelectorAll('img[data-badge]'), function (i) {
      var art = i.getAttribute('data-badge');
      var ziel = '/badges/' + art + '-' + l + (art === 'app-store' ? '.svg' : '.png');
      if (i.getAttribute('src') !== ziel) i.setAttribute('src', ziel);
    });
  }
  document.addEventListener('gnc-sprache', function () { status(); luft(); badges(); });
  // /firmen übersetzt schon vor diesem Skript (defer); kam „gnc-sprache“ vorher,
  // stünden Badges und Titel sonst in der falschen Sprache (Jury R4, firmen d-07).
  luft(); badges();
  // Übersetzung starten (i18n.js lädt das Sprachpaket bei Bedarf nach).
  // /firmen ruft initI18n selbst auf, der zweite Aufruf ist dann wirkungslos.
  if (typeof window.initI18n === 'function') window.initI18n();

  /* ---- Schatten beim Scrollen -------------------------------------------- */
  var zuletzt = null;
  function scroll() {
    var s = (window.scrollY || 0) > 4;
    if (s !== zuletzt) { zuletzt = s; kopf.classList.toggle('sk-gescrollt', s); }
  }
  window.addEventListener('scroll', scroll, { passive: true });
  scroll();

  /* ---- Menü -------------------------------------------------------------- */
  var menu = kopf.querySelector('.sk-menu');
  if (menu) {
    var knopf = menu.querySelector('summary');
    var beschriften = function () {
      knopf.setAttribute('aria-label', menu.open ? tx('a11y.menu_close', 'Menü schließen') : tx('a11y.menu_open', 'Menü öffnen'));
    };
    menu.addEventListener('toggle', beschriften);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && menu.open) { menu.open = false; knopf.focus(); }
    });
    document.addEventListener('click', function (e) {
      if (menu.open && !menu.contains(e.target)) menu.open = false;
    });
    menu.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('a')) menu.open = false;
    });
    beschriften();
  }

  /* ---- App-Ansicht ------------------------------------------------------- */
  var mh = window.webkit && window.webkit.messageHandlers;
  var inApp = /[?&]app=1/.test(location.search) || !!(mh && (mh.gncTabs || mh['apple-login']))
    || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches);
  if (inApp) {
    document.documentElement.classList.add('sk-app');
    var mitApp = function (h) {
      if (!h || h.charAt(0) !== '/' || /[?&]app=1/.test(h)) return h;
      var i = h.indexOf('#');
      var pfad = i < 0 ? h : h.slice(0, i), anker = i < 0 ? '' : h.slice(i);
      return pfad + (pfad.indexOf('?') < 0 ? '?' : '&') + 'app=1' + anker;
    };
    // Startseite überall, Unterseiten nur im Kopf
    Array.prototype.forEach.call(document.querySelectorAll('a[href="/"], a[href^="/#"]'), function (a) {
      a.setAttribute('href', mitApp(a.getAttribute('href')));
    });
    Array.prototype.forEach.call(kopf.querySelectorAll('a[href^="/"]'), function (a) {
      a.setAttribute('href', mitApp(a.getAttribute('href')));
    });
  }
})();
