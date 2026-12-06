/**
 * vouchers-admin.js
 * ----------------------------------------------------------------------------
 * Gutschein-Verwaltung fürs Admin-Tool (Tab "Gutscheine") – nur Admins.
 *
 *   POST { password, action, ... }
 *     list                     → { vouchers: [...] }
 *     create { voucher }       → legt Kampagnen-Gutschein an (Store-Key c:<CODE>)
 *     update { code, voucher, reaktivieren? }
 *                              → ändert einen Aktionscode, mit reaktivieren: true
 *                                auch wieder einlösbar (lib/gutschein-felder.js)
 *     toggle { code }          → aktiv <-> pausiert
 *     delete { code }          → löscht den Gutschein
 *
 * Kampagnen-Gutscheine (Prefix c:) leben im selben Store wie die persönlichen
 * Retargeting-Gutscheine (Prefix v:), stören sich aber nicht. Geprüft werden
 * beide von voucher-check.js; entwertet/gezählt wird in send-email.js.
 *
 * Felder je Gutschein:
 *   code            3–20 Zeichen A–Z/0–9
 *   type            'fixed' (€) | 'percent' (%)
 *   value           Betrag in € bzw. Prozent (1–100)
 *   maxDiscount     nur bei percent: Rabatt-Deckel in € (0 = kein Deckel)
 *   minOrder        Mindestbestellwert (Warenwert) in €
 *   validFrom/To    Gültigkeitszeitraum (Datum, Ende einschließlich 23:59 Berlin)
 *   maxUses         Einlösungen gesamt (0 = unbegrenzt)
 *   oncePerCustomer 1× pro Kunde (per E-Mail, als Hash gespeichert)
 *   combinable      mit Aktionscode/Treuebonus kombinierbar
 *   mode            'any' | 'pickup' | 'delivery'
 *   appOnly         nur in der installierten App einlösbar (iOS/Android/PWA)
 *   active          Schalter, ohne Löschen deaktivierbar
 *   note            interne Notiz (Zweck/Kampagne)
 *   uses/usedBy     Zähler + (bei oncePerCustomer) E-Mail-Hashes
 * ----------------------------------------------------------------------------
 */

const { getStore } = require('@netlify/blobs');
const { pruefeSperre, meldeErgebnis } = require('./lib/auth-guard');
const { passwortAusSitzung } = require('./lib/admin-sitzung');
const { mitglied } = require('./lib/team-passwort');
const { codeNormalisieren } = require('./lib/gutschein-code');
const gutscheinNutzung = require('./lib/gutschein-nutzung');
const { felderAus, bearbeitbar, aenderungen, protokollText, heuteBerlin } = require('./lib/gutschein-felder');

/* Reservierte Codes: die Aktion und der Code für Testbestellungen. Letzterer
   kommt aus TEST_ORDER_CODE – stünde er hier fest, liesse sich nach einer
   Änderung der Variable ein Gutschein mit genau diesem Namen anlegen, der die
   1-€-Regel überschreibt.
   TESTGNC1 bleibt gesperrt, obwohl der Code nichts mehr bewirkt: Er stand
   lange im öffentlichen Seitenquelltext, und ein Gutschein unter genau diesem
   Namen würde von den falschen Leuten gefunden. */
const RESERVED = ['WM', 'TESTGNC1',
  String(process.env.TEST_ORDER_CODE || '').trim().toUpperCase()].filter(Boolean);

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

async function authAdmin(pw) {
  if (!pw) return null;
  const admin = process.env.ADMIN_PASSWORD || '';
  if (admin && pw === admin) return { role: 'superadmin', name: 'Kubi' };
  try {
    const t = store('team');
    const { blobs } = await t.list({ prefix: 'u:' });
    const { u } = (await mitglied(t, pw, blobs)) || {};
    if (u) return u.role === 'admin' ? { role: 'admin', name: u.name || '?' } : null;
  } catch (e) {}
  return null;
}

async function auditLog(who, action, detail) {
  try {
    const s = store('audit');
    const key = 'a:' + new Date().toISOString() + '_' + Math.random().toString(36).slice(2, 7);
    await s.setJSON(key, {
      at: new Date().toISOString(),
      name: (who && who.name) || '?',
      role: (who && who.role) || '?',
      action,
      detail: String(detail || '').slice(0, 300),
    });
  } catch (e) {}
}

/* Umlaute sind erlaubt. Wichtig: Schreiben (vouchers-admin) und Prüfen
   (voucher-check) müssen identisch normalisieren, sonst ist ein angelegter
   Code nicht einlösbar. toUpperCase() macht aus "ß" von sich aus "SS" –
   das ist in beiden Richtungen gleich und daher unproblematisch.
   Türkische Buchstaben Ş, Ğ und Ç sind zugelassen; die i-Familie (ı, i, İ)
   bewusst NICHT, weil ihre Großschreibung je nach Locale abweicht und ein
   Code dann nicht mehr zuverlässig gefunden würde. */
