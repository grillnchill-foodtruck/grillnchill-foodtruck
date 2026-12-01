'use strict';
/**
 * lib/personal-liste.js
 * Personal des Dienstplans mit Version (Teil Personal, Spec im Office: docs/superpowers/specs/2026-11-29-personal-design.md,
 * Abschnitte 3 und 5). Blob-Store dienstplan:
 *   personal          [{ id, name, farbe, login? }]   login = Team-Zugang (Schlüssel u:<login> im Store team)
 *   personal-version  Zahl, Start 0. Jedes Speichern zählt sie um 1 hoch.
 * Gemeinsam für dienstplan.js (Kubi im Dienstplan) und office-personal.js (Kubi im Office).
 *
 * Gespeichert wird nur mit der Version, die der Aufrufer geladen hat. Erst zählt listeSchreiben die Version hoch, bedingt
 * über den ETag (onlyIfMatch, beim ersten Mal onlyIfNew), dann schreibt es die Liste mit dem ETag, den sie beim Lesen hatte.
 * Von zwei gleichzeitigen Speichervorgängen kommt so genau einer durch, der andere bekommt geaendert mit der aktuellen Liste.
 * Bricht ein Lauf zwischen den beiden Schreibvorgängen ab, ist nur die Version weiter: harmlos, die Liste bleibt gültig.
 */
const { anOffice } = require('./office-zeit');

const KEY = 'personal';
const VERSION_KEY = 'personal-version';
const NAME_MAX = 40;                         // wie NAME_MAX im Office (functions/_lib/personal-abgleich.js)
const FARBE = /^#[0-9A-Fa-f]{6}$/;           // wie FARBE im Office
const ID = /^[^\u0000-\u001f<>]{1,12}$/;     // wie personIdAus im Office (functions/_lib/stempel.js)
const MAX_PERSONEN = 30;

const clean = (x, n) => String(x == null ? '' : x).replace(/[<>]/g, '').trim().slice(0, n);
// Name wie sauber() im Office: NFC, Steuerzeichen werden Leerzeichen, dazu ohne < und >. Die Länge prüft pruefen().
const nameAus = (x) => String(x == null ? '' : x).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[<>]/g, '').trim();
const versionAus = (x) => (Number.isInteger(x) && x >= 0 ? x : 0);
const liste = (x) => (Array.isArray(x) ? x : []);

// Neue id wie bisher im Dienstplan (6 Zeichen), nie eine schon vergebene
function neueId(vergeben) {
  let id = '';
  while (!id || vergeben.has(id)) id = Math.random().toString(36).slice(2, 8);
  return id;
}

// Eine Person aus einer Eingabe: Texte bereinigt, sonst nichts ergänzt. Ob alles stimmt, sagt pruefen().
function person(p, id) {
  const x = { id, name: nameAus(p.name), farbe: String(p.farbe == null ? '' : p.farbe).trim() };
  const login = clean(p.login, 30);
  if (login) x.login = login;
  return x;
}

// Ganze Liste aus dem Dienstplan: höchstens 30 Personen, gültige ids bleiben, fehlende oder doppelte bekommen eine neue
function bereinigen(roh) {
  const eingabe = liste(roh).slice(0, MAX_PERSONEN).filter((p) => p && typeof p === 'object');
  const vergeben = new Set(eingabe.map((p) => p.id).filter((id) => typeof id === 'string' && ID.test(id)));
  const gesehen = new Set();
  return eingabe.map((p) => {
    const id = typeof p.id === 'string' && ID.test(p.id) && !gesehen.has(p.id) ? p.id : neueId(vergeben);
    gesehen.add(id);
    vergeben.add(id);
    return person(p, id);
  });
}

