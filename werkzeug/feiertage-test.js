#!/usr/bin/env node
/**
 * werkzeug/feiertage-test.js
 * ----------------------------------------------------------------------------
 * Tages-Ausnahmen (DAY_OVERRIDES): Startseite, Server und JSON-LD müssen
 * dieselben Tage kennen, und an geschlossenen Tagen darf nichts als offen
 * gelten.
 *
 *   node werkzeug/feiertage-test.js
 * ----------------------------------------------------------------------------
 */
process.env.TZ = 'Europe/Berlin';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const W = path.join(__dirname, '..');
const S = require(path.join(W, 'netlify/functions/lib/standing'));
const A = require(path.join(W, 'netlify/functions/lib/abholnummer'));
const F = require(path.join(W, 'netlify/functions/lib/firmen'));

let n = 0, fehler = 0;
const ok = (titel, ist, soll) => {
  const a = JSON.stringify(ist), b = JSON.stringify(soll);
  n++; if (a !== b) fehler++;
  console.log((a === b ? '✅ ' : '❌ ') + titel + (a === b ? '' : `\n   ist  ${a}\n   soll ${b}`));
};

/* ---- Zeit-Code der Startseite herauslösen ---- */
const html = fs.readFileSync(path.join(W, 'index.html'), 'utf8');
const stueck = (von, bis) => {
  const a = html.indexOf(von), b = html.indexOf(bis, a);
  if (a < 0 || b < 0) throw new Error('nicht gefunden: ' + von);
  return html.slice(a, b);
};
const ctx = { t: (k) => k, Date, SHOP_STATUS: {} };
vm.createContext(ctx);
vm.runInContext(stueck('const HOURS = {', '/* ---- App-View-Modus')
  + stueck('function sonderzeitenGruppen(now) {', 'function sonderzeitenZeigen()')
  + ';this.X={HOURS,DAY_OVERRIDES,hoursFor,offenText,findNextOpening,getOrderingState,vorbestellZeit,sonderzeitenGruppen,dateKey};', ctx);
const X = ctx.X;
const am = (tag, uhr) => new Date(`${tag}T${uhr}:00`);

/* ---- Drei Stellen, ein Stand ---- */
ok('Server und Startseite: gleiche Ausnahmen', S.AUSNAHMEN, X.DAY_OVERRIDES);
ok('Server und Startseite: gleiche Wochenzeiten', S.OEFFNUNG, X.HOURS);
const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .map((m) => JSON.parse(m[1])).flatMap((x) => x['@graph'] || [x]).find((x) => x.specialOpeningHoursSpecification);
const ausLd = {};
for (const e of (ld ? ld.specialOpeningHoursSpecification : [])) {
  for (let t = Date.parse(e.validFrom + 'T12:00:00Z'); t <= Date.parse(e.validThrough + 'T12:00:00Z'); t += 86400000) {
    ausLd[new Date(t).toISOString().slice(0, 10)] = e.opens === '00:00' && e.closes === '00:00' ? { closed: true } : { open: e.opens, close: e.closes };
  }
}
ok('JSON-LD: gleiche Ausnahmen', ausLd, X.DAY_OVERRIDES);

