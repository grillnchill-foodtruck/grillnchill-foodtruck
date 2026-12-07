/**
 * werkzeug/idempotenz-test.js – prüft lib/idempotenz.js ohne Netlify
 *   node werkzeug/idempotenz-test.js
 * Ersetzt @netlify/blobs durch einen Speicher im Arbeitsspeicher mit ETag,
 * onlyIfNew und onlyIfMatch wie @netlify/blobs v10. Für die Gleichzeitigkeit
 * lässt sich eine Latenz je Zugriff einschalten.
 */
const path = require('path');
const crypto = require('crypto');
const daten = new Map();    // Schlüssel -> JSON-Text
const etags = new Map();    // Schlüssel -> ETag
let etagZ = 0;
let latenzMs = 0;           // > 0: jeder Zugriff wartet so lange
let ohneMetadaten = false;  // Speicher ohne getWithMetadata
let schreibfehler = false;  // bedingtes Schreiben wirft
let vorSchreiben = null;    // einmalig: läuft vor dem nächsten Schreibzugriff
const warte = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
const ablegen = (k, v) => { daten.set(k, JSON.stringify(v)); const etag = '"e' + (++etagZ) + '"'; etags.set(k, etag); return etag; };
const blobsPfad = require.resolve('@netlify/blobs', { paths: [path.join(__dirname, '..', 'netlify', 'functions')] });
require.cache[blobsPfad] = {
  id: blobsPfad, filename: blobsPfad, loaded: true,
  exports: {
    getStore: () => {
      const s = {
        get: async (k) => { await warte(latenzMs); return daten.has(k) ? JSON.parse(daten.get(k)) : null; },
        setJSON: async (k, v, o) => {
          await warte(latenzMs);
          if (vorSchreiben) { const f = vorSchreiben; vorSchreiben = null; f(k); }
          if (schreibfehler && o && (o.onlyIfNew || o.onlyIfMatch)) throw new Error('Speicher gestört');
          if (o && o.onlyIfNew && daten.has(k)) return { modified: false };
          if (o && o.onlyIfMatch && etags.get(k) !== o.onlyIfMatch) return { modified: false };
          return { modified: true, etag: ablegen(k, v) };
        },
        delete: async (k) => { await warte(latenzMs); daten.delete(k); etags.delete(k); },
        list: async () => ({ blobs: [...daten.keys()].map((key) => ({ key })) }),
      };
      if (!ohneMetadaten) {
        s.getWithMetadata = async (k) => {
          await warte(latenzMs);
          return daten.has(k) ? { data: JSON.parse(daten.get(k)), etag: etags.get(k), metadata: {} } : null;
        };
      }
      return s;
    },
  },
};
const sha = (x) => crypto.createHash('sha256').update(String(x), 'utf8').digest('hex');
const { mitIdempotenz, idempotenzAufraeumen } = require('../netlify/functions/lib/idempotenz');

let fehler = 0, n = 0;
const ok = (name, b) => { n++; console.log((b ? '✅ ' : '❌ ') + name); if (!b) fehler++; };

