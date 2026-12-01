/**
 * dienstplan.js
 * ----------------------------------------------------------------------------
 * Personalplanung fuer den Truck (Seite /dienstplan).
 *
 *   POST { password, action, ... }
 *     'lesen'     { woche }             → { personal, schichten, rolle, logins?, version?, kosten? }
 *                 jede Team-Rolle: das Personal darf den Plan mit dem eigenen
 *                 Team-Passwort ansehen. Nur Admins bekommen login je Person,
 *                 die Liste der Team-Zugänge (logins: [{ login, name }]), die
 *                 Version der Liste und kosten: die Antwort der Office-Aktion
 *                 kosten für die Woche und den Login des Admins (Teil Personal),
 *                 wenn das Office binnen 1,5 Sekunden antwortet. Sonst fehlt
 *                 kosten. Hat der Inhaber den Login im Office nicht freigegeben,
 *                 ist kosten { montag, gesperrt: true, ok: true } ohne Löhne.
 *     'personal'  { personal: [...], version } → { ok, personal, version }
 *                 Mitarbeiterliste speichern (nur Admin). version ist die beim
 *                 Lesen geladene: fehlt sie 400 version, ist sie veraltet
 *                 409 geaendert mit { personal, version }. Sonst 400 name |
 *                 farbe | login_unbekannt | login_doppelt (lib/personal-liste.js).
 *                 Danach geht die Liste ans Office (Aktion personal, höchstens
 *                 1,5 Sekunden, Fehler nur ins Log; office-meldungen holt es nach).
 *     'speichern' { woche, schichten }  → ganze Woche speichern (nur Admin), → { ok, office }
 *                 Danach geht die Woche als Soll ans GNC Office (lib/office-plan.js, Zeiterfassung 4b-1):
 *                 office 'gesendet', 'vorgemerkt' (Office weg, der stündliche Lauf schickt nach) oder 'abgelehnt'.
 *
 * Datenmodell (Blobs-Store 'dienstplan'):
 *   'personal'        → [{ id, name, farbe, login? }], Metadaten { version }
 *                       login: Team-Zugang (Schlüssel u:<login> im Store team), mit dem
 *                       die Person am Handy stempelt (zeit.js). Höchstens eine Person je Login.
 *                       version: Zahl, jedes Speichern zählt sie hoch. Liste und Version
 *                       gehen in einem Schreibvorgang hinein (lib/personal-liste.js).
 *   'w:<montag>'      → { schichten: { '<YYYY-MM-DD>': [{ pid, von, bis, notiz }] } }
 * Der Schluessel ist der Montag der Woche (YYYY-MM-DD) – einfach, sortierbar,
 * und "Vorwoche uebernehmen" ist ein einziger get/set.
 *
 * Auth wie ueberall: Anmeldebremse + Sitzungs-Token-Aufloesung + authRole.
 * ----------------------------------------------------------------------------
 */

const { getStore } = require('@netlify/blobs');
const { pruefeSperre, meldeErgebnis } = require('./lib/auth-guard');
const { passwortAusSitzung } = require('./lib/admin-sitzung');
const { mitglied } = require('./lib/team-passwort');
const officePlan = require('./lib/office-plan');
const { anOffice } = require('./lib/office-zeit');
const PL = require('./lib/personal-liste');

// Kubi wartet höchstens 1,5 Sekunden aufs Office: Liste nach dem Speichern, Kosten beim Lesen (Teil Personal)
const OFFICE_MS = 1500;
// Der Zugang mit dem gemeinsamen Admin-Passwort hat keinen Team-Login. Die Kosten fragt er beim Office mit diesem festen Login an, den
// der Inhaber dort als „Zugang mit dem Admin-Passwort“ freigeben kann. Ein echter Team-Login ist slug(Name) aus team.js (nur a bis z,
// Ziffern, äöüß und Bindestrich) und enthält nie einen Unterstrich, kann also nie so heißen.
const ADMIN_PASSWORT_LOGIN = '_admin-passwort';
const HINWEIS = {
  version: 'Die Seite ist nicht mehr aktuell. Lade sie neu.',
  geaendert: 'Inzwischen geändert, bitte noch einmal.',
  name: 'Jede Person braucht einen Namen mit höchstens 40 Zeichen.',
  farbe: 'Die Farbe muss im Format #RRGGBB sein.',
  login_doppelt: 'Ein Team-Login gehört zu höchstens einer Person.',
  login_unbekannt: 'Diesen Team-Login gibt es nicht mehr. Lade die Seite neu.',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
const json = (statusCode, data) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', ...CORS },
  body: JSON.stringify(data),
});

function store(name) {
  const opts = { name, consistency: 'strong' };
  if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
    opts.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
    opts.token = process.env.NETLIFY_BLOBS_TOKEN;
  }
  return getStore(opts);
}

async function authRole(pw) {
  if (!pw) return null;
  const admin = process.env.ADMIN_PASSWORD || '';
  if (admin && pw === admin) return { role: 'admin', name: 'Kubi', login: ADMIN_PASSWORT_LOGIN };
  try {
    const t = store('team');
    const { blobs } = await t.list({ prefix: 'u:' });
    const { key, u } = (await mitglied(t, pw, blobs)) || {};
    if (u) return { role: u.role === 'admin' ? 'admin' : 'staff', name: u.name || key.slice(2), login: key.slice(2) };
  } catch (e) {}
  return null;
}