/* ---- Startseite ---- */
const auf = (tag, uhr) => X.offenText(am(tag, uhr)).offen;
ok('23.12. 13:00 offen', auf('2026-12-23', '13:00'), true);
for (const t of ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-31', '2027-01-01', '2027-01-03']) ok(t + ' 17:00 zu', auf(t, '17:00'), false);
for (const t of ['2026-12-28', '2026-12-29', '2026-12-30', '2027-01-02']) {
  ok(t + ' 15:59 zu, 16:00 offen, 20:30 zu', [auf(t, '15:59'), auf(t, '16:00'), auf(t, '20:30')], [false, true, false]);
}
ok('04.01. 12:00 wieder regulär offen', auf('2027-01-04', '12:00'), true);
ok('24.12.: nächste Öffnung Mo 28.12. 16:00', X.findNextOpening(am('2026-12-24', '13:00')), { offset: 4, dayIdx: 1, open: '16:00' });
ok('31.12.: nächste Öffnung Sa 02.01. 16:00', X.findNextOpening(am('2026-12-31', '13:00')), { offset: 2, dayIdx: 6, open: '16:00' });
ok('02.01. abends: nächste Öffnung Mo 04.01. 12:00', X.findNextOpening(am('2027-01-02', '21:00')), { offset: 2, dayIdx: 1, open: '12:00' });
ok('24.12. mittags nur Vorbestellung', X.getOrderingState(am('2026-12-24', '13:00')).mode, 'preorder');
ok('28.12. 13:00 nur Vorbestellung', X.getOrderingState(am('2026-12-28', '13:00')).mode, 'preorder');
const os = X.getOrderingState(am('2026-12-28', '17:00'));
ok('28.12. 17:00 Abholung und Lieferung', [os.mode, os.pickup, os.delivery, os.deliveryPreorder], ['open', true, true, false]);
ok('Liste ab 22.12.', X.sonderzeitenGruppen(am('2026-12-22', '18:00')).map((g) => [X.dateKey(g.von), X.dateKey(g.bis), g.zeit]), [
  ['2026-12-24', '2026-12-27', ''], ['2026-12-28', '2026-12-30', '16:00 – 20:30'],
  ['2026-12-31', '2027-01-01', ''], ['2027-01-02', '2027-01-02', '16:00 – 20:30']]);
ok('Liste am 25.12. beginnt heute', X.sonderzeitenGruppen(am('2026-12-25', '10:00')).map((g) => [X.dateKey(g.von), g.heute])[0], ['2026-12-25', true]);
ok('Liste ab 03.01. leer', X.sonderzeitenGruppen(am('2027-01-03', '10:00')).length, 0);

/* ---- Server ---- */
const ms = (tag, uhr) => am(tag, uhr).getTime();
ok('Vorbestellung 23.12. abends zählt am 28.12.', A.abholTagFuer({ isPreorder: true }, ms('2026-12-23', '21:00')), '2026-12-28');
ok('Vorbestellung 26.12. zählt am 28.12.', A.abholTagFuer({ isPreorder: true }, ms('2026-12-26', '12:00')), '2026-12-28');
ok('Vorbestellung 31.12. zählt am 02.01.', A.abholTagFuer({ isPreorder: true }, ms('2026-12-31', '12:00')), '2027-01-02');
ok('Server: 24.12. 13:00 zu, 28.12. 17:00 offen', [A.istGeoeffnet(ms('2026-12-24', '13:00')), A.istGeoeffnet(ms('2026-12-28', '17:00'))], [false, true]);
ok('Firmen-Mittag 23.12. 10:00 noch am selben Tag', F.mittagTermin(ms('2026-12-23', '10:00')).datum, '2026-12-23');
ok('Firmen-Mittag danach erst 04.01.', F.mittagTermin(ms('2026-12-23', '11:30')).datum, '2027-01-04');
const EchtesDate = Date;
const mitUhr = (zeit, fn) => {
  const fest = zeit;
  global.Date = class extends EchtesDate { constructor(...a) { super(...(a.length ? a : [fest])); } static now() { return fest; } };
  try { return fn(); } finally { global.Date = EchtesDate; }
};
const termin = (wd, zeit) => mitUhr(ms('2026-12-23', '18:00'), () => S.naechsterTermin(wd, zeit)).slice(0, 10);
ok('Dauerauftrag Do 12:30 springt auf 07.01.', termin(4, '12:30'), '2027-01-07');
ok('Dauerauftrag Mo 12:30 springt auf 04.01.', termin(1, '12:30'), '2027-01-04');
ok('Dauerauftrag Mo 17:00 bleibt am 28.12.', termin(1, '17:00'), '2026-12-28');

console.log(`\n${n - fehler} von ${n} bestanden`);
process.exit(fehler ? 1 : 0);
