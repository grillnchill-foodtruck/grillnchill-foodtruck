'use strict';
/**
 * lib/personal-liste.js
 * Personal des Dienstplans mit Version (Teil Personal, Spec im Office: docs/superpowers/specs/2026-11-29-personal-design.md,
 * Abschnitte 3 und 5). Blob-Store dienstplan, Schlüssel personal:
 *   Inhalt     [{ id, name, farbe, login? }]   login = Team-Zugang (Schlüssel u:<login> im Store team)
 *   Metadaten  { version }: Zahl, Start 0. Jedes Speichern zählt sie um 1 hoch.
 * Gemeinsam für dienstplan.js (Kubi im Dienstplan), office-personal.js (Kubi im Office) und office-meldungen.js (stündlicher Abgleich).
 *
 * Liste und Version stehen in einem Blob: Jedes Speichern ist ein einziger Schreibvorgang, wer liest, bekommt immer ein
 * zusammengehöriges Paar. Gespeichert wird nur mit der Version, die der Aufrufer geladen hat. listeSchreiben liest einmal,
 * vergleicht die Version und schreibt Liste und neue Version bedingt auf den ETag dieser Lesung (onlyIfMatch, gibt es den Blob
 * noch nicht: onlyIfNew). Von zwei Speichervorgängen auf demselben Stand kommt so genau einer durch, der andere bekommt
 * geaendert mit dem aktuellen Stand. Ohne ETag (lokaler Speicher) schreibt es ohne Bedingung, aber ebenso in einem Schritt. Fehlt
 * der ETag bei Netlify, steht das als Zeile im Log (siehe beiNetlify).
 * Altbestand ohne Metadaten hat Version 0. Den früheren Blob personal-version (nie live) liest und schreibt niemand mehr.
 */
const { anOffice } = require('./office-zeit');

const KEY = 'personal';
const NAME_MAX = 40;                         // wie NAME_MAX im Office (functions/_lib/personal-abgleich.js)
const FARBE = /^#[0-9A-Fa-f]{6}$/;           // wie FARBE im Office
const ID = /^[^\u0000-\u001f<>]{1,12}$/;     // wie personIdAus im Office (functions/_lib/stempel.js)
const MAX_PERSONEN = 30;

const clean = (x, n) => String(x == null ? '' : x).replace(/[<>]/g, '').trim().slice(0, n);
// Name wie sauber() im Office: NFC, Steuerzeichen werden Leerzeichen, dazu ohne < und >. Die Länge prüft pruefen().
const nameAus = (x) => String(x == null ? '' : x).normalize('NFC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[<>]/g, '').trim();
const versionAus = (x) => (Number.isInteger(x) && x >= 0 ? x : 0);
const liste = (x) => (Array.isArray(x) ? x : []);
// Nur Objekte: ein kaputter Eintrag (null, Zahl, Text, Liste) bringt die Aufrufer nicht aus dem Tritt (wie lesePersonal in zeit-dienst.js)
const nurObjekte = (x) => liste(x).filter((p) => p && typeof p === 'object' && !Array.isArray(p));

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

// Genau ein Lesevorgang: Liste, Version aus den Metadaten, ETag (lokal keiner) und ob es den Blob gibt
async function blobLesen(store) {
  const b = await store.getWithMetadata(KEY, { type: 'json' });
  return { personal: nurObjekte(b && b.data), version: versionAus(b && b.metadata && b.metadata.version), etag: (b && b.etag) || null, da: !!b };
}

async function listeLesen(store) {
  const { personal, version } = await blobLesen(store);
  return { personal, version };
}

// Schreiben nur, wenn sich seit dem Lesen nichts geändert hat (ETag). Ohne ETag (lokaler Speicher) ohne Bedingung.
const bedingung = (x) => (!x.da ? { onlyIfNew: true } : x.etag ? { onlyIfMatch: x.etag } : {});
// Läuft die Function bei Netlify? Die Functions laufen dort im Lambda-Kompatibilitätsmodus auf AWS Lambda, und Lambda setzt
// LAMBDA_TASK_ROOT immer (reservierte Variable, lib/pdf-schrift.js liest sie schon). NETLIFY_BLOBS_CONTEXT, das @netlify/blobs selbst
// liest, taugt nicht: Im Lambda-Kompatibilitätsmodus richtet Netlify es laut README von @netlify/blobs nicht ein. Unter netlify dev
// setzt lambda-local LAMBDA_TASK_ROOT ebenfalls, und der lokale Blob-Server liefert beim Lesen keinen ETag; netlify dev setzt dort
// NETLIFY_DEV, darum zählt es nicht. In den Tests und im E2E fehlt LAMBDA_TASK_ROOT.
const beiNetlify = () => !!process.env.LAMBDA_TASK_ROOT && !process.env.NETLIFY_DEV;

async function listeSchreiben(store, personal, erwarteteVersion) {
  const stand = await blobLesen(store);
  if (stand.version !== erwarteteVersion) return { ok: false, fehler: 'geaendert', personal: stand.personal, version: stand.version };
  const version = stand.version + 1;
  const b = bedingung(stand);
  // Live hat jeder Blob einen ETag. Fehlt er dort, schreibt der Code ohne Schutz gegen gleichzeitiges Speichern: das gehört ins Log.
  if (stand.da && !stand.etag && beiNetlify()) console.error('personal-liste: kein ETag, schreibe ohne Bedingung');
  // Liste und neue Version in einem Schreibvorgang
  const r = await store.setJSON(KEY, personal, { metadata: { version }, ...b });
  if (r && r.modified === false) return { ok: false, fehler: 'geaendert', ...(await listeLesen(store)) };
  // @netlify/blobs meldet bei bedingtem Schreiben jede Antwort außer 412 als geschrieben, auch einen Serverfehler. Bei Erfolg
  // kommt der neue ETag mit: fehlt er, ist nichts bestätigt. Die Aufrufer behandeln die Ausnahme wie jeden Blob-Fehler.
  if ((b.onlyIfMatch || b.onlyIfNew) && !(r && r.etag)) throw new Error('personal-liste: Speichern nicht bestätigt (kein ETag in der Antwort)');
  return { ok: true, version };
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
// Ohne zeitlimit gilt das von anOffice (8 Sekunden).
async function abgleichSenden(store, teamStore, { zeitlimit } = {}) {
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
  listeLesen, pruefen, listeSchreiben, fuerOffice, KEY,
  bereinigen, person, neueId, loginsLesen, mitRolle, abgleichSenden, NAME_MAX, FARBE, ID, MAX_PERSONEN,
};
