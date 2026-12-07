/**
 * backup-weekly.js
 * ----------------------------------------------------------------------------
 * Wöchentliche Datensicherung. Geplant über netlify.toml (montags 03:15 UTC).
 *
 * Liest alle Blob-Speicher aus, packt sie als ZIP und legt das Archiv im
 * Speicher "backups" ab (bak:<Stand> plus kopf:<Stand> für die Liste im
 * Admin-Tool).
 *
 * JE TAG HÖCHSTENS EINE SICHERUNG: Netlify wiederholt eine geplante Function
 * bis zu zweimal, wenn ein Aufruf aus seiner Sicht scheitert oder zu lange
 * braucht (hier vermutlich die Laufzeit von rund 15 Sekunden, als alle
 * Einträge noch einzeln nacheinander gelesen wurden). Bis Dezember 2026
 * lagen deshalb je Montag zwei bis drei Stände im Abstand von rund 15
 * Sekunden im Speicher, und die 8 Plätze reichten nur drei Wochen zurück.
 * Darum liest lib/sicherung.js jetzt in Wellen, und jeder Lauf setzt vor dem
 * Sammeln die Marke lauf:<Tag> (UTC) mit onlyIfNew:
 *   - Gelingt das, sichert dieser Lauf und setzt die Marke am Ende auf
 *     "fertig".
 *   - Gibt es die Marke schon, endet der Lauf sofort mit Erfolg und ohne
 *     Telegram-Meldung.
 *   - Scheitert ein Lauf mit Fehler, löscht er seine Marke wieder und
 *     antwortet mit 500. So darf Netlifys Wiederholung (oder "Run now")
 *     am selben Tag noch sichern.
 *   - Bleibt die Marke auf "läuft" stehen, weil ein Lauf hart abgebrochen
 *     wurde, übernimmt ein späterer Lauf sie nach UEBERNAHME_MS. Der nächste
 *     erfolgreiche Lauf meldet so einen Abbruch zusätzlich per Telegram.
 *
 * AUFBEWAHRUNG nach Tagen, nicht nach Einträgen: behalten wird je Kalendertag
 * nur der neueste Stand, und zwar von den AUFBEWAHREN jüngsten Tagen. Ältere
 * Tage, weitere Stände desselben Tages, Archive ohne Kopf und alte Marken
 * räumt jeder erfolgreiche Lauf weg.
 *
 * Bewusst NICHT per Mail verschickt: das Archiv enthält Namen, Anschriften,
 * Telefonnummern und die Passwort-Hashes der Team-Zugänge. So etwas gehört
 * nicht in ein Postfach. Der Inhaber bekommt nur eine kurze Meldung, dass die
 * Sicherung durchlief; heruntergeladen wird sie im Admin-Tool.
 * ----------------------------------------------------------------------------
 */

const { sammle, baueArchiv, store } = require('./lib/sicherung');

/* Acht Tage mit Sicherung, also bei einem Lauf pro Woche acht Wochen Vorlauf:
   lange genug, um ein Versehen zu bemerken, das erst nach ein paar Wochen
   auffällt, und klein genug, dass der Speicher nicht unbemerkt zuläuft. */
const AUFBEWAHREN = 8;

/* Eine geplante Function darf bei Netlify höchstens 30 Sekunden laufen. Eine
   Marke, die nach 10 Minuten noch auf "läuft" steht, gehört also zu einem
   abgebrochenen Lauf und darf übernommen werden. */
const UEBERNAHME_MS = 10 * 60 * 1000;

const tagVon = (iso) => String(iso).slice(0, 10);

async function melde(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  try {
    await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML' }),
    });
  } catch (e) { /* eine ausgefallene Meldung darf die Sicherung nicht kippen */ }
}

/**
 * Marke lauf:<tag> für diesen Lauf beanspruchen.
 * Gibt { meins: true } zurück, wenn dieser Lauf sichern soll, sonst
 * { meins: false, grund }. Fehler beim Speicher werfen weiter: dann kann
 * auch die Sicherung selbst nicht geschrieben werden.
 */
