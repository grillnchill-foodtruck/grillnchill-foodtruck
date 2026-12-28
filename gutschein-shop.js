/**
 * gutschein-shop.js
 * ----------------------------------------------------------------------------
 * Gutscheinseite /gutscheine: gestalten, bezahlen (SumUp), Danke-Ansicht mit
 * Code und PDF, „Gutschein prüfen“. Server: netlify/functions/giftcard-*.js
 * und lib/geschenk.js. Betragsgrenzen und Vorschläge müssen zu
 * lib/geschenk.js (MIN_BETRAG, MAX_BETRAG, VORSCHLAEGE) passen.
 *
 * Die Karte rechts folgt Maus oder Finger über Federn (kritisch gedämpft,
 * unterbrechbar, Geschwindigkeit wird beim Loslassen übernommen). Bei
 * „Bewegung reduzieren“ steht sie still und der Betrag springt ohne Zählen.
 * Am Handy läuft beim Ausfüllen eine flache Fassung der Karte mit
 * (miniVorschau, Prüfung: werkzeug/gutschein-vorschau-test.js).
 * ----------------------------------------------------------------------------
 */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var MIN = 10, MAX = 200;
  var FORM_KEY = 'gnc_gs_form_v2';
  var PENDING_KEY = 'gnc_gift_pending_v1';
  var API = '/.netlify/functions/';
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var feinZeiger = window.matchMedia && matchMedia('(pointer: fine)').matches;
  var VORSCHLAG = { menue: 'Ein Burger-Menü', zwei: 'Menü für zwei', abend: 'Ein Abend mit Freunden', crew: 'Mittag für die Crew' };
  var EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

  /* ---- Sprache: Texte aus i18n.js (Schlüssel gs.js_*), Deutsch als Rückfall.
     Die Kartenvorschau bleibt Deutsch, weil das Gutschein-PDF deutsch ist. */
  function T(k, de, v) {
    var s = (typeof window.t === 'function' && window.t(k) !== k) ? window.t(k) : de;
    return v ? s.replace(/\{(\w+)\}/g, function (m, n) { return n in v ? v[n] : m; }) : s;
  }
  function ort() {
    try { return (typeof LANG_LOCALES !== 'undefined' && typeof currentLang !== 'undefined' && LANG_LOCALES[currentLang]) || 'de-DE'; }
    catch (e) { return 'de-DE'; }
  }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function sprachwechsel(fn) { document.addEventListener('gnc-sprache', fn); }

  /* ---- App: Rückweg und Glas-Leiste (app-leiste.js) ---------------------- */
  var leiste = window.GNCAppLeiste;
  var inApp = !!(leiste && leiste.inApp);
  if (leiste) leiste.start({ zurueck: 'appZurueck', marke: 'marke', text: T('gs.js_zurueck', 'Zurück') });
  var START = inApp ? '/?app=1' : '/';
  Array.prototype.forEach.call(document.querySelectorAll('.app-start'), function (a) { a.href = START; });

  /* ---- Hilfen ----------------------------------------------------------- */
  function euro(n) {
    var v = Number(n) || 0;
    return (v % 1 ? v.toFixed(2).replace('.', ',') : String(v)) + ' €';
  }
  function euroHtml(n) { return euro(n).replace(' €', '<span class="eur">€</span>'); }

  /* ---- Black Week (23.–30.11.2026): Zeitraum und Staffel wie BONUS_* in
     speisekarte.js. Hier nur die Anzeige; den Bonus-Code stellt der Server
     aus (lib/geschenk.js), maßgeblich ist der Zeitpunkt der Bestellung. */
  var BONUS_START = Date.UTC(2026, 10, 22, 23, 0, 0), BONUS_ENDE = Date.UTC(2026, 10, 30, 23, 0, 0);
  var BONUS_STAFFEL = [[50, 10], [25, 5]];
  function bonusAktiv() { var j = Date.now(); return j >= BONUS_START && j < BONUS_ENDE; }
  function bonusFuer(betrag) {
    if (!bonusAktiv()) return 0;
    for (var i = 0; i < BONUS_STAFFEL.length; i++) if (betrag >= BONUS_STAFFEL[i][0]) return BONUS_STAFFEL[i][1];
    return 0;
  }
  if ($('gs-bw')) $('gs-bw').hidden = !bonusAktiv();
  function iso(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  // lang: mit Wochentag; deutsch: immer de-DE (Kartenvorschau wie das PDF)
  function datum(isoTag, lang, deutsch) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(isoTag || '')) return '';
    var p = isoTag.split('-');
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12));
    try {
      return new Intl.DateTimeFormat(deutsch ? 'de-DE' : ort(), lang ? { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' } : { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(d);
    } catch (e) { return p.reverse().join('.'); }
  }
  function lade(k, s) { try { return JSON.parse((s || sessionStorage).getItem(k) || 'null'); } catch (e) { return null; } }
  function sichere(k, v, s) { try { (s || sessionStorage).setItem(k, JSON.stringify(v)); } catch (e) {} }
  function weg(k, s) { try { (s || sessionStorage).removeItem(k); } catch (e) {} }
  /* fetch mit Frist (Befund N3): bricht nach ms ab und wirft dann einen Fehler
     mit name 'Zeitlimit'. Die Frist gilt, bis die Antwort ganz gelesen ist. */
  function holeMitFrist(url, optionen, ms) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var o = Object.assign({}, optionen || {});
    if (ctrl) o.signal = ctrl.signal;
    return new Promise(function (fertig, fehler) {
      var vorbei = false;
      var uhr = setTimeout(function () {
        vorbei = true;
        try { if (ctrl) ctrl.abort(); } catch (e) {}
        var err = new Error('Zeitlimit: keine Antwort nach ' + ms + ' ms');
        err.name = 'Zeitlimit';
        fehler(err);
      }, ms);
      fetch(url, o).then(function (r) {
        return r.text().then(function (text) {
          var ohneInhalt = r.status === 204 || r.status === 205 || r.status === 304;
          return new Response(ohneInhalt ? null : text, { status: r.status, statusText: r.statusText, headers: r.headers });
        });
      }).then(function (r) {
        if (vorbei) return;
        clearTimeout(uhr); fertig(r);
      }, function (e) {
        if (vorbei) return;
        clearTimeout(uhr); fehler(e);
      });
    });
  }
  function urlOhneParameter() {
    try { history.replaceState(null, '', '/gutscheine' + (inApp ? '?app=1' : '') + location.hash); } catch (e) {}
  }

  /* ---- QR-Code des Gutscheins (vendor/qrcode.js): …/g/<CODE> --------------
     Die Handykamera öffnet damit „Gutschein prüfen“, der Scanner im
     Admin-Tool löst den Gutschein am Truck ein. */
  function qrSvg(code) {
    if (!window.qrcode) return null;
    try {
      var qr = window.qrcode(0, 'M');
      qr.addData(location.origin + '/g/' + code);
      qr.make();
      var n = qr.getModuleCount(), pfad = '';
      for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (qr.isDark(y, x)) pfad += 'M' + x + ' ' + y + 'h1v1h-1z';
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + n + ' ' + n);
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', T('gs.js_qr_aria', 'QR-Code des Gutscheins {code}', { code: code }));
      svg.setAttribute('shape-rendering', 'crispEdges');
      var p = document.createElementNS(ns, 'path');
      p.setAttribute('d', pfad); p.setAttribute('fill', '#0C0B09');
      svg.appendChild(p);
      return svg;
    } catch (e) { return null; }
  }
  function qrBox(code) {
    var svg = qrSvg(code);
    if (!svg) return null;
    var box = document.createElement('div'); box.className = 'qr-box';
    var bild = document.createElement('div'); bild.className = 'qr'; bild.appendChild(svg);
    var p = document.createElement('p');
    var st = document.createElement('strong'); st.textContent = T('gs.js_qr_t', 'Am Truck einlösen');
    p.appendChild(st); p.appendChild(document.createTextNode(T('gs.js_qr', 'QR-Code oder Code an der Kasse zeigen.')));
    box.appendChild(bild); box.appendChild(p);
    return box;
  }

  /* ---- Feder: Dämpfung und Antwortzeit wie bei Apple -------------------- */
  function Feder(wert, antwort, daempfung) {
    var k = Math.pow(2 * Math.PI / (antwort || 0.4), 2);
    return { x: wert, v: 0, ziel: wert, k: k, c: 2 * (daempfung == null ? 1 : daempfung) * Math.sqrt(k) };
  }
  function schritt(f, dt) {
    var a = f.k * (f.ziel - f.x) - f.c * f.v;
    f.v += a * dt;
    f.x += f.v * dt;
    return Math.abs(f.ziel - f.x) > 0.0005 || Math.abs(f.v) > 0.0005;
  }
  // Weicher Rand: je weiter über die Grenze, desto weniger folgt die Karte
  function gummi(x, grenze) {
    var c = 0.55, a = Math.abs(x);
    if (a <= grenze) return x;
    var ueber = a - grenze;
    return Math.sign(x) * (grenze + (ueber * grenze * c) / (grenze + c * ueber));
  }

  function kartenNeigung(buehne, karte) {
    var leer = { pop: function () {} };
    if (!buehne || !karte || reduce) return leer;
    var rx = Feder(0, 0.4), ry = Feder(0, 0.4), sc = Feder(1, 0.3), gl = Feder(0, 0.4);
    var raf = 0, zuletzt = 0, zieht = null;
    function bild(jetzt) {
      var dt = Math.min(0.032, (jetzt - (zuletzt || jetzt)) / 1000) || 0.016;
      zuletzt = jetzt;
      var laeuft = false;
      if (!zieht) { laeuft = schritt(rx, dt) | laeuft; laeuft = schritt(ry, dt) | laeuft; }
      laeuft = schritt(sc, dt) | laeuft;
      laeuft = schritt(gl, dt) | laeuft;
      karte.style.setProperty('--rx', rx.x.toFixed(3) + 'deg');
      karte.style.setProperty('--ry', ry.x.toFixed(3) + 'deg');
      karte.style.setProperty('--sc', sc.x.toFixed(4));
      karte.style.setProperty('--glanz', Math.max(0, gl.x).toFixed(3));
      raf = (laeuft || zieht) ? requestAnimationFrame(bild) : 0;
      if (!raf) zuletzt = 0;
    }
    function an() { if (!raf) raf = requestAnimationFrame(bild); }
    function glanzBei(x, y) {
      karte.style.setProperty('--px', (x * 100).toFixed(1) + '%');
      karte.style.setProperty('--py', (y * 100).toFixed(1) + '%');
    }

    // Maus: die Karte neigt sich sanft zum Zeiger
    buehne.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse' || zieht) return;
      var r = karte.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      ry.ziel = (x - 0.5) * 14;
      rx.ziel = (0.5 - y) * 11;
      gl.ziel = 1;
      glanzBei(x, y);
      an();
    });
    buehne.addEventListener('pointerleave', function (e) {
      if (e.pointerType !== 'mouse') return;
      rx.ziel = 0; ry.ziel = 0; gl.ziel = 0; an();
    });

    // Finger: Karte klebt am Finger (1:1), beim Loslassen federt sie mit
    // dem Schwung des Fingers zurück. Senkrecht bleibt Scrollen (pan-y).
    buehne.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      var r = karte.getBoundingClientRect();
      zieht = { id: e.pointerId, x0: e.clientX, y0: e.clientY, gy: (e.clientY - r.top) / r.height, w: r.width,
        verlauf: [{ t: performance.now(), ry: ry.x }] };
      try { buehne.setPointerCapture(e.pointerId); } catch (err) {}
      gl.ziel = 1;
      glanzBei((e.clientX - r.left) / r.width, zieht.gy);
      an();
    });
    buehne.addEventListener('pointermove', function (e) {
      if (!zieht || e.pointerId !== zieht.id) return;
      var dx = e.clientX - zieht.x0;
      var winkel = gummi((dx / zieht.w) * 34, 16);
      ry.x = winkel;
      rx.x = (0.5 - zieht.gy) * 8 * Math.min(1, Math.abs(dx) / 40);
      var t = performance.now();
      zieht.verlauf.push({ t: t, ry: ry.x });
      if (zieht.verlauf.length > 5) zieht.verlauf.shift();
      var r = karte.getBoundingClientRect();
      glanzBei((e.clientX - r.left) / r.width, zieht.gy);
    });
    function los(e) {
      if (!zieht || (e && e.pointerId !== zieht.id)) return;
      var v = zieht.verlauf, a = v[0], b = v[v.length - 1];
      var dt = (b.t - a.t) / 1000;
      // Schwung übernehmen, dazu etwas Nachfedern, weil der Finger Schwung hatte
      ry.v = dt > 0 ? (b.ry - a.ry) / dt : 0;
      rx.v = 0;
      ry.c = 2 * 0.72 * Math.sqrt(ry.k);
      rx.ziel = 0; ry.ziel = 0; gl.ziel = 0;
      zieht = null;
      setTimeout(function () { ry.c = 2 * Math.sqrt(ry.k); }, 900);
      an();
    }
    buehne.addEventListener('pointerup', los);
    buehne.addEventListener('pointercancel', los);

    return { pop: function () { sc.v += 0.6; an(); } };
  }

  /* ---- Mitlaufende Vorschau (bis 980 px, Stile .gs-mini in gutscheine.html)
     Alle Werte in px im Layout-Fenster. kopf: Unterkante der Kopfzeile, sicht: wie
     weit die Tastatur den sichtbaren Ausschnitt nach unten geschoben hat,
     hoehe: Höhe der flachen Karte. an: Der Betrag der großen Karte ist unter
     die Kopfzeile gelaufen und der Zahlen-Knopf bleibt frei. schub: iOS lässt
     die Kopfzeile bei offener Tastatur aus dem Bild rutschen, die flache Karte
     rückt dann an den oberen Rand des sichtbaren Ausschnitts nach. knapp: So
     wenig Höhe (kleines Handy mit Tastatur), dass Logo und Fußzeile weichen. */
  function miniStand(l) {
    var schub = l.zoom > 1.05 ? 0 : Math.max(0, l.sicht - l.kopf);
    var oben = l.kopf + schub;
    return { an: l.betragUnten <= oben && l.knopfOben >= oben + 8 + l.hoehe + 8, schub: schub, knapp: l.sichtHoehe < 340 };
  }
  /* Wie weit die Seite rücken muss, damit ein Feld samt Beschriftung (36 px)
     unter der Karte steht. Unten darf es dabei nicht aus dem Bild laufen. */
  function miniVersatz(l) {
    return Math.floor(Math.max(0, Math.min(l.karteUnten + 36 - l.feldOben, l.sichtUnten - 8 - l.feldUnten)));
  }
  function miniVorschau() {
    var halter = $('gs-mini-halter'), mini = $('gs-mini'), kopf = $('seitenkopf');
    if (!halter || !mini || !kopf) return;
    var wurzel = document.documentElement, vv = window.visualViewport, raf = 0, war = null;
    function setze(name, wert) { if (wurzel.style.getPropertyValue(name) !== wert) wurzel.style.setProperty(name, wert); }
    function bild() {
      raf = 0;
      var an = false;
      if (halter.getClientRects().length) {
        // Unterkante statt Höhe: Die Kopfzeile rückt beim Scrollen 10 px hoch (.kopf-klein)
        var k = Math.round(kopf.getBoundingClientRect().bottom);
        var s = miniStand({ kopf: k, sicht: vv ? vv.offsetTop : 0, zoom: vv ? vv.scale : 1, hoehe: mini.offsetHeight,
          sichtHoehe: vv ? vv.height * vv.scale : window.innerHeight,
          betragUnten: $('gc-betrag').getBoundingClientRect().bottom, knopfOben: $('gs-zahlen').getBoundingClientRect().top });
        an = s.an;
        mini.classList.toggle('knapp', s.knapp);
        setze('--kopf', k + 'px');
        setze('--mini', mini.offsetHeight + 'px');
        setze('--schub', Math.round(s.schub) + 'px');
      }
      if (an !== war) { war = an; wurzel.classList.toggle('gs-mini-an', an); }
    }
    function anstossen() { if (!raf) raf = requestAnimationFrame(bild); }
    window.addEventListener('scroll', anstossen, { passive: true });
    window.addEventListener('resize', anstossen);
    kopf.addEventListener('transitionend', anstossen);
    if (vv) { vv.addEventListener('resize', anstossen); vv.addEventListener('scroll', anstossen); }
    // iOS setzt ein Feld beim Fokus selbst ins Bild und weiß nichts von der Karte.
    // Sobald Tastatur und Seite ruhen, rückt es frei, außer jemand fasst selbst an
    var feld = null, ruhe = 0;
    function freiruecken() {
      var f = feld;
      feld = null;
      if (!f || !war || document.activeElement !== f) return;
      var r = f.getBoundingClientRect();
      var weg = miniVersatz({ karteUnten: halter.getBoundingClientRect().top + mini.offsetHeight, feldOben: r.top, feldUnten: r.bottom,
        sichtUnten: vv ? vv.offsetTop + vv.height : window.innerHeight });
      if (weg) window.scrollBy({ top: -weg, behavior: reduce ? 'auto' : 'smooth' });
    }
    function warten() { if (feld) { clearTimeout(ruhe); ruhe = setTimeout(freiruecken, 180); } }
    $('gs-form').addEventListener('focusin', function (e) {
      feld = e.target.matches('input:not([type=checkbox]),textarea') ? e.target : null;
      warten();
    });
    window.addEventListener('scroll', warten, { passive: true });
    if (vv) { vv.addEventListener('resize', warten); vv.addEventListener('scroll', warten); }
    ['touchstart', 'wheel'].forEach(function (n) { window.addEventListener(n, function () { feld = null; }, { passive: true }); });
    // Antippen führt zur ganzen Karte zurück, eine offene Tastatur geht zu
    mini.addEventListener('click', function () {
      var f = document.activeElement;
      if (f && f !== mini && f.blur) f.blur();
      var ziel = $('gs-buehne').getBoundingClientRect().top + window.pageYOffset - kopf.offsetHeight - 16;
      window.scrollTo({ top: Math.max(0, ziel), behavior: reduce ? 'auto' : 'smooth' });
    });
    bild();
  }

  /* =================== Gestalten =================== */
  function shop() {
    var form = $('gs-form');
    var gespeichert = lade(FORM_KEY) || {};
    var st = {
      preset: gespeichert.preset !== undefined ? gespeichert.preset : 'zwei',
      amount: gespeichert.amount || 30,
      delivery: gespeichert.delivery || 'mail',
      when: gespeichert.when || 'now',
      date: gespeichert.date || '',
    };
    var FELDER = ['rname', 'msg', 'remail', 'bname', 'bemail'];
    FELDER.forEach(function (f) { if (gespeichert[f]) $('gs-' + f).value = gespeichert[f]; });
    if (gespeichert.amount && !gespeichert.preset) $('gs-amount').value = gespeichert.amount;
    var neigung = kartenNeigung($('gs-buehne'), $('gs-karte'));
    var gezeigt = reduce ? st.amount : 0;
    var bereit = true;

    // In anderen Sprachen sagt der Hinweis dazu, dass Karte, PDF und E-Mail
    // deutsch sind. Sonst lesen die deutschen Wörter auf der Karte sich wie ein
    // vergessener Rest (Jury R4, gutscheine d-02).
    function hinweis() {
      var text = reduce ? T('gs.js_hinweis', 'So sieht dein Gutschein aus.')
        : feinZeiger ? T('gs.js_hinweis_maus', 'So sieht dein Gutschein aus. Fahr mit der Maus über die Karte.')
          : T('gs.js_hinweis_finger', 'So sieht dein Gutschein aus. Zieh seitlich an der Karte.');
      var deutsch = typeof currentLang === 'undefined' || currentLang === 'de';
      $('gs-hinweis').textContent = deutsch ? text : text + ' ' + T('gs.js_karte_de', '');
    }
    hinweis();

    function merken() {
      var o = { preset: st.preset, amount: st.amount, delivery: st.delivery, when: st.when, date: st.date };
      FELDER.forEach(function (f) { o[f] = $('gs-' + f).value; });
      sichere(FORM_KEY, o);
    }
    function meldung(text, warn) {
      var a = $('gs-alert');
      a.textContent = text || '';
      a.classList.toggle('on', !!text);
      a.classList.toggle('warn', !!warn);
    }

    // Wunschdatum: ab morgen, höchstens ein Jahr im Voraus
    var heute = new Date();
    $('gs-date').min = iso(new Date(heute.getFullYear(), heute.getMonth(), heute.getDate() + 1));
    $('gs-date').max = iso(new Date(heute.getFullYear() + 1, heute.getMonth(), heute.getDate()));
    if (st.date) $('gs-date').value = st.date;
    var gueltigBis = new Date(heute.getFullYear() + 3, heute.getMonth(), heute.getDate());
    $('gm-bis').textContent = datum(iso(gueltigBis), false, true);
    $('gc-gueltig').textContent = 'gültig bis ' + $('gm-bis').textContent;

    // Betrag zählt vom gezeigten Wert aus hoch oder runter (unterbrechbar)
    var zaehlRaf = 0;
    function betragSchreiben(n) { $('gc-betrag').innerHTML = $('gm-betrag').innerHTML = euroHtml(n); }
    function betragZeigen(ziel) {
      cancelAnimationFrame(zaehlRaf);
      if (reduce) { gezeigt = ziel; betragSchreiben(ziel); return; }
      var von = gezeigt, t0 = performance.now(), dauer = Math.min(640, 260 + Math.abs(ziel - von) * 4);
      function f(jetzt) {
        var p = Math.min(1, (jetzt - t0) / dauer);
        p = 1 - Math.pow(1 - p, 3);
        gezeigt = von + (ziel - von) * p;
        betragSchreiben(Math.round(gezeigt));
        if (p < 1) zaehlRaf = requestAnimationFrame(f); else gezeigt = ziel;
      }
      zaehlRaf = requestAnimationFrame(f);
    }
    function platzhalter(el, wert, ph) {
      el.textContent = wert || ph;
      el.classList.toggle('ph', !wert);
    }
    function gueltigerBetrag() { return st.amount >= MIN && st.amount <= MAX && Math.floor(st.amount) === st.amount; }

    // Black Week: was der gewählte Betrag an Bonus bringt
    function bonusZeile() {
      var z = $('gs-bw-zeile');
      if (!z) return;
      if (!bonusAktiv() || !gueltigerBetrag()) { z.hidden = true; return; }
      var b = bonusFuer(st.amount), html;
      if (b >= 10) html = T('gs.bw_z10', '<b>+ 10 € Bonus-Code</b> für dich dazu.');
      else if (b > 0) html = T('gs.bw_z5', '<b>+ 5 € Bonus-Code</b> für dich dazu. Ab 50 € sind es 10 €.');
      else html = T('gs.bw_z0', 'Ab 25 € gibt es einen <b>Bonus-Code über 5 €</b> für dich dazu.');
      z.innerHTML = html;
      z.hidden = false;
    }
    // Nachricht ganz auf die Karte (bis 300 Zeichen): Schrift stufenweise kleiner,
    // zuletzt ohne Zeilenumbrüche, wie lib/geschenk-pdf.js. Passt sie auch dann
    // nicht, steht sie gekürzt auf der Karte und vollständig darunter.
    var N_STUFEN = ['', 'n-2', 'n-3', 'n-4'];
    function nachrichtEinpassen() {
      var el = $('gc-nachricht'), innen = el.closest('.gs-in'), voll = $('gs-voll');
      var text = el.textContent;
      el.classList.remove('n-2', 'n-3', 'n-4', 'n-kurz');
      var passt = !text || !innen || !innen.clientHeight;
      for (var i = 0; !passt && i < N_STUFEN.length; i++) {
        if (i > 0) { if (N_STUFEN[i - 1]) el.classList.remove(N_STUFEN[i - 1]); el.classList.add(N_STUFEN[i]); }
        passt = innen.scrollHeight <= innen.clientHeight + 1;
      }
      if (!passt) el.classList.add('n-kurz');
      voll.hidden = passt;
      $('gs-voll-text').textContent = passt ? '' : text;
    }
    // Das PDF druckt mit Inter (lib/pdf-schrift.js): Lateinisch, Griechisch und
    // Kyrillisch erscheinen, Emojis und andere Schriften (etwa Arabisch) fehlen dort
    var PDF_FREMD = (function () {
      try { return new RegExp('(?![\\u00A9\\u00AE\\u2122])\\p{Extended_Pictographic}|[^\\p{Script=Latin}\\p{Script=Greek}\\p{Script=Cyrillic}\\p{Script=Common}\\p{Script=Inherited}]', 'u'); }
      catch (e) { return /[\uD800-\uDFFF]/; }
    })();
    function zeichenHinweis() {
      var h = $('gs-pdf-hinweis');
      if (!h) return;
      var alles = $('gs-msg').value + ' ' + $('gs-rname').value + ' ' + $('gs-bname').value;
      var fremd = PDF_FREMD.test(alles);
      h.hidden = !fremd;
      if (fremd) h.textContent = T('gs.js_pdf_fremd', 'Emojis und manche Schriften, etwa Arabisch, kann das PDF nicht drucken. In der Mail steht deine Nachricht genau so, wie du sie schreibst.');
    }
    var einpassenRaf = 0;
    window.addEventListener('resize', function () { cancelAnimationFrame(einpassenRaf); einpassenRaf = requestAnimationFrame(nachrichtEinpassen); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(nachrichtEinpassen);
    function karteAktualisieren(pop) {
      betragZeigen(st.amount || 0);
      if (pop) neigung.pop();
      $('gc-gedacht').textContent = st.preset && VORSCHLAG[st.preset] ? 'Gedacht für: ' + VORSCHLAG[st.preset] : '';
      $('gc-nachricht').textContent = $('gs-msg').value.trim();
      nachrichtEinpassen();
      zeichenHinweis();
      platzhalter($('gc-fuer'), $('gs-rname').value.trim(), 'Name');
      platzhalter($('gc-von'), $('gs-bname').value.trim(), 'Dein Name');
      platzhalter($('gm-fuer'), $('gs-rname').value.trim(), 'Name');
      platzhalter($('gm-von'), $('gs-bname').value.trim(), 'Dein Name');
      // Ein Platz für beides: die Nachricht, sonst der Anlass
      var nachricht = $('gs-msg').value.trim();
      $('gm-text').firstElementChild.textContent = nachricht || $('gc-gedacht').textContent;
      $('gm-text').classList.toggle('leer', !nachricht);
      $('gs-zahlen-text').textContent = T('gs.js_zahlen', 'Weiter zur Zahlung') + (gueltigerBetrag() ? ' · ' + euro(st.amount) : '');
      bonusZeile();
      $('gs-zaehler').textContent = $('gs-msg').value.length + ' / 300';
      $('rname-opt').hidden = st.delivery === 'mail';
      var name = $('gs-rname').value.trim();
      var adresse = $('gs-remail').value.trim();
      var v = { wer: name || T('gs.js_wer', 'Die beschenkte Person'), datum: datum(st.date, true), mail: adresse };
      var text;
      if (st.delivery === 'print') text = T('gs.js_z_druck', 'Nach der Zahlung lädst du das PDF zum Ausdrucken herunter. Es kommt auch per Mail an dich.');
      else if (st.when === 'date' && st.date) text = adresse
        ? T('gs.js_z_datum_an', '{wer} bekommt den Gutschein am {datum} um 8 Uhr per Mail an {mail}.', v)
        : T('gs.js_z_datum', '{wer} bekommt den Gutschein am {datum} um 8 Uhr per Mail.', v);
      else text = adresse
        ? T('gs.js_z_sofort_an', '{wer} bekommt den Gutschein direkt nach der Zahlung per Mail an {mail}.', v)
        : T('gs.js_z_sofort', '{wer} bekommt den Gutschein direkt nach der Zahlung per Mail.', v);
      $('gs-zusammen').textContent = text;
    }

    /* Betrag */
    var kacheln = Array.prototype.slice.call(document.querySelectorAll('.gs-tile'));
    function kachelWaehlen(k, fokus) {
      kacheln.forEach(function (b) { b.setAttribute('aria-checked', b === k ? 'true' : 'false'); });
      var frei = k.classList.contains('frei');
      $('gs-frei').classList.toggle('on', frei);
      if (frei) {
        st.preset = '';
        var v = parseInt($('gs-amount').value, 10);
        st.amount = isNaN(v) ? 0 : v;
        if (fokus) $('gs-amount').focus();
      } else {
        st.preset = k.getAttribute('data-preset');
        st.amount = parseInt(k.getAttribute('data-amount'), 10);
        $('gs-frei').classList.remove('bad');
      }
      karteAktualisieren(true);
      merken();
    }
    kacheln.forEach(function (b) { b.addEventListener('click', function () { kachelWaehlen(b, true); }); });
    // Pfeiltasten in der Kachelgruppe wie bei Radio-Knöpfen
    $('gs-tiles').addEventListener('keydown', function (e) {
      var i = kacheln.indexOf(document.activeElement);
      if (i < 0) return;
      var n = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!n) return;
      e.preventDefault();
      var z = kacheln[(i + n + kacheln.length) % kacheln.length];
      z.focus(); kachelWaehlen(z, false);
    });
    var start = kacheln.filter(function (b) { return (b.getAttribute('data-preset') || '') === (st.preset || ''); })[0] || kacheln[1];
    kachelWaehlen(start, false);
    $('gs-amount').addEventListener('input', function () {
      this.value = this.value.replace(/[^0-9]/g, '').slice(0, 3);
      var v = parseInt(this.value, 10);
      st.amount = isNaN(v) ? 0 : v;
      if (gueltigerBetrag()) $('gs-frei').classList.remove('bad');
      karteAktualisieren(false);
      merken();
    });
    $('gs-amount').addEventListener('blur', function () {
      if (this.value && !gueltigerBetrag()) $('gs-frei').classList.add('bad');
    });

    /* Zustellung */
    var seg = Array.prototype.slice.call(document.querySelectorAll('#gs-seg button'));
    function zustellung(d) {
      st.delivery = d;
      seg.forEach(function (b) { b.setAttribute('aria-checked', b.getAttribute('data-delivery') === d ? 'true' : 'false'); });
      $('gs-seg').style.setProperty('--seg', d === 'print' ? '100%' : '0%');
      $('gs-mailbox').classList.toggle('on', d === 'mail');
      $('gs-printbox').classList.toggle('on', d === 'print');
      if (d === 'print') { $('f-rname').classList.remove('bad'); $('f-remail').classList.remove('bad'); }
      karteAktualisieren(false);
      merken();
    }
    seg.forEach(function (b) { b.addEventListener('click', function () { zustellung(b.getAttribute('data-delivery')); }); });
    zustellung(st.delivery);

    var wann = Array.prototype.slice.call(document.querySelectorAll('#gs-wann button'));
    function zeitpunkt(w) {
      st.when = w;
      wann.forEach(function (b) { b.setAttribute('aria-checked', b.getAttribute('data-when') === w ? 'true' : 'false'); });
      $('f-date').classList.toggle('on', w === 'date');
      if (w !== 'date') $('f-date').classList.remove('bad');
      karteAktualisieren(false);
      merken();
    }
    wann.forEach(function (b) {
      b.addEventListener('click', function () { zeitpunkt(b.getAttribute('data-when')); if (st.when === 'date') $('gs-date').focus(); });
    });
    zeitpunkt(st.when);
    $('gs-date').addEventListener('change', function () { st.date = this.value; $('f-date').classList.remove('bad'); karteAktualisieren(false); merken(); });

    FELDER.forEach(function (f) { $('gs-' + f).addEventListener('input', function () { karteAktualisieren(false); merken(); }); });
    $('gs-msg').addEventListener('focus', function () { $('gm-text').classList.add('tippt'); });
    $('gs-msg').addEventListener('blur', function () { $('gm-text').classList.remove('tippt'); });
    miniVorschau();

    /* Prüfungen: beim Verlassen des Felds, nicht bei jedem Tastendruck */
    var regeln = {
      rname: function () { return st.delivery !== 'mail' || !!$('gs-rname').value.trim(); },
      remail: function () { return st.delivery !== 'mail' || EMAIL.test($('gs-remail').value.trim()); },
      bname: function () { return !!$('gs-bname').value.trim(); },
      bemail: function () { return EMAIL.test($('gs-bemail').value.trim()); },
    };
    Object.keys(regeln).forEach(function (k) {
      $('gs-' + k).addEventListener('blur', function () {
        if (!this.value.trim()) return;
        $('f-' + k).classList.toggle('bad', !regeln[k]());
      });
      $('gs-' + k).addEventListener('input', function () { if (regeln[k]()) $('f-' + k).classList.remove('bad'); });
    });
    $('gs-terms').addEventListener('change', function () { if (this.checked) $('f-terms').classList.remove('bad'); });

    function pruefen() {
      var falsch = [];
      if (!gueltigerBetrag()) { $('gs-frei').classList.add('bad'); falsch.push($('gs-amount')); }
      Object.keys(regeln).forEach(function (k) {
        var gut = regeln[k]();
        $('f-' + k).classList.toggle('bad', !gut);
        if (!gut) falsch.push($('gs-' + k));
      });
      if (st.delivery === 'mail' && st.when === 'date') {
        var d = $('gs-date').value;
        var gut = !!d && d >= $('gs-date').min && d <= $('gs-date').max;
        $('f-date').classList.toggle('bad', !gut);
        if (!gut) falsch.push($('gs-date'));
      }
      if (!$('gs-terms').checked) { $('f-terms').classList.add('bad'); falsch.push($('gs-terms')); }
      if (falsch.length) {
        if (falsch[0] === $('gs-amount')) kachelWaehlen(kacheln[kacheln.length - 1], false);
        falsch[0].focus();
        // Am Handy direkt unter die flache Karte: In der Bildmitte läge das Feld
        // hinter der Tastatur, die focus() gerade öffnet
        var flach = $('gs-mini-halter').getClientRects().length > 0;
        if (falsch[0].scrollIntoView) falsch[0].scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: flach ? 'start' : 'center' });
        return false;
      }
      return true;
    }

    // Fehlertexte des Servers (Schlüssel gs.js_f_*), beim Anzeigen übersetzt
    var FEHLER = {
      bad_amount: ['gs.js_f_betrag', 'Wähl einen Betrag zwischen 10 und 200 €.'],
      bad_email: ['gs.js_f_mail', 'Deine E-Mail-Adresse stimmt nicht. Prüf sie bitte.'],
      bad_buyer: ['gs.js_f_name', 'Gib deinen Namen ein.'],
      bad_recipient: ['gs.js_f_empf', 'Gib den Namen der beschenkten Person ein.'],
      bad_recipient_email: ['gs.js_f_empf_mail', 'Die E-Mail-Adresse der beschenkten Person stimmt nicht.'],
      bad_date: ['gs.js_f_datum', 'Wähl ein Wunschdatum ab morgen, höchstens ein Jahr im Voraus.'],
      terms: ['gs.js_f_agb', 'Bestätige bitte, dass du die Gutscheinbedingungen gelesen hast.'],
      too_many_requests: ['gs.js_f_viele', 'Gerade kommen zu viele Anfragen. Versuch es in ein paar Minuten noch einmal.'],
      rate_limited: ['gs.js_f_viele', 'Gerade kommen zu viele Anfragen. Versuch es in ein paar Minuten noch einmal.'],
      not_configured: ['gs.js_f_aus', 'Der Gutscheinkauf ist gerade nicht verfügbar. Schreib uns an info@grillnchill-foodtruck.de.'],
    };

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!bereit) return;
      meldung('');
      if (!pruefen()) return;
      var knopf = $('gs-zahlen');
      if (knopf.disabled) return;
      knopf.disabled = true;
      var warte = setTimeout(function () { knopf.classList.add('busy'); }, 150);
      var alt = lade(PENDING_KEY, localStorage);
      var body = {
        v: 2,
        amount: st.amount,
        preset: st.preset || '',
        email: $('gs-bemail').value.trim(),
        buyerName: $('gs-bname').value.trim(),
        recipientName: $('gs-rname').value.trim(),
        recipientEmail: st.delivery === 'mail' ? $('gs-remail').value.trim() : '',
        message: $('gs-msg').value.trim(),
        delivery: st.delivery,
        sendOn: st.delivery === 'mail' && st.when === 'date' ? $('gs-date').value : '',
        terms: $('gs-terms').checked,
        supersedes: alt && alt.reference && alt.checkoutId ? { reference: alt.reference, checkoutId: alt.checkoutId } : null,
      };
      holeMitFrist(API + 'giftcard-checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, 20000)
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, d: d }; }); })
        .then(function (res) {
          if (res.ok && res.d.hosted_checkout_url) {
            sichere(PENDING_KEY, { checkoutId: res.d.id, reference: res.d.reference, email: body.email, at: Date.now() }, localStorage);
            merken();
            location.href = res.d.hosted_checkout_url;
            return;
          }
          /* Voriger Kauf bezahlt oder sein Stand unklar (Befund D1): keine neue
             Kasse. Der offene Kauf steht noch im Speicher; die Rückkehr-Ansicht
             fragt seinen Stand ab und zeigt den Code, sonst „Noch einmal prüfen“. */
          var vorher = res.status === 409 && res.d.error === 'vorheriger_bezahlt';
          if (vorher || (res.status === 503 && res.d.error === 'vorheriger_unklar')) {
            merken();
            location.href = '/gutscheine?payment=return' + (vorher ? '&vorher=1' : '') + (inApp ? '&app=1' : '');
            return;
          }
          throw res.d || {};
        })
        .catch(function (d) {
          clearTimeout(warte);
          knopf.classList.remove('busy');
          knopf.disabled = false;
          var f = FEHLER[d && d.error];
          var zeit = d && d.name === 'Zeitlimit';
          meldung(f ? T(f[0], f[1])
            : zeit ? T('co.net_timeout', 'Die Verbindung ist gerade zu langsam. Versuch es gleich noch einmal.')
              : T('gs.js_f_netz', 'Das hat nicht geklappt. Prüf deine Verbindung und versuch es noch einmal.'), true);
          $('gs-alert').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
        });
    });

    // Zurück von SumUp über den Zurück-Pfeil (Back/Forward-Cache): Knopf wieder frei
    window.addEventListener('pageshow', function (e) {
      if (!e.persisted) return;
      var k = $('gs-zahlen'); k.disabled = false; k.classList.remove('busy');
    });

    // Sprachwechsel: Hinweis, Bezahlknopf und Zusammenfassung neu
    sprachwechsel(function () { hinweis(); karteAktualisieren(false); });

    return { meldung: meldung };
  }

  /* =================== Danke =================== */
  function danke(shopApi) {
    var p = new URLSearchParams(location.search);
    if (p.get('payment') !== 'return') return;
    // vorher=1: Der Server meldet den vorigen Kauf als bezahlt (vorheriger_bezahlt)
    var vorher = p.get('vorher') === '1';
    urlOhneParameter();
    var offen = lade(PENDING_KEY, localStorage);
    $('shopAnsicht').hidden = true;
    $('danke').classList.add('on');
    window.scrollTo(0, 0);
    function zeige(n) {
      ['pruefen', 'ok', 'langsam', 'fehler'].forEach(function (x) { $('dk-' + x).hidden = x !== n; });
    }
    function zumShop(text) {
      $('danke').classList.remove('on');
      $('shopAnsicht').hidden = false;
      if (shopApi && text) shopApi.meldung(text, true);
    }
    if (!offen || !offen.checkoutId || !offen.reference) { zeige('langsam'); return; }
    zeige('pruefen');
    var versuche = 0, seit = Date.now(), daten = null;
    function abfragen() {
      versuche++;
      holeMitFrist(API + 'giftcard-status?ref=' + encodeURIComponent(offen.reference) + '&id=' + encodeURIComponent(offen.checkoutId), { cache: 'no-store' }, 15000)
        .then(function (r) { if (r.status === 404) throw { fehlt: true }; return r.json(); })
        .then(function (d) {
          if (d.state === 'paid') return bezahlt(d);
          if (d.state === 'failed') { weg(PENDING_KEY, localStorage); return zeige('fehler'); }
          // Als bezahlt gemeldet, aber noch offen: nie stornieren, weiter abfragen
          if (d.state === 'open' && !vorher) {
            /* Ohne Zahlung zurück: Vorgang still stornieren, Formular mit den
               Angaben zeigen. Den offenen Kauf erst nach cancelled: true
               vergessen; sonst schickt ihn der nächste Kauf als supersedes,
               und der Server prüft ihn erneut. */
            holeMitFrist(API + 'giftcard-checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ cancelOnly: true, supersedes: { reference: offen.reference, checkoutId: offen.checkoutId } }) }, 20000)
              .then(function (r) { return r.json(); })
              .then(function (a) {
                var jetzt = lade(PENDING_KEY, localStorage);
                if (a && a.cancelled === true && (!jetzt || jetzt.reference === offen.reference)) weg(PENDING_KEY, localStorage);
              })
              .catch(function () {});
            return zumShop(T('gs.js_offen', 'Die Zahlung wurde nicht abgeschlossen. Wir haben nichts abgebucht, deine Angaben sind noch da.'));
          }
          weiter();
        })
        .catch(function (err) { if (err && err.fehlt) return zeige('langsam'); weiter(); });
    }
    function weiter() {
      if (Date.now() - seit > 60000) return zeige('langsam');
      setTimeout(abfragen, versuche < 10 ? 1500 : 3000);
    }
    function bezahlt(d) {
      daten = d;
      weg(PENDING_KEY, localStorage);
      weg(FORM_KEY);
      $('dk-code').textContent = d.code;
      $('dk-betrag').textContent = euro(d.amount);
      var meta = [];
      if (d.recipientName) meta.push(T('gs.js_fuer', 'Für {name}', { name: d.recipientName }));
      if (d.validUntil) meta.push(T('gs.js_gueltig', 'gültig bis {datum}', { datum: datum(d.validUntil) }));
      $('dk-meta').textContent = meta.join(' · ');
      var t;
      if (d.delivery === 'print') t = T('gs.js_w_druck', 'Lad dir das PDF herunter und druck es aus. Die Karte zum Ausschneiden ist drauf.');
      else if (d.delivery === 'mail' && d.sendOn && !d.recipientMailed) t = T('gs.js_w_datum', '{wer} bekommt ihn am {datum} um 8 Uhr per Mail.', { wer: d.recipientName || T('gs.js_wer', 'Die beschenkte Person'), datum: datum(d.sendOn, true) });
      else if (d.delivery === 'mail') t = T('gs.js_w_mail', 'Wir haben ihn an {wer} geschickt.', { wer: d.recipientName || T('gs.js_wer_klein', 'die beschenkte Person') });
      else t = T('gs.js_w_selbst', 'Gib den Code weiter oder bestell selbst damit.');
      if (vorher) t = T('pay.prev_paid', 'Dein vorheriger Kauf ist bezahlt. Du bekommst ihn gleich per E-Mail.') + ' ' + t;
      $('dk-weg').textContent = t;
      // Satz als Ganzes übersetzen, die Adresse steht je nach Sprache an anderer Stelle
      $('dk-mailsatz').innerHTML = T('gs.js_mailsatz', 'Die Bestätigung mit Code, Gutschein-PDF und Kaufbeleg ist an {mail} unterwegs. Schau auch im Spam-Ordner nach.',
        { mail: '<strong id="dk-mail">' + esc(offen.email || T('gs.js_deine_adresse', 'deine Adresse')) + '</strong>' });
      if (d.beleg) { $('dk-beleg').href = d.beleg; $('dk-beleg').hidden = false; }
      var svg = qrSvg(d.code);
      if (svg) { $('dk-qr-bild').textContent = ''; $('dk-qr-bild').appendChild(svg); $('dk-qr').hidden = false; }
      var bonus = d.bonus;
      if (bonus && bonus.code) {
        $('dk-bonus-code').textContent = bonus.code;
        $('dk-bonus-text').textContent = T('gs.bw_dk_text', '{wert} Rabatt auf eine Bestellung über Website oder App ab {min}, einlösbar vom {von} bis {bis}. Der Code steht auch in deiner Bestätigungsmail.',
          { wert: euro(bonus.value), min: euro(bonus.minOrder || 20), von: datum(bonus.validFrom), bis: datum(bonus.validUntil) });
        $('dk-bonus').hidden = false;
      } else {
        $('dk-bonus').hidden = true;
      }
      if (d.pdf) {
        $('dk-pdf').href = d.pdfDownload; $('dk-pdf2').href = d.pdf;
      } else {
        $('dk-pdf').hidden = true; $('dk-pdf2').hidden = true;
      }
      zeige('ok');
    }
    $('dk-nochmal').addEventListener('click', function () { seit = Date.now(); versuche = 0; zeige('pruefen'); abfragen(); });
    sprachwechsel(function () { if (daten) bezahlt(daten); });
    $('dk-bonus-kopieren').addEventListener('click', function () {
      var k = this;
      if (!daten || !daten.bonus || !navigator.clipboard) return;
      navigator.clipboard.writeText(daten.bonus.code).then(function () {
        k.textContent = T('gs.js_kopiert', 'Kopiert');
        setTimeout(function () { k.textContent = T('gs.t66', 'Code kopieren'); }, 1800);
      }, function () {});
    });
    $('dk-kopieren').addEventListener('click', function () {
      var k = this;
      if (!daten || !navigator.clipboard) return;
      navigator.clipboard.writeText(daten.code).then(function () {
        k.textContent = T('gs.js_kopiert', 'Kopiert');
        setTimeout(function () { k.textContent = T('gs.t66', 'Code kopieren'); }, 1800);
      }, function () {});
    });
    abfragen();
  }

  /* =================== Prüfen =================== */
  function pruefSeite() {
    var eingabe = $('pr-code'), box = $('pr-ergebnis');
    function format(v) {
      var s = String(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (s.indexOf('GNC') === 0) s = s.slice(3);
      s = s.slice(0, 6);
      return 'GNC' + s;
    }
    eingabe.addEventListener('input', function () {
      var f = this.value.trim() ? format(this.value) : '';
      if (f !== this.value) this.value = f;
    });
    var letztes = null;
    sprachwechsel(function () { if (letztes) zeigen(letztes); });
    function zeigen(r) {
      letztes = r;
      box.hidden = false;
      box.className = 'pr-ergebnis ' + (r.valid ? 'ok' : 'bad');
      box.textContent = '';
      if (!r.valid) {
        var p = document.createElement('p');
        p.className = 'pr-msg';
        var grund = {
          format: ['gs.js_p_format', 'Ein Gutschein-Code beginnt mit GNC, dahinter folgen sechs Zeichen, zum Beispiel GNCK7P2QX.'],
          unknown: ['gs.js_p_unbekannt', 'Diesen Code finden wir nicht. Prüf die Schreibweise, 0 und O kommen nicht vor.'],
          used: ['gs.js_p_eingeloest', 'Dieser Gutschein wurde schon eingelöst.'],
          expired: ['gs.js_p_abgelaufen', 'Dieser Gutschein ist am {datum} abgelaufen.'],
          inactive: ['gs.js_p_gesperrt', 'Dieser Gutschein ist gesperrt. Schreib uns an info@grillnchill-foodtruck.de.'],
          rate: ['gs.js_p_viele', 'Zu viele Versuche. Probier es in ein paar Minuten noch einmal.'],
        }[r.reason] || ['gs.js_p_fehler', 'Das hat nicht geklappt. Versuch es noch einmal.'];
        p.textContent = T(grund[0], grund[1], { datum: datum(r.validUntil) });
        box.appendChild(p);
        return;
      }
      var kopf = document.createElement('div'); kopf.className = 'pr-kopf';
      var badge = document.createElement('span'); badge.className = 'pr-badge'; badge.textContent = T('gs.js_p_gueltig', 'Gültig');
      var code = document.createElement('span'); code.className = 'pr-code'; code.textContent = r.code;
      kopf.appendChild(badge); kopf.appendChild(code);
      var betrag = document.createElement('div'); betrag.className = 'pr-betrag'; betrag.textContent = euro(r.value);
      var meta = document.createElement('p'); meta.className = 'pr-meta';
      meta.textContent = T('gs.js_p_meta', 'Einlösbar ab {min} Bestellwert · gültig bis {datum}', { min: euro(r.minOrder), datum: datum(r.validUntil) });
      var los = document.createElement('a'); los.className = 'btn';
      los.href = (inApp ? '/?app=1&gutschein=' : '/?gutschein=') + encodeURIComponent(r.code) + '#menu';
      los.textContent = T('gs.js_p_los', 'Jetzt Burger aussuchen');
      [kopf, betrag, meta].forEach(function (x) { box.appendChild(x); });
      var q = qrBox(r.code);
      if (q) box.appendChild(q);
      box.appendChild(los);
    }
    function abschicken() {
      var c = eingabe.value.trim();
      if (!c) { eingabe.focus(); return; }
      var k = $('pr-knopf');
      k.disabled = true;
      fetch(API + 'giftcard-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) })
        .then(function (r) { if (r.status === 429) return { valid: false, reason: 'rate' }; return r.json(); })
        .then(zeigen)
        .catch(function () { zeigen({ valid: false, reason: '' }); })
        .then(function () { k.disabled = false; });
    }
    $('pr-form').addEventListener('submit', function (e) { e.preventDefault(); abschicken(); });
    var vorab = new URLSearchParams(location.search).get('code');
    if (vorab) {
      eingabe.value = format(vorab);
      urlOhneParameter();
      $('pruefen').scrollIntoView({ behavior: 'auto', block: 'start' });
      abschicken();
    }
  }

  var api = shop();
  danke(api);
  pruefSeite();
})();