/* Wochen-Schluessel absichern: nur ein Montag im ISO-Format kommt durch. */
function montagKey(w) {
  const s = String(w || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T12:00:00Z');
  if (isNaN(d)) return null;
  if (d.getUTCDay() !== 1) return null;   // 1 = Montag
  return s;
}

const clean = (x, n) => String(x == null ? '' : x).replace(/[<>]/g, '').trim().slice(0, n);

/* Team-Zugänge aus dem Store team (Schlüssel u:<login>), für die Zuordnung im Dienstplan */
async function teamLogins() {
  return (await PL.loginsLesen(store('team'))).map(({ login, name }) => ({ login, name }));
}

/* Kosten der Woche vom Office (nur Admin, login ist der angemeldete). null, wenn das Office nicht binnen 1,5 Sekunden antwortet oder
   ablehnt. Ist der Login nicht freigegeben, antwortet das Office mit gesperrt ohne Löhne; das geht so an die Seite. */
async function kostenHolen(woche, login) {
  try {
    const r = await anOffice({ aktion: 'kosten', montag: woche, login }, { zeitlimit: OFFICE_MS });
    if (r.status === 200 && r.daten && typeof r.daten === 'object') return r.daten;
    console.error('dienstplan: Kosten vom Office', r.status, r.daten && (r.daten.grund || r.daten.fehler));
  } catch (e) {
    console.error('dienstplan: Kosten vom Office', e && e.message);
  }
  return null;
}
// Mitarbeiter sehen den Plan, aber nicht, welcher Zugang zu wem gehört
const ohneLogin = (personal) => personal.map(({ login, ...p }) => p);

function bereinigeSchichten(roh) {
  const aus = {};
  if (!roh || typeof roh !== 'object') return aus;
  for (const [tag, liste] of Object.entries(roh)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tag)) continue;
    if (!Array.isArray(liste)) continue;
    aus[tag] = liste.slice(0, 20).map((s) => ({
      pid: clean(s.pid, 12),
      von: /^\d{2}:\d{2}$/.test(String(s.von || '')) ? s.von : '12:00',
      bis: /^\d{2}:\d{2}$/.test(String(s.bis || '')) ? s.bis : '20:30',
      notiz: clean(s.notiz, 80),
    })).filter((s) => s.pid);
  }
  return aus;
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'method_not_allowed' });

  let input = {};
  try { input = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'invalid_json' }); }

  const gesperrt = await pruefeSperre(event);
  if (gesperrt) return gesperrt;
  const who = await authRole(await passwortAusSitzung(input.password));
  await meldeErgebnis(event, !!who);
  if (!who) return json(401, { error: 'unauthorized' });

  const s = store('dienstplan');

  if (input.action === 'lesen') {
    const woche = montagKey(input.woche);
    if (!woche) return json(400, { error: 'bad_week', hint: 'woche muss ein Montag im Format JJJJ-MM-TT sein' });
    const { personal, version } = await PL.listeLesen(s);
    const plan = (await s.get('w:' + woche, { type: 'json' })) || { schichten: {} };
    if (who.role !== 'admin') return json(200, { ok: true, rolle: who.role, name: who.name, personal: ohneLogin(personal), schichten: plan.schichten || {} });
    const [logins, kosten] = await Promise.all([teamLogins(), kostenHolen(woche, who.login)]);
    return json(200, { ok: true, rolle: who.role, name: who.name, personal, schichten: plan.schichten || {}, logins, version, ...(kosten ? { kosten } : {}) });
  }

  // Ab hier: nur der Chef plant
  if (who.role !== 'admin') return json(403, { error: 'forbidden', hint: 'Nur Admins dürfen den Plan ändern' });

  if (input.action === 'personal') {
    if (!Number.isInteger(input.version) || input.version < 0) return json(400, { error: 'version', hint: HINWEIS.version });
    const personal = PL.bereinigen(input.personal);
    const f = PL.pruefen(personal, await teamLogins());
    if (f) return json(400, { error: f, hint: HINWEIS[f] });
    const r = await PL.listeSchreiben(s, personal, input.version);
    if (!r.ok) return json(409, { error: 'geaendert', hint: HINWEIS.geaendert, personal: r.personal, version: r.version });
    // Liste ans Office (Teil Personal). Gespeichert ist sie schon: scheitert es, holt der stündliche Lauf es nach.
    await PL.abgleichSenden(s, store('team'), { zeitlimit: OFFICE_MS });
    return json(200, { ok: true, personal, version: r.version });
  }

  if (input.action === 'speichern') {
    const woche = montagKey(input.woche);
    if (!woche) return json(400, { error: 'bad_week' });
    const schichten = bereinigeSchichten(input.schichten);
    const plan = { schichten, stand: new Date().toISOString() };
    await s.setJSON('w:' + woche, plan);
    // Soll ans Office. Gespeichert ist der Plan schon: ein Fehler hier kostet Kubi nichts, der Lauf schickt die Woche nach.
    let office = 'vorgemerkt';
    try { office = await officePlan.nachSpeichern(woche, { personal: (await s.get('personal', { type: 'json' })) || [], plan }); }
    catch (e) { console.error('dienstplan: Soll ans Office', e && e.message); }
    return json(200, { ok: true, office });
  }

  return json(400, { error: 'unknown_action' });
};