async function beanspruche(s, tag, jetztMs) {
  const key = 'lauf:' + tag;
  const marke = { status: 'laeuft', seit: new Date(jetztMs).toISOString() };

  const neu = await s.setJSON(key, marke, { onlyIfNew: true });
  if (!(neu && neu.modified === false)) return { meins: true };

  // Es gibt schon eine Marke: fertig, läuft gerade oder hängengeblieben?
  const g = await s.getWithMetadata(key, { type: 'json' });
  if (!g || !g.data) {
    // Zwischen den beiden Aufrufen gelöscht (ein Lauf ist gescheitert): neu versuchen
    const nochmal = await s.setJSON(key, marke, { onlyIfNew: true });
    return nochmal && nochmal.modified === false ? { meins: false, grund: 'laeuft' } : { meins: true };
  }
  if (g.data.status !== 'laeuft') return { meins: false, grund: 'schon_gesichert' };
  const alter = jetztMs - Date.parse(g.data.seit || 0);
  if (!(alter > UEBERNAHME_MS)) return { meins: false, grund: 'laeuft' };

  // Hängengebliebene Marke übernehmen. onlyIfMatch: von zwei Läufen, die das
  // gleichzeitig versuchen, kommt nur einer durch.
  const ueber = await s.setJSON(key, { ...marke, uebernommen: g.data.seit }, g.etag ? { onlyIfMatch: g.etag } : {});
  return ueber && ueber.modified === false ? { meins: false, grund: 'laeuft' } : { meins: true };
}

/**
 * Aufbewahrung nach Kalendertagen: je Tag der neueste Stand, davon die
 * AUFBEWAHREN jüngsten Tage. Löscht außerdem Archive ohne Kopf aus früheren
 * Tagen und die Marken früherer Tage. Gibt { entfernt, abgebrochen } zurück;
 * abgebrochen sind die Tage, deren Marke nie auf "fertig" kam.
 */
async function raeumeAuf(s, heute) {
  const { blobs: koepfe } = await s.list({ prefix: 'kopf:' });
  const staende = koepfe.map((b) => b.key.slice(5)).sort().reverse();

  const behalten = new Set();
  const tage = new Set();
  for (const st of staende) {
    const tag = tagVon(st);
    if (tage.has(tag)) continue;           // ein neuerer Stand dieses Tages ist schon drin
    if (tage.size >= AUFBEWAHREN) break;   // genug Tage beisammen
    tage.add(tag);
    behalten.add(st);
  }

  let entfernt = 0;
  for (const st of staende) {
    if (behalten.has(st)) continue;
    try {
      // Erst das Archiv, dann den Kopf: scheitert das zweite Löschen, steht
      // der Kopf noch in der Liste und der nächste Lauf versucht es erneut.
      await s.delete('bak:' + st);
      await s.delete('kopf:' + st);
      entfernt++;
    } catch (e) { console.error('backup-weekly: Stand ' + st + ' nicht gelöscht:', e && e.message); }
  }

  // Archive ohne Kopf (Lauf zwischen den beiden Schreibvorgängen abgebrochen).
  // Nur aus früheren Tagen, damit ein heute laufender Schreibvorgang unberührt bleibt.
  const mitKopf = new Set(staende);
  const { blobs: archive } = await s.list({ prefix: 'bak:' });
  for (const b of archive) {
    const st = b.key.slice(4);
    if (mitKopf.has(st) || tagVon(st) >= heute) continue;
    try { await s.delete(b.key); entfernt++; } catch (e) {}
  }

  // Marken früherer Tage braucht niemand mehr. Steht eine noch auf "läuft"
  // und gibt es von dem Tag keinen Stand, ist der Lauf hart abgebrochen und
  // hat nichts gemeldet.
  const abgebrochen = [];
  const tageMitStand = new Set(staende.map(tagVon));
  const { blobs: marken } = await s.list({ prefix: 'lauf:' });
  for (const b of marken) {
    const tag = b.key.slice(5);
    if (tag >= heute) continue;
    try {
      const m = await s.get(b.key, { type: 'json' });
      if (m && m.status === 'laeuft' && !tageMitStand.has(tag)) abgebrochen.push(tag);
      await s.delete(b.key);
    } catch (e) {}
  }
  return { entfernt, abgebrochen: abgebrochen.sort() };
}

