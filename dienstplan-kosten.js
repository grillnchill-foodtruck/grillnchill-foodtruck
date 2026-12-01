/* ============================================================================
   dienstplan-kosten.js
   Personalkosten im Dienstplan (dienstplan.html, nur für Admins, Teil Personal). Rechnet mit der Antwort der Office-Aktion
   kosten, die lesen für Admins mitbringt (netlify/functions/dienstplan.js), und mit dem Plan, wie er gerade auf dem Bildschirm
   steht. Ohne DOM, deshalb auch in Node testbar (werkzeug/dienstplan-kosten-test.js). Formeln wie im Office
   (functions/_lib/kosten.js), Ergebnis auf den Cent gleich:
     Schicht  aufgerundet (Dauer + Gutschrift) × Stundenlohn × (100 + Aufschlag) / 6000 Cent. Dauer wie sollMin im Office: über
              Mitternacht bis zum Ende am Folgetag (22:00 bis 02:00 sind 240 Minuten). Aufschlag für Minijob, wenn die Person am
              Montag der Woche Minijob hat, sonst der übrige. Ohne Stundenlohn an dem Tag: null („Lohn fehlt“).
     Summen   je Tag, Woche und Person: { cent, unvollstaendig }. unvollstaendig, sobald einer Schicht der Lohn fehlt.
     Minijob  je Monat und Person aus kosten.monate: bezahlt_vor_heute_cent + soll_ab_heute_ausserhalb_cent (rechnet das Office)
              plus die Schichten der Woche ab heute in diesem Monat, (Dauer + Gutschrift) × Stundenlohn / 60 ohne Aufschlag,
              einmal kaufmännisch gerundet. Stufe warnung ab warn_prozent der Grenze, ueber erst oberhalb der Grenze.
   ========================================================================== */
(function (wurzel) {
  'use strict';

  var UHRZEIT = /^\d{2}:\d{2}$/;
  var ganz = function (x) { return Number.isInteger(x) && x >= 0 ? x : 0; };
  // Minuten einer Schicht wie sollMin im Office; kaputte Uhrzeiten zählen 0
  function dauerMin(von, bis) {
    if (!UHRZEIT.test(String(von)) || !UHRZEIT.test(String(bis))) return 0;
    var m = function (t) { return Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)); };
    return (m(bis) - m(von) + 1440) % 1440;
  }
  function person(kosten, pid) {
    var liste = kosten && Array.isArray(kosten.personen) ? kosten.personen : [];
    for (var i = 0; i < liste.length; i++) if (liste[i] && liste[i].person_id === pid) return liste[i];
    return null;
  }
  // Stundenlohn in Cent an einem Tag der Woche oder null
  function lohnAm(p, tag) {
    var c = p && p.lohn ? p.lohn[tag] : null;
    return Number.isInteger(c) && c >= 0 ? c : null;
  }

  // Kosten einer Schicht { pid, von, bis } am Tag in Cent, null ohne Stundenlohn (auch für Personen, die das Office nicht kennt)
  function schichtCent(kosten, tag, s) {
    var p = s ? person(kosten, s.pid) : null;
    var lohn = lohnAm(p, tag);
    if (lohn === null) return null;
    var a = kosten.aufschlag || {};
    var aufschlag = ganz(p.minijob ? a.minijob : a.sonst);
    return Math.ceil((dauerMin(s.von, s.bis) + ganz(kosten.gutschrift_min)) * lohn * (100 + aufschlag) / 6000);
  }
  // Summe über [tag, schicht]-Paare
  function summe(kosten, paare) {
    var cent = 0, unvollstaendig = false;
    paare.forEach(function (x) {
      var c = schichtCent(kosten, x[0], x[1]);
      if (c === null) unvollstaendig = true; else cent += c;
    });
    return { cent: cent, unvollstaendig: unvollstaendig };
  }
  // schichten: { 'JJJJ-MM-TT': [{ pid, von, bis }] } wie im Dienstplan
  function paare(schichten, pid) {
    var aus = [];
    Object.keys(schichten || {}).forEach(function (tag) {
      (schichten[tag] || []).forEach(function (s) { if (pid === undefined || s.pid === pid) aus.push([tag, s]); });
    });
    return aus;
  }
  function tagCent(kosten, tag, liste) {
    return summe(kosten, (liste || []).map(function (s) { return [tag, s]; }));
  }
  function wocheCent(kosten, schichten) { return summe(kosten, paare(schichten)); }
  function personWocheCent(kosten, schichten, pid) { return summe(kosten, paare(schichten, pid)); }

  // Minijob je Monat und Person aus kosten.monate: [{ person_id, monat, cent, grenze_cent, stufe: 'ok' | 'warnung' | 'ueber' }]
  function minijobStand(kosten, schichten) {
    var aus = [];
    if (!kosten || !Array.isArray(kosten.monate)) return aus;
    var heute = String(kosten.heute || '');
    var gutschrift = ganz(kosten.gutschrift_min);
    kosten.monate.forEach(function (m) {
      var grenze = Number.isInteger(m.grenze_cent) && m.grenze_cent > 0 ? m.grenze_cent : null;
      var warn = Number.isInteger(m.warn_prozent) ? m.warn_prozent : 90;
      (m.personen || []).forEach(function (mp) {
        var p = person(kosten, mp.person_id);
        var x = 0;   // Minuten mal Cent je Stunde, geteilt und gerundet wird einmal zum Schluss
        paare(schichten, mp.person_id).forEach(function (t) {
          var lohn = lohnAm(p, t[0]);
          if (t[0] >= heute && t[0].slice(0, 7) === m.monat && lohn !== null) x += (dauerMin(t[1].von, t[1].bis) + gutschrift) * lohn;
        });
        var cent = ganz(mp.bezahlt_vor_heute_cent) + ganz(mp.soll_ab_heute_ausserhalb_cent) + Math.round(x / 60);
        var stufe = grenze === null ? 'ok' : cent > grenze ? 'ueber' : cent * 100 >= grenze * warn ? 'warnung' : 'ok';
        aus.push({ person_id: mp.person_id, monat: m.monat, cent: cent, grenze_cent: grenze, stufe: stufe });
      });
    });
    return aus;
  }

  // Volle Euro mit Tausenderpunkt, 4750 → „48 €“ (geschütztes Leerzeichen vor dem Zeichen)
  function euro(cent) {
    var e = Math.round((Number(cent) || 0) / 100);
    return String(e).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ' €';
  }

  var api = { schichtCent: schichtCent, tagCent: tagCent, wocheCent: wocheCent, personWocheCent: personWocheCent, minijobStand: minijobStand, euro: euro };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else wurzel.GNCDienstplanKosten = api;
})(typeof window !== 'undefined' ? window : globalThis);