(async () => {
  let aufrufe = 0;
  const handler = async (event) => {
    aufrufe++;
    const b = JSON.parse(event.body || '{}');
    if (b.kaputt) return { statusCode: 502, body: '{"error":"x"}' };
    if (b.warte) await new Promise((r) => setTimeout(r, 50));
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checkoutId: 'c' + aufrufe }) };
  };
  const h = mitIdempotenz(handler, { bereich: 'test' });
  const anfrage = (key, body) => ({ httpMethod: 'POST', headers: key ? { 'idempotency-key': key } : {}, body: JSON.stringify(body) });
  const KEY = 'a1b2c3d4-e5f6-4711-8000-000000000001';

  const r1 = await h(anfrage(KEY, { betrag: 20 }));
  const r2 = await h(anfrage(KEY, { betrag: 20 }));
  ok('erste Anfrage läuft', aufrufe === 1 && JSON.parse(r1.body).checkoutId === 'c1');
  ok('zweite Anfrage bekommt dieselbe Antwort', r2.body === r1.body && r2.headers['Idempotent-Replayed'] === 'true' && aufrufe === 1);

  const r3 = await h(anfrage(KEY, { betrag: 99 }));
  ok('gleicher Schlüssel, anderer Inhalt → 422', r3.statusCode === 422 && aufrufe === 1);

  const ohne1 = await h(anfrage('', { betrag: 20 })), ohne2 = await h(anfrage('', { betrag: 20 }));
  ok('ohne Schlüssel läuft jede Anfrage', aufrufe === 3 && ohne1.body !== ohne2.body);

  const KEY2 = 'a1b2c3d4-e5f6-4711-8000-000000000002';
  const p1 = h(anfrage(KEY2, { warte: true }));
  await new Promise((r) => setTimeout(r, 5));
  const p2 = await h(anfrage(KEY2, { warte: true }));
  const e1 = await p1;
  ok('parallele Anfrage → 409 mit Retry-After', p2.statusCode === 409 && p2.headers['Retry-After'] === '1' && e1.statusCode === 200);

  const KEY3 = 'a1b2c3d4-e5f6-4711-8000-000000000003';
  const k1 = await h(anfrage(KEY3, { kaputt: true }));
  const vor = aufrufe;
  await h(anfrage(KEY3, { kaputt: true }));
  ok('5xx wird nicht gemerkt, zweiter Versuch läuft echt', k1.statusCode === 502 && aufrufe === vor + 1);

  const hf = mitIdempotenz(handler, { bereich: 'fp', fingerabdruck: (body) => { const o = JSON.parse(body); delete o.turnstileToken; return JSON.stringify(o); } });
  const KEY4 = 'a1b2c3d4-e5f6-4711-8000-000000000004';
  const f1 = await hf(anfrage(KEY4, { anfrage: 'x', turnstileToken: 'eins' }));
  const f2 = await hf(anfrage(KEY4, { anfrage: 'x', turnstileToken: 'zwei' }));
  ok('Fingerabdruck ohne Turnstile-Token: neuer Versuch = Wiederholung', f2.body === f1.body && f2.headers['Idempotent-Replayed'] === 'true');

  const kurz = await h(anfrage('zu-kurz', { betrag: 1 }));
  ok('ungültiger Schlüssel → 400', kurz.statusCode === 400);

  const get = await h({ httpMethod: 'GET', headers: { 'idempotency-key': KEY }, body: '' });
  ok('GET läuft unverändert durch', get.statusCode === 200);

  /* Laufmarke bedingt setzen (D6) ------------------------------------------ */
  // Gleichzeitig, mit Speicher-Latenz: beide lesen „nichts“, nur einer darf schreiben
  latenzMs = 15;
  const KEY5 = 'a1b2c3d4-e5f6-4711-8000-000000000005';
  let vor5 = aufrufe;
  const g5 = await Promise.all([h(anfrage(KEY5, { warte: true })), h(anfrage(KEY5, { warte: true }))]);
  ok('gleichzeitig mit Speicher-Latenz: Handler läuft einmal, die andere bekommt 409',
    aufrufe === vor5 + 1 && g5.map((r) => r.statusCode).sort().join('/') === '200/409');

  // Veraltete Laufmarke (älter als 60 s): wird per ETag übernommen
  const marke = (key, body, alter) => ablegen('test/' + sha(key), { status: 'laeuft', t: Date.now() - alter, inhalt: sha(JSON.stringify(body)) });
  const KEY6 = 'a1b2c3d4-e5f6-4711-8000-000000000006';
  marke(KEY6, { betrag: 6 }, 61000);
  vor5 = aufrufe;
  const r6 = await h(anfrage(KEY6, { betrag: 6 }));
  ok('veraltete Laufmarke wird übernommen, Handler läuft', r6.statusCode === 200 && aufrufe === vor5 + 1
    && JSON.parse(daten.get('test/' + sha(KEY6))).status === 'fertig');

  const KEY7 = 'a1b2c3d4-e5f6-4711-8000-000000000007';
  marke(KEY7, { warte: true }, 61000);
  vor5 = aufrufe;
  const g7 = await Promise.all([h(anfrage(KEY7, { warte: true })), h(anfrage(KEY7, { warte: true }))]);
  ok('zwei gleichzeitige gegen eine veraltete Laufmarke: nur einer übernimmt',
    aufrufe === vor5 + 1 && g7.map((r) => r.statusCode).sort().join('/') === '200/409');
  latenzMs = 0;

  // Rennen verloren, der andere ist schon fertig: dessen Antwort wiedergeben
  const KEY8 = 'a1b2c3d4-e5f6-4711-8000-000000000008';
  vorSchreiben = (k) => ablegen(k, { status: 'fertig', t: Date.now(), inhalt: sha(JSON.stringify({ betrag: 8 })),
    antwort: { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: '{"checkoutId":"anderer"}' } });
  vor5 = aufrufe;
  const r8 = await h(anfrage(KEY8, { betrag: 8 }));
  ok('Rennen verloren, anderer schon fertig: gespeicherte Antwort, Handler läuft nicht',
    aufrufe === vor5 && r8.statusCode === 200 && r8.body === '{"checkoutId":"anderer"}' && r8.headers['Idempotent-Replayed'] === 'true');

  // Rennen verloren, der andere läuft noch: 409
  const KEY9 = 'a1b2c3d4-e5f6-4711-8000-000000000009';
  vorSchreiben = (k) => ablegen(k, { status: 'laeuft', t: Date.now(), inhalt: sha(JSON.stringify({ betrag: 9 })) });
  vor5 = aufrufe;
  const r9 = await h(anfrage(KEY9, { betrag: 9 }));
  ok('Rennen verloren, anderer läuft noch: 409 mit Retry-After', aufrufe === vor5 && r9.statusCode === 409 && r9.headers['Retry-After'] === '1');

  // Speicher ohne getWithMetadata: veraltete Marke unbedingt überschreiben wie früher
  ohneMetadaten = true;
  const KEY10 = 'a1b2c3d4-e5f6-4711-8000-000000000010';
  marke(KEY10, { betrag: 10 }, 61000);
  vor5 = aufrufe;
  const r10 = await h(anfrage(KEY10, { betrag: 10 }));
  ok('ohne getWithMetadata: veraltete Laufmarke wird überschrieben, Handler läuft', r10.statusCode === 200 && aufrufe === vor5 + 1);
  ohneMetadaten = false;

  // Bedingtes Schreiben wirft: lieber ausführen als blockieren
  schreibfehler = true;
  const KEY11 = 'a1b2c3d4-e5f6-4711-8000-000000000011';
  vor5 = aufrufe;
  const r11 = await h(anfrage(KEY11, { betrag: 11 }));
  schreibfehler = false;
  ok('Speicher wirft beim bedingten Schreiben: Handler läuft trotzdem', r11.statusCode === 200 && aufrufe === vor5 + 1);

  for (const [k, v] of daten) { const e = JSON.parse(v); e.t = Date.now() - 25 * 3600 * 1000; daten.set(k, JSON.stringify(e)); }
  const weg = await idempotenzAufraeumen();
  ok('Aufräumen löscht Einträge älter als 24 h', weg > 0 && daten.size === 0);

  console.log(`\n${n - fehler} von ${n} grün`);
  process.exit(fehler ? 1 : 0);
})();