exports.handler = async () => {
  const start = Date.now();
  const heute = tagVon(new Date(start).toISOString());
  let s = null;
  let meins = false;
  let archivKey = null;
  let kopfDa = false;
  try {
    s = store('backups');
    const anspruch = await beanspruche(s, heute, start);
    if (!anspruch.meins) {
      // Zweiter Aufruf am selben Tag (etwa Netlifys Wiederholung): nichts tun, nichts melden.
      console.log('backup-weekly: ' + heute + ' übersprungen (' + anspruch.grund + ')');
      return {
        statusCode: 200,
        body: JSON.stringify({ ok: true, uebersprungen: true, grund: anspruch.grund, tag: heute }),
      };
    }
    meins = true;

    const daten = await sammle();
    const zip = baueArchiv(daten);

    const gesamt = daten.bericht.reduce((n, b) => n + b.eintraege, 0);
    const fehlend = daten.bericht.filter((b) => !b.ok);
    const tag = tagVon(daten.stand);
    archivKey = 'bak:' + daten.stand;

    await s.set(archivKey, zip);
    // Kopf getrennt ablegen: die Liste im Admin-Tool soll nicht jedes Archiv
    // herunterladen müssen, nur um Datum und Größe anzuzeigen.
    await s.setJSON('kopf:' + daten.stand, {
      stand: daten.stand, bytes: zip.length,
      eintraege: gesamt, bericht: daten.bericht,
    });
    kopfDa = true;

    // Ab hier ist die Sicherung des Tages vollständig abgelegt.
    try {
      await s.setJSON('lauf:' + heute, { status: 'fertig', stand: daten.stand, at: new Date().toISOString() });
    } catch (e) { console.error('backup-weekly: Marke nicht auf fertig gesetzt:', e && e.message); }

    let entfernt = 0;
    let abgebrochen = [];
    try {
      ({ entfernt, abgebrochen } = await raeumeAuf(s, heute));
    } catch (e) { console.error('backup-weekly: Aufräumen fehlgeschlagen:', e); }

    const dauerMs = Date.now() - start;
    const mb = (zip.length / 1048576).toFixed(2).replace('.', ',');
    console.log(`backup-weekly: ${gesamt} Einträge, ${zip.length} Bytes, ${entfernt} alte entfernt, ${dauerMs} ms`);

    const abbruchHinweis = abgebrochen.length
      ? `\nHinweis: Der Lauf vom ${abgebrochen.join(', ')} wurde nicht beendet.` : '';
    await melde((fehlend.length
      ? `⚠️ <b>Datensicherung mit Lücken</b>\n${tag} · ${gesamt} Einträge · ${mb} MB\n`
        + `Nicht gelesen: ${fehlend.map((b) => b.speicher).join(', ')}\nBitte im Admin-Tool prüfen.`
      : `💾 <b>Datensicherung erstellt</b>\n${tag} · ${gesamt} Einträge · ${mb} MB\n`
        + `Im Admin-Tool unter „Rechnungen“ herunterladbar.`) + abbruchHinweis);

    return {
      statusCode: 200,
      body: JSON.stringify({ ok: true, stand: daten.stand, bytes: zip.length,
        eintraege: gesamt, entfernt, dauerMs }),
    };
  } catch (e) {
    console.error('backup-weekly:', e);
    if (meins && s) {
      // Halbes Archiv ohne Kopf nicht liegen lassen, und die Marke freigeben,
      // damit ein späterer Versuch am selben Tag noch sichern darf.
      if (archivKey && !kopfDa) { try { await s.delete(archivKey); } catch (x) {} }
      if (!kopfDa) { try { await s.delete('lauf:' + heute); } catch (x) {} }
    }
    // Eine stillschweigend ausgefallene Sicherung ist schlimmer als gar keine,
    // deshalb hier auf jeden Fall Bescheid geben.
    await melde(`❌ <b>Datensicherung FEHLGESCHLAGEN</b>\n${String((e && e.message) || e).slice(0, 300)}`);
    // 500, damit Netlify den Aufruf wiederholt; die Marke ist ja wieder frei.
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: String(e && e.message) }) };
  }
};

// Für werkzeug/sicherungstest.js
exports._intern = { beanspruche, raeumeAuf, AUFBEWAHREN, UEBERNAHME_MS };