const cleanCode = codeNormalisieren;

function describe(v) {
  const val = v.type === 'percent' ? v.value + ' %' : v.value.toFixed(2).replace('.', ',') + ' €';
  return v.code + ' (' + val + (v.minOrder ? ', ab ' + v.minOrder + ' €' : '') + (v.appOnly ? ', nur App' : '') + ')';
}


/* Eintrag mit ETag lesen. Ohne getWithMetadata oder ohne ETag (lokaler Speicher)
   ist etag null, dann schreibt update ohne Bedingung. */
async function lesenMitEtag(s, key) {
  if (typeof s.getWithMetadata === 'function') {
    const g = await s.getWithMetadata(key, { type: 'json' });
    return g ? { data: g.data, etag: g.etag || null } : { data: null, etag: null };
  }
  return { data: await s.get(key, { type: 'json' }), etag: null };
}

// GRILL5: dauerhafter Aktionscode. Legt sich beim ersten Kontakt selbst als echter
// Gutschein an (zählt Einlösungen, im Admin steuerbar). Aktiv ab 20.07.2026.
async function ensureGrill5(vs) {
  try {
    const existing = await vs.get('c:GRILL5', { type: 'json' });
    if (existing) {
      // Migration: früher gesäter GRILL5 bekommt das Pro-Kunde-Limit nachgezogen
      if (existing.createdBy === 'System' && existing.maxPerCustomer === undefined) {
        existing.maxPerCustomer = 3;
        existing.note = 'Dauerhafter Aktionscode (5 € ab 20 €, max. 3× pro Kunde)';
        try { await vs.setJSON('c:GRILL5', existing); } catch (e) {}
      }
      return;
    }
    // Wurde GRILL5 im Admin bewusst gelöscht? Dann nicht wiederbeleben.
    const meta = await vs.get('meta:grill5', { type: 'json' });
    if (meta && meta.deleted) return;
    await vs.setJSON('c:GRILL5', {
      code: 'GRILL5', type: 'fixed', value: 5, maxDiscount: 0, minOrder: 20,
      validFrom: '2026-07-20', validUntil: null, maxUses: 0, oncePerCustomer: false, maxPerCustomer: 3,
      combinable: false, mode: 'any', active: true,
      note: 'Dauerhafter Aktionscode (5 € ab 20 €) – Nachfolger der WM-Aktion',
      createdAt: new Date().toISOString(), createdBy: 'System', uses: 0, usedBy: {},
    });
  } catch (e) {}
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: CORS, body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'method_not_allowed' });

  let input = {};
  try { input = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'invalid_json' }); }

  // Bremse gegen Durchprobieren – siehe lib/auth-guard.js
  const gesperrt = await pruefeSperre(event);
  if (gesperrt) return gesperrt;
  const who = await authAdmin(await passwortAusSitzung(input.password));
  await meldeErgebnis(event, !!who);
  if (!who) return json(401, { error: 'unauthorized' });

  const s = store('vouchers');
  const action = String(input.action || 'list');

  try {
    if (action === 'list') {
      await ensureGrill5(s);
      const { blobs } = await s.list({ prefix: 'c:' });
      const out = [];
      for (const b of blobs) {
        const v = await s.get(b.key, { type: 'json' });
        if (!v) continue;
        const { usedBy, ...rest } = v; // Hashes bleiben serverseitig
        rest.uniqueCustomers = usedBy ? Object.keys(usedBy).length : 0;
        rest.bearbeitbar = bearbeitbar(rest);   // nur Aktionscodes, siehe lib/gutschein-felder.js
        out.push(rest);
      }
      out.sort((a, b2) => new Date(b2.createdAt || 0) - new Date(a.createdAt || 0));

      // Fest im Shop hinterlegte Aktionen zur Übersicht mit anzeigen (read-only).
      // WM: gestaffelter Aktionscode im Shop-Code (index.html), läuft automatisch aus.
      // GRILL5: frühere Aktion, archiviert. Verschwindet aus der Anzeige, sobald
      // ein echter Gutschein mit gleichem Code angelegt wird.
      const system = [];
      system.push({
        code: 'WM',
        system: true,
        type: 'percent',
        valueLabel: '10–20 % gestaffelt (10 % ab 20 €, 15 % ab 50 €, 20 % ab 100 €)',
        minOrder: 20,
        active: Date.now() < new Date('2026-07-21T00:00:00+02:00').getTime(),
        validUntil: '2026-07-20',
        combinable: false,
        note: 'WM-Aktion – fest im Shop hinterlegt, endet automatisch am 20.07.2026',
        bearbeitbar: false,
      });
      // Gekaufte Geschenkgutscheine (Kauf-Vorgänge aus dem Bestell-Store)
      const purchases = [];
      try {
        const os2 = (() => {
          const o = { name: 'orders', consistency: 'strong' };
          if (process.env.NETLIFY_BLOBS_SITE_ID && process.env.NETLIFY_BLOBS_TOKEN) {
            o.siteID = process.env.NETLIFY_BLOBS_SITE_ID;
            o.token = process.env.NETLIFY_BLOBS_TOKEN;
          }
          return getStore(o);
        })();
        const { blobs: ob } = await os2.list({ prefix: 'o:GNC-GC-' });
        for (const b2 of ob) {
          const rec = await os2.get(b2.key, { type: 'json' });
          if (!rec || rec.kind !== 'giftcard') continue;
        if (rec.status === 'cancelled') continue; // Rückzieher/Storno: unsichtbar (Webhook-Sicherheitsnetz bleibt)
          const entry = {
            reference: b2.key.slice(2),
            status: rec.status || 'pending',
            createdAt: rec.createdAt || null,
            completedAt: rec.completedAt || null,
            gift: rec.gift || {},
            code: rec.code || null,
          };
          // Gutschein-Zustand dazuladen: Ablauf + Einlöse-Status (Checkout oder manuell)
          if (entry.code) {
            try {
              const v2 = await s.get('c:' + entry.code, { type: 'json' });
              if (v2) {
                entry.validUntil = v2.validUntil || null;
                entry.voucherActive = !!v2.active;
                entry.redeemed = (v2.uses || 0) >= (v2.maxUses || 1);
                entry.redeemedVia = v2.redeemedVia || (entry.redeemed ? 'checkout' : null);
                entry.redeemedAt = v2.manualRedeemedAt || v2.lastRedeemedAt || null;
              }
            } catch (e) {}
          }
          purchases.push(entry);
        }
        purchases.sort((a, b3) => new Date(b3.createdAt || 0) - new Date(a.createdAt || 0));
      } catch (e) {}
      return json(200, { ok: true, vouchers: [...system, ...out], purchases: purchases.slice(0, 100) });
    }

    // Auswertung je Kunde (GRILL5 & Co.): Kunden, Verteilung, am Limit. Nur
    // Hash-Zähler, keine Adressen. Zwischengespeichert, bis sich die Zahl der
    // Einlösungen ändert, höchstens 10 Minuten (input.frisch: neu rechnen).
    if (action === 'auswertung') {
      const code = cleanCode(input.code);
      if (!code) return json(400, { error: 'bad_code' });
      const c = await s.get('c:' + code, { type: 'json' });
      if (!c) return json(404, { error: 'not_found' });
      const ck = 'stat:' + code;
      if (!input.frisch) {
        const alt = await s.get(ck, { type: 'json' });
        if (alt && alt.einloesungen === (c.uses || 0) && Date.now() - Date.parse(alt.stand) < 10 * 60000) {
          return json(200, { ok: true, auswertung: alt, zwischengespeichert: true });
        }
      }
      const a = await gutscheinNutzung.auswertung(s, code, c);
      try { await s.setJSON(ck, a); } catch (e) {}
      return json(200, { ok: true, auswertung: a });
    }

    if (action === 'create') {
      const inV = input.voucher || {};
      const code = cleanCode(inV.code);
      if (code.length < 3) return json(400, { error: 'bad_code', hint: 'Code: 3–20 Zeichen, nur A–Z und 0–9' });
      if (RESERVED.includes(code)) return json(409, { error: 'reserved', hint: 'Dieser Code ist für Aktionen reserviert' });
      if (await s.get('c:' + code, { type: 'json' })) return json(409, { error: 'exists', hint: 'Code existiert bereits' });
      if (/^[A-Z2-9]{8}$/.test(code) && await s.get('v:' + code, { type: 'json' })) {
        return json(409, { error: 'exists', hint: 'Kollidiert mit einem persönlichen Gutschein' });
      }

      // Prüfung der Felder gemeinsam mit update (lib/gutschein-felder.js)
      const f = felderAus(inV);
      if (f.error) return json(400, f);
      const v = {
        code,
        ...f,
        active: true,
        createdAt: new Date().toISOString(),
        createdBy: who.name,
        uses: 0,
        usedBy: {},
      };
      await s.setJSON('c:' + code, v);
      if (code === 'GRILL5') {
        try { await s.delete('meta:grill5'); } catch (e) {}
      }
      await auditLog(who, 'Gutschein', 'Angelegt: ' + describe(v) + (v.note ? ' – ' + v.note : ''));
      return json(200, { ok: true, code });
    }

    /* Aktionscode bearbeiten, mit reaktivieren: true auch wieder einschalten.
       send-email zählt Einlösungen im selben Eintrag hoch. Deshalb wird nur auf
       den gelesenen Stand geschrieben (ETag); hat sich der Eintrag dazwischen
       geändert, kommen dieselben Felder auf den frischen Stand, höchstens
       dreimal. Zähler, Anlage und Einlöse-Felder bleiben, wie sie sind. */
    if (action === 'update') {
      const code = cleanCode(input.code);
      const key = 'c:' + code;
      const reaktivieren = input.reaktivieren === true;
      const f = felderAus(input.voucher);
      for (let versuch = 0; versuch < 3; versuch++) {
        const { data: alt, etag } = await lesenMitEtag(s, key);
        if (!code || !alt) return json(404, { error: 'not_found' });
        if (!bearbeitbar(alt)) return json(403, { error: 'nicht_bearbeitbar', hint: 'Geschenk-, Bonus- und Empfehlungscodes lassen sich nicht bearbeiten.' });
        if (f.error) return json(400, f);
        const neu = { ...alt, ...f };
        if (reaktivieren) {
          const bisher = alt.uses || 0;
          if (!neu.validUntil && alt.validUntil && alt.validUntil < heuteBerlin()) {
            return json(400, { error: 'ende_fehlt', hint: 'Bitte ein neues Ende wählen. Ohne Ende geht über Bearbeiten.' });
          }
          if (neu.validUntil && neu.validUntil < heuteBerlin()) {
            return json(400, { error: 'noch_abgelaufen', hint: 'Bitte ein neues Ende ab heute wählen.' });
          }
          if (neu.maxUses > 0 && bisher >= neu.maxUses) {
            return json(400, { error: 'noch_aufgebraucht', hint: 'Bisher ' + bisher + ' eingelöst. Neues Limit über ' + bisher + ' oder 0 für unbegrenzt.' });
          }
          neu.active = true;
        } else if (!aenderungen(alt, neu).length) {
          return json(200, { ok: true, unveraendert: true });
        }
        neu.editedAt = new Date().toISOString();
        neu.editedBy = who.name;
        const erg = await s.setJSON(key, neu, etag ? { onlyIfMatch: etag } : {});
        if (erg && erg.modified === false) continue;   // inzwischen eingelöst: neu lesen
        try { await s.delete('stat:' + code); } catch (e) {}   // Auswertung rechnet mit den neuen Limits
        await auditLog(who, 'Gutschein', protokollText(code, alt, neu, reaktivieren));
        const { usedBy, ...ohneHashes } = neu;
        return json(200, { ok: true, voucher: ohneHashes });
      }
      return json(409, { error: 'parallel', hint: 'Gerade gleichzeitig geändert. Bitte noch einmal speichern.' });
    }

    // Manuell als eingelöst markieren / Einlösung zurücknehmen (z. B. Einlösung am Truck)
    if (action === 'markUsed' || action === 'markUnused') {
      const code = cleanCode(input.code);
      const key = 'c:' + code;
      const v = await s.get(key, { type: 'json' });
      if (!v) return json(404, { error: 'not_found' });
      if (action === 'markUsed') {
        v.uses = v.maxUses > 0 ? v.maxUses : (v.uses || 0) + 1;
        v.manualRedeemedAt = new Date().toISOString();
        v.redeemedVia = 'manual';
        await s.setJSON(key, v);
        await auditLog(who, 'Gutschein', code + ' manuell als eingelöst markiert');
        return json(200, { ok: true, redeemed: true });
      }
      v.uses = 0;
      delete v.manualRedeemedAt;
      delete v.lastRedeemedAt;
      delete v.redeemedVia;
      await s.setJSON(key, v);
      await auditLog(who, 'Gutschein', code + ' Einlösung zurückgenommen (wieder einlösbar)');
      return json(200, { ok: true, redeemed: false });
    }

    if (action === 'toggle' || action === 'delete') {
      const code = cleanCode(input.code);
      const key = 'c:' + code;
      const v = await s.get(key, { type: 'json' });
      if (!v) return json(404, { error: 'not_found' });
      if (action === 'toggle') {
        v.active = !v.active;
        await s.setJSON(key, v);
        await auditLog(who, 'Gutschein', (v.active ? 'Aktiviert: ' : 'Pausiert: ') + code);
        return json(200, { ok: true, active: v.active });
      }
      await s.delete(key);
      if (code === 'GRILL5') {
        try { await s.setJSON('meta:grill5', { deleted: true, at: new Date().toISOString(), by: who.name }); } catch (e) {}
      }
      await auditLog(who, 'Gutschein', 'Gelöscht: ' + code + ' (nach ' + (v.uses || 0) + ' Einlösungen)');
      return json(200, { ok: true });
    }
  } catch (e) {
    return json(500, { error: 'voucher_failed', detail: String((e && e.message) || e) });
  }
  return json(400, { error: 'unknown_action' });
};
