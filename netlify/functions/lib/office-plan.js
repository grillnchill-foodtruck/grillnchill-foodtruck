'use strict';
/**
 * lib/office-plan.js
 * Soll-Schichten aus dem Dienstplan ans GNC Office (Zeiterfassung 4b-1, Spec im Office: 2026-11-27-zeiterfassung-4b1-design.md,
 * Abschnitt 7): POST /api/zeit, aktion 'plan', signiert wie die Stempel (lib/office-zeit.js). Das Office ersetzt die ganze Woche.
 *
 * Nach dem Speichern im Dienstplan geht die Woche sofort raus. Ist das Office nicht erreichbar, merkt sich der Shop die Woche im
 * Blob-Store office-lauf (plan-offen:<montag>); der stündliche Lauf office-meldungen schickt offene Wochen nach (älteste zuerst)
 * und löscht den Vermerk bei Erfolg. Einmalig beim ersten Lauf: aktuelle Woche und die vier folgenden vormerken; der Vermerk
 * plan-start kommt, sobald eine Woche angekommen ist oder der Lauf ohne Office-weg durchlief (alle Wochen abgelehnt), sonst
 * merkt der nächste Lauf die Startwochen neu vor.
 * Beim Speichern im Dienstplan wartet Kubi höchstens SPEICHERN_MS (1,5 Sekunden) auf das Office, danach ist die Woche vorgemerkt.
 * Lehnt das Office eine Woche ab (4xx), hilft Wiederholen nicht: Vermerk weg, Grund ins Log. Ausnahme 400 aktion: Das Office
 * kennt plan noch nicht (Teil 4b-1 nicht ausgeliefert), die Woche bleibt für später.
 */
const { anOffice } = require('./office-zeit');
const { store } = require('./office-sammeln');
const D = require('./zeit-dienst');

const ZEIT = /^([01]\d|2[0-3]):[0-5]\d$/;
const START_WOCHEN = 5;
const MAX_NACHSENDEN = 6;
const ZEITLIMIT_MS = 4000;   // stündlicher Lauf: kürzer als beim Stempeln, der Lauf hat 30 Sekunden
const SPEICHERN_MS = 1500;   // Speichern im Dienstplan: Kubi wartet, danach vormerken (Kleinbefund 2 aus 4b-1)
const OFFEN = 'plan-offen:';

// Woche als Plan fürs Office: Schichten mit gültiger Zeit und bekannter Person, dazu genau diese Personen mit Namen
function planFuer(montag, personal, plan) {
  const je = new Map((personal || []).filter((p) => p && typeof p.id === 'string' && p.name).map((p) => [p.id, p]));
  const tage = new Set(Array.from({ length: 7 }, (_, i) => D.plusTage(montag, i)));
  const schichten = [];
  for (const [tag, liste] of Object.entries((plan && plan.schichten) || {})) {
    if (!tage.has(tag) || !Array.isArray(liste)) continue;
    for (const s of liste) {
      // nur Text: ein Array wie ['12:00'] bestünde den Vergleich (String-Umwandlung)
      if (s && je.has(s.pid) && typeof s.von === 'string' && typeof s.bis === 'string' && ZEIT.test(s.von) && ZEIT.test(s.bis)) schichten.push({ person_id: s.pid, tag, von: s.von, bis: s.bis });
    }
  }
  const ids = [...new Set(schichten.map((s) => s.person_id))];
  return { montag, personen: ids.map((id) => ({ id, name: je.get(id).name })), schichten };
}

// Ergebnis 'gesendet', 'spaeter' (Office weg, nochmal versuchen) oder 'abgelehnt' (4xx, nicht wiederholen)
async function senden(montag, { personal, plan, zeitlimit = ZEITLIMIT_MS } = {}) {
  const p = personal || await D.lesePersonal();
  const w = plan || await D.lesePlan(montag);
  const r = await anOffice({ aktion: 'plan', ...planFuer(montag, p, w) }, { zeitlimit });
  if (r.status === 200) return 'gesendet';
  if (r.status >= 500) return 'spaeter';
  if (r.status === 400 && r.daten && r.daten.fehler === 'aktion') {
    console.error('office-plan: Office kennt die Aktion plan noch nicht, Woche ' + montag + ' bleibt vorgemerkt');
    return 'spaeter';
  }
  console.error('office-plan: Office lehnt die Woche ' + montag + ' ab', r.daten && r.daten.fehler);
  return 'abgelehnt';
}

// Nach dem Speichern im Dienstplan. Ergebnis 'gesendet', 'vorgemerkt' oder 'abgelehnt'.
async function nachSpeichern(montag, { personal, plan }) {
  const ls = store('office-lauf');
  let e;
  try { e = await senden(montag, { personal, plan, zeitlimit: SPEICHERN_MS }); } catch (err) { e = 'spaeter'; }
  if (e === 'spaeter') { await ls.setJSON(OFFEN + montag, { am: new Date().toISOString() }); return 'vorgemerkt'; }
  await ls.delete(OFFEN + montag);   // ein alter Vermerk dieser Woche ist erledigt
  return e;
}

// Stündlich aus office-meldungen. Bis ein Startlauf durchkommt, die Startwochen vormerken, dann offene Wochen senden,
// bis das Office weg ist.
async function nachsenden({ heute = D.berlinTag(Date.now()) } = {}) {
  const ls = store('office-lauf');
  const start = !(await ls.get('plan-start'));
  if (start) {
    const m = D.montagVon(heute);
    const am = new Date().toISOString();
    for (let i = 0; i < START_WOCHEN; i++) await ls.setJSON(OFFEN + D.plusTage(m, 7 * i), { am, start: true });
  }
  const offen = (await ls.list({ prefix: OFFEN })).blobs.map((b) => b.key.slice(OFFEN.length)).filter(D.istMontag).sort().slice(0, MAX_NACHSENDEN);
  if (!offen.length) return { gesendet: 0, offen: 0 };
  const personal = await D.lesePersonal();
  let gesendet = 0, erledigt = 0, weg = false;
  for (const montag of offen) {
    const e = await senden(montag, { personal });
    if (e === 'spaeter') { weg = true; break; }   // Office weg: die übrigen Wochen bleiben für die nächste Stunde
    await ls.delete(OFFEN + montag);
    erledigt++;
    if (e === 'gesendet') gesendet++;
  }
  // Startlauf erledigt, wenn eine Woche ankam oder das Office jede Woche beantwortet hat (auch nur mit Ablehnungen)
  if (start && (gesendet || !weg)) await ls.setJSON('plan-start', { am: new Date().toISOString() });
  return { gesendet, offen: offen.length - erledigt };
}

module.exports = { planFuer, senden, nachSpeichern, nachsenden, ZEITLIMIT_MS, SPEICHERN_MS };