// → null oder der Fehlercode. logins: vorhandene Team-Zugänge als [{ login }] oder ['login'].
function pruefen(personal, logins) {
  for (const p of personal) {
    if (!p.name || p.name.length > NAME_MAX) return 'name';
    if (!FARBE.test(p.farbe)) return 'farbe';
  }
  const vergeben = personal.map((p) => p.login).filter(Boolean);
  if (new Set(vergeben).size !== vergeben.length) return 'login_doppelt';
  const da = new Set(liste(logins).map((l) => (typeof l === 'string' ? l : l && l.login)));
  if (vergeben.some((l) => !da.has(l))) return 'login_unbekannt';
  return null;
}

async function listeLesen(store) {
  const [personal, version] = await Promise.all([store.get(KEY, { type: 'json' }), store.get(VERSION_KEY, { type: 'json' })]);
  return { personal: liste(personal), version: versionAus(version) };
}

// Schreiben nur, wenn sich seit dem Lesen nichts geändert hat (ETag). Ohne ETag (lokal) ohne Bedingung.
const bedingung = (x) => (!x ? { onlyIfNew: true } : x.etag ? { onlyIfMatch: x.etag } : {});

async function listeSchreiben(store, personal, erwarteteVersion) {
  const [v, l] = await Promise.all([store.getWithMetadata(VERSION_KEY, { type: 'json' }), store.getWithMetadata(KEY, { type: 'json' })]);
  const version = versionAus(v && v.data);
  if (version !== erwarteteVersion) return { ok: false, fehler: 'geaendert', personal: liste(l && l.data), version };
  const geaendert = async () => ({ ok: false, fehler: 'geaendert', ...(await listeLesen(store)) });
  // Erst die Version: Von zwei gleichzeitigen Speichervorgängen kommt hier nur einer weiter
  const rv = await store.setJSON(VERSION_KEY, version + 1, bedingung(v));
  if (rv && rv.modified === false) return geaendert();
  const rl = await store.setJSON(KEY, personal, bedingung(l));
  if (rl && rl.modified === false) return geaendert();
  return { ok: true, version: version + 1 };
}

// Team-Zugänge mit Rolle (admin oder staff), nach Namen sortiert
async function loginsLesen(teamStore) {
  const { blobs } = await teamStore.list({ prefix: 'u:' });
  const zugaenge = await Promise.all(blobs.map(async (b) => ({ key: b.key, u: await teamStore.get(b.key, { type: 'json' }) })));
  return zugaenge.filter((x) => x.u).map((x) => ({ login: x.key.slice(2), name: x.u.name || x.key.slice(2), rolle: x.u.role === 'admin' ? 'admin' : 'staff' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

// Liste im Format der Office-Aktion personal: login und rolle null, wenn es keine gibt (auch bei einem gelöschten Zugang)
function mitRolle(personal, logins) {
  const rolle = new Map(logins.map((l) => [l.login, l.rolle]));
  return personal.map((p) => ({ id: p.id, name: p.name, farbe: p.farbe, login: p.login || null, rolle: (p.login && rolle.get(p.login)) || null }));
}

async function fuerOffice(store, teamStore) {
  const [{ personal, version }, logins] = await Promise.all([listeLesen(store), loginsLesen(teamStore)]);
  return { version, personen: mitRolle(personal, logins) };
}

// Liste ans Office (Aktion personal). Ergebnis ist der Status der Antwort (0 bei einer Ausnahme); Fehler nur ins Log.
async function abgleichSenden(store, teamStore, { zeitlimit }) {
  try {
    const r = await anOffice({ aktion: 'personal', ...(await fuerOffice(store, teamStore)) }, { zeitlimit });
    if (r.status !== 200) console.error('personal-liste: Office nimmt die Liste nicht an', r.status, r.daten && (r.daten.grund || r.daten.fehler));
    return r.status;
  } catch (e) {
    console.error('personal-liste: Liste ans Office', e && e.message);
    return 0;
  }
}

module.exports = {
  listeLesen, pruefen, listeSchreiben, fuerOffice, KEY, VERSION_KEY,
  bereinigen, person, neueId, loginsLesen, mitRolle, abgleichSenden, NAME_MAX, FARBE, ID, MAX_PERSONEN,
};
