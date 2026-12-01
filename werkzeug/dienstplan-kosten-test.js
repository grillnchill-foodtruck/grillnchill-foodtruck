#!/usr/bin/env node
/**
 * werkzeug/dienstplan-kosten-test.js
 * Personalkosten im Dienstplan (dienstplan-kosten.js): dieselben Fälle wie test/kosten.test.js im GNC Office, mit denselben Cent.
 * Die Antworten der Office-Aktion kosten und die Sollwerte stammen aus dem Office-Code (kostenWoche und schichtKostenCent auf der
 * Grundlage von test/kosten.test.js, heute 2.12.2026): Ali Minijob mit 14,60 €, ab Donnerstag 3.12. 15,00 €, Bea 18,00 € ohne
 * Minijob, Can ohne Lohn bis 14.12. Den Minijob-Stand des ganzen Dezembers rechnet das Office für die Woche ab 14.12., in der
 * niemand Soll hat: Ali 39462, Can 5308. Der Browser muss mit dem Plan auf dem Bildschirm aus jeder Woche dorthin kommen.
 *   node werkzeug/dienstplan-kosten-test.js
 */
const path = require('path');
const K = require(path.join(__dirname, '..', 'dienstplan-kosten.js'));

let n = 0, fehler = 0;
const ok = (name, b, info) => { n++; if (!b) fehler++; console.log((b ? '✅ ' : '❌ ') + name + (b || info === undefined ? '' : '   → ' + JSON.stringify(info))); };
const gleich = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Antworten der Office-Aktion kosten (functions/_lib/kosten.js kostenWoche), wie lesen sie im Dienstplan mitbringt
const tage = (montag) => Array.from({ length: 7 }, (_, i) => new Date(Date.parse(montag + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10));
const lohn = (montag, cent) => Object.fromEntries(tage(montag).map((t, i) => [t, Array.isArray(cent) ? cent[i] : cent]));
const K1130 = { ok: true, montag: '2026-11-30', heute: '2026-12-02', gutschrift_min: 5, aufschlag: { minijob: 31, sonst: 21 },
  personen: [
    { person_id: 'p1', minijob: true, lohn: lohn('2026-11-30', [1460, 1460, 1460, 1500, 1500, 1500, 1500]) },
    { person_id: 'p2', minijob: false, lohn: lohn('2026-11-30', 1800) },
    { person_id: 'p3', minijob: false, lohn: lohn('2026-11-30', null) }],
  monate: [
    { monat: '2026-11', grenze_cent: 60300, warn_prozent: 90, personen: [{ person_id: 'p1', bezahlt_vor_heute_cent: 13651, soll_ab_heute_ausserhalb_cent: 0 }] },
    { monat: '2026-12', grenze_cent: 60300, warn_prozent: 90, personen: [
      { person_id: 'p1', bezahlt_vor_heute_cent: 5962, soll_ab_heute_ausserhalb_cent: 24375 },
      { person_id: 'p3', bezahlt_vor_heute_cent: 0, soll_ab_heute_ausserhalb_cent: 5308 }] }] };
const K1207 = { ok: true, montag: '2026-12-07', heute: '2026-12-02', gutschrift_min: 5, aufschlag: { minijob: 31, sonst: 21 },
  personen: [
    { person_id: 'p1', minijob: true, lohn: lohn('2026-12-07', 1500) },
    { person_id: 'p2', minijob: false, lohn: lohn('2026-12-07', 1800) },
    { person_id: 'p3', minijob: false, lohn: lohn('2026-12-07', null) }],
  monate: [{ monat: '2026-12', grenze_cent: 60300, warn_prozent: 90, personen: [
    { person_id: 'p1', bezahlt_vor_heute_cent: 5962, soll_ab_heute_ausserhalb_cent: 16750 },
    { person_id: 'p3', bezahlt_vor_heute_cent: 0, soll_ab_heute_ausserhalb_cent: 5308 }] }] };
// Die Pläne aus test/kosten.test.js im Format des Dienstplans
const P1130 = {
  '2026-11-30': [{ pid: 'p1', von: '16:00', bis: '23:30', notiz: '' }],
  '2026-12-01': [{ pid: 'p1', von: '10:00', bis: '14:00', notiz: '' }, { pid: 'p2', von: '18:00', bis: '01:00', notiz: '' }],
  '2026-12-03': [{ pid: 'p1', von: '16:00', bis: '22:00', notiz: '' }],
  '2026-12-04': [{ pid: 'p3', von: '10:00', bis: '14:00', notiz: '' }],
};
const P1207 = { '2026-12-07': [{ pid: 'p1', von: '16:00', bis: '23:00', notiz: '' }], '2026-12-10': [{ pid: 'p1', von: '22:00', bis: '02:00', notiz: '' }] };
const mit = (plan, tag, ...neu) => ({ ...plan, [tag]: [...(plan[tag] || []), ...neu] });

/* ---- Formeln wie im Office ---------------------------------------------- */
const eine = (lohnCent, aufschlag, minijob = true, gutschrift = 5) => ({ montag: '2026-11-30', heute: '2026-12-02', gutschrift_min: gutschrift,
  aufschlag: { minijob: aufschlag, sonst: aufschlag }, personen: [{ person_id: 'x', minijob, lohn: lohn('2026-11-30', lohnCent) }], monate: [] });
const s = (von, bis) => ({ pid: 'x', von, bis });
ok('schichtCent: dieselben Cent wie schichtKostenCent im Office (7810, 8024 über Mitternacht, 15428, 1500 genau, 0)', gleich([
  K.schichtCent(eine(1460, 31), '2026-11-30', s('10:00', '14:00')),
  K.schichtCent(eine(1500, 31), '2026-11-30', s('22:00', '02:00')),
  K.schichtCent(eine(1800, 21), '2026-11-30', s('10:00', '17:00')),
  K.schichtCent(eine(1500, 0), '2026-11-30', s('10:00', '10:55')),
  K.schichtCent(eine(1460, 100, true, 0), '2026-11-30', s('10:00', '10:00'))], [7810, 8024, 15428, 1500, 0]));
let falsch = 0;
for (let m = 0; m <= 1435; m += 7) {
  const bis = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  for (let c = 1200; c <= 2600; c += 37) {
    for (let a = 0; a <= 100; a += 9) {
      if (K.schichtCent(eine(c, a, true, 0), '2026-11-30', s('00:00', bis)) !== Number((BigInt(m) * BigInt(c) * BigInt(100 + a) + 5999n) / 6000n)) falsch++;
    }
  }
}
ok('schichtCent: gegen genaue Ganzzahl-Rechnung kein Cent daneben', falsch === 0, falsch);

/* ---- Schichten, Tage, Woche und Personen aus test/kosten.test.js -------- */
ok('Woche 30.11.: je Schicht wie im Office, Lohnwechsel am Donnerstag, Can ohne Lohn', gleich([
  K.schichtCent(K1130, '2026-11-30', P1130['2026-11-30'][0]), K.schichtCent(K1130, '2026-12-01', P1130['2026-12-01'][0]),
  K.schichtCent(K1130, '2026-12-03', P1130['2026-12-03'][0]), K.schichtCent(K1130, '2026-12-01', P1130['2026-12-01'][1]),
  K.schichtCent(K1130, '2026-12-04', P1130['2026-12-04'][0])], [14504, 7810, 11954, 15428, null]));
ok('Woche 7.12.: 13919 und 8024 über Mitternacht', gleich([K.schichtCent(K1207, '2026-12-07', P1207['2026-12-07'][0]), K.schichtCent(K1207, '2026-12-10', P1207['2026-12-10'][0])], [13919, 8024]));
ok('tagCent: 1.12. mit Ali und Bea, 4.12. nur Can ohne Lohn, Tag ohne Schicht', gleich([K.tagCent(K1130, '2026-12-01', P1130['2026-12-01']), K.tagCent(K1130, '2026-12-04', P1130['2026-12-04']),
  K.tagCent(K1130, '2026-12-02', [])], [{ cent: 23238, unvollstaendig: false }, { cent: 0, unvollstaendig: true }, { cent: 0, unvollstaendig: false }]));
ok('wocheCent: Summe ohne Can, unvollständig; Woche 7.12. vollständig; leere Woche', gleich([K.wocheCent(K1130, P1130), K.wocheCent(K1207, P1207), K.wocheCent(K1207, {})],
  [{ cent: 49696, unvollstaendig: true }, { cent: 21943, unvollstaendig: false }, { cent: 0, unvollstaendig: false }]));
ok('personWocheCent: Ali, Bea, Can und jemand ohne Schicht', gleich(['p1', 'p2', 'p3', 'p9'].map((pid) => K.personWocheCent(K1130, P1130, pid)),
  [{ cent: 34268, unvollstaendig: false }, { cent: 15428, unvollstaendig: false }, { cent: 0, unvollstaendig: true }, { cent: 0, unvollstaendig: false }]));
ok('Person, die das Office nicht kennt (neu im Team): Lohn fehlt', K.schichtCent(K1130, '2026-12-01', { pid: 'neu', von: '10:00', bis: '14:00' }) === null
  && gleich(K.wocheCent(K1130, mit(P1207, '2026-12-01', { pid: 'neu', von: '10:00', bis: '14:00' })), { cent: 0, unvollstaendig: true }));
ok('Ohne Kosten vom Office: null, nichts stürzt ab', K.schichtCent(null, '2026-12-01', P1130['2026-12-01'][0]) === null && gleich(K.minijobStand(null, P1130), []));

/* ---- Minijob-Stand -------------------------------------------------------- */
ok('minijobStand Woche 30.11.: November aus den Stempeln, Dezember mit dem Plan auf dem Bildschirm ab heute', gleich(K.minijobStand(K1130, P1130), [
  { person_id: 'p1', monat: '2026-11', cent: 13651, grenze_cent: 60300, stufe: 'ok' },
  { person_id: 'p1', monat: '2026-12', cent: 39462, grenze_cent: 60300, stufe: 'ok' },
  { person_id: 'p3', monat: '2026-12', cent: 5308, grenze_cent: 60300, stufe: 'ok' }]), K.minijobStand(K1130, P1130));
ok('minijobStand Woche 7.12.: derselbe Dezember wie aus der Woche 30.11. und wie das Office für den ganzen Monat (39462, 5308)', gleich(K.minijobStand(K1207, P1207), [
  { person_id: 'p1', monat: '2026-12', cent: 39462, grenze_cent: 60300, stufe: 'ok' },
  { person_id: 'p3', monat: '2026-12', cent: 5308, grenze_cent: 60300, stufe: 'ok' }]));
ok('Tage vor heute zählen nicht aus dem Plan: eine neue Schicht am 1.12. ändert nichts', gleich(K.minijobStand(K1130, mit(P1130, '2026-12-01', { pid: 'p1', von: '16:00', bis: '22:00' })),
  K.minijobStand(K1130, P1130)));
let st = K.minijobStand(K1130, mit(P1130, '2026-12-05', { pid: 'p1', von: '10:00', bis: '22:00' }));
ok('Ungespeicherte Schicht am 5.12. (725 Min × 15,00 €): 57587 von 60300, ab 90 % Warnung', st[1].cent === 57587 && st[1].stufe === 'warnung' && st[0].stufe === 'ok', st);
st = K.minijobStand(K1130, mit(mit(P1130, '2026-12-05', { pid: 'p1', von: '10:00', bis: '22:00' }), '2026-12-06', { pid: 'p1', von: '10:00', bis: '14:00' }));
ok('Noch eine am 6.12.: 63712, über der Grenze', st[1].cent === 63712 && st[1].stufe === 'ueber', st);
const grenzfall = (cent, warn = 90) => K.minijobStand({ heute: '2026-12-02', gutschrift_min: 5, personen: [], monate: [{ monat: '2026-12', grenze_cent: 60300, warn_prozent: warn,
  personen: [{ person_id: 'p1', bezahlt_vor_heute_cent: cent, soll_ab_heute_ausserhalb_cent: 0 }] }] }, {})[0].stufe;
ok('Stufen: 54269 ok, 54270 (genau 90 %) Warnung, 60300 (genau die Grenze) noch Warnung, 60301 über', gleich([grenzfall(54269), grenzfall(54270), grenzfall(60300), grenzfall(60301)],
  ['ok', 'warnung', 'warnung', 'ueber']) && grenzfall(30150, 50) === 'warnung');
ok('Ohne Grenze für das Jahr (grenze_cent null): keine Warnung', K.minijobStand({ heute: '2027-01-02', monate: [{ monat: '2027-01', grenze_cent: null, warn_prozent: 90,
  personen: [{ person_id: 'p1', bezahlt_vor_heute_cent: 99999, soll_ab_heute_ausserhalb_cent: 0 }] }] }, {})[0].stufe === 'ok');
const krumm = { heute: '2026-12-02', gutschrift_min: 0, personen: [{ person_id: 'p1', minijob: true, lohn: lohn('2026-11-30', 1001) }],
  monate: [{ monat: '2026-12', grenze_cent: 60300, warn_prozent: 90, personen: [{ person_id: 'p1', bezahlt_vor_heute_cent: 0, soll_ab_heute_ausserhalb_cent: 0 }] }] };
ok('Der Browser rundet seinen Teil einmal wie das Office (2 × 1 Min × 10,01 €: 33, nicht 34)',
  K.minijobStand(krumm, { '2026-12-03': [{ pid: 'p1', von: '10:00', bis: '10:01' }], '2026-12-04': [{ pid: 'p1', von: '10:00', bis: '10:01' }] })[0].cent === 33);

/* ---- Anzeige ---------------------------------------------------------------- */
ok('euro: volle Euro, kaufmännisch, Tausenderpunkt, geschütztes Leerzeichen', gleich([K.euro(4749), K.euro(4750), K.euro(0), K.euro(123456), K.euro(60300)],
  ['47 €', '48 €', '0 €', '1.235 €', '603 €']));
ok('Genau die sechs Funktionen der Schnittstelle', gleich(Object.keys(K).sort(), ['euro', 'minijobStand', 'personWocheCent', 'schichtCent', 'tagCent', 'wocheCent']));

console.log('\n' + (fehler ? '❌ ' + fehler + ' von ' + n + ' Prüfungen fehlgeschlagen' : '✅ Alle ' + n + ' Prüfungen grün'));
process.exit(fehler ? 1 : 0);
