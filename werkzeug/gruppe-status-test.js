#!/usr/bin/env node
/**
 * werkzeug/gruppe-status-test.js
 * ----------------------------------------------------------------------------
 * Gruppenbestellung, Statusseite und ereignisse.js gegen eingeschleustes HTML:
 *
 *   node werkzeug/gruppe-status-test.js
 *
 * Abgedeckt: group-order prüft Schlüssel, ID-Felder, Mengen und Booleans jedes
 * Beitrags; echte Schlüssel der Speisekarte bleiben erhalten; order-status
 * gibt die Menge nur als Zahl aus; ereignisse.js reagiert nicht mehr auf das
 * Fehler-Ereignis; index.html und status.html geben Mengen nur als Zahl aus.
 * Alle Werte sind erfunden, nach außen geht nichts.
 * ----------------------------------------------------------------------------
 */

const Module = require('module');
const path = require('path');
const fs = require('fs');

const W = path.join(__dirname, '..');
const F = path.join(W, 'netlify', 'functions');
const daten = new Map();
const store = (name) => ({
  async get(k, o) { const v = daten.get(name + '|' + k); return v === undefined ? null : (o && o.type === 'json' ? JSON.parse(v) : v); },
  async setJSON(k, v) { daten.set(name + '|' + k, JSON.stringify(v)); },
  async set(k, v) { daten.set(name + '|' + k, String(v)); },
  async delete(k) { daten.delete(name + '|' + k); },
  async list({ prefix } = {}) { return { blobs: [...daten.keys()].filter((k) => k.startsWith(name + '|' + (prefix || ''))).map((k) => ({ key: k.slice(name.length + 1) })) }; },
});
const orig = Module._resolveFilename;
Module._resolveFilename = function (r, ...a) { if (r === '@netlify/blobs') return '@netlify/blobs'; return orig.call(this, r, ...a); };
require.cache['@netlify/blobs'] = { id: '@netlify/blobs', exports: { getStore: (o) => store(typeof o === 'string' ? o : o.name) }, loaded: true };
Object.assign(process.env, { STATUS_UPDATE_SECRET: 'test-status-geheim' });
delete process.env.TELEGRAM_BOT_TOKEN;
global.fetch = async () => ({ ok: false, status: 503, json: async () => ({}), text: async () => '' });
console.warn = () => {}; console.error = () => {};

const gruppe = require(F + '/group-order.js');
const status = require(F + '/order-status.js');
const SK = require(path.join(W, 'speisekarte.js'));

let fehler = 0, n = 0;
const ok = (name, b) => { n++; console.log((b ? '✅ ' : '❌ ') + name); if (!b) fehler++; };
let ip = 1;
const call = async (h, body) => {
  const r = await h.handler({ httpMethod: 'POST', headers: { 'x-nf-client-connection-ip': '10.77.0.' + (ip++) }, body: JSON.stringify(body) });
  let d = {}; try { d = JSON.parse(r.body); } catch (e) {}
  return { s: r.statusCode, d };
};
const zeilen = [{ name: 'Classic Burger', qty: 1 }];
const gespeichert = (id) => JSON.parse(daten.get('groups|g:' + id));

(async () => {
  const neu = await call(gruppe, { action: 'create', host: 'Testbüro' });
  const id = neu.d.id;
  ok('Gruppe angelegt', neu.s === 200 && !!id);

  // 1. Schlüssel mit Anführungszeichen und Attributen
  const boese = 'x" data-on-click="discardGroup()" data-q="';
  let r = await call(gruppe, { action: 'add', id, person: 'Mallory', entries: { [boese]: { menuId: 'classic', qty: 1 } }, lines: zeilen, total: 8 });
  ok('1a Schlüssel mit Anführungszeichen: 400 missing_items', r.s === 400 && r.d.error === 'missing_items');
  r = await call(gruppe, { action: 'add', id, person: 'Mallory', entries: { "a'b": { menuId: 'classic', qty: 1 }, 'a b': { menuId: 'classic', qty: 1 }, 'a(b)': { menuId: 'classic', qty: 1 }, 'a<b': { menuId: 'classic', qty: 1 }, '': { menuId: 'classic', qty: 1 } }, lines: zeilen, total: 8 });
  ok('1b Apostroph, Leerzeichen, Klammer, spitze Klammer, leer: alles verworfen', r.s === 400 && r.d.error === 'missing_items');
  r = await call(gruppe, { action: 'add', id, person: 'Mallory', entries: { classic: { menuId: 'classic" onmouseover="x', qty: 1 } }, lines: zeilen, total: 8 });
  ok('1c menuId mit Anführungszeichen: verworfen', r.s === 400 && r.d.error === 'missing_items');
  r = await call(gruppe, { action: 'add', id, person: 'Mallory', entries: { classic: { menuId: 'classic', qty: 1, isMenu: true, side: "x'y", drink: 'fritz-kola', dip: 'dip-mayo' } }, lines: zeilen, total: 8 });
  ok('1d Beilage mit Apostroph: verworfen', r.s === 400 && r.d.error === 'missing_items');
  r = await call(gruppe, { action: 'add', id, person: 'Mallory', entries: ['classic'], lines: zeilen, total: 8 });
  ok('1e entries als Liste: 400', r.s === 400);
  ok('1f nichts davon gespeichert', gespeichert(id).contributions.length === 0);

  // 2. qty als HTML
  r = await call(gruppe, { action: 'add', id, person: 'Mallory', entries: { classic: { menuId: 'classic', qty: '<img src=x data-on-error="accLogout()">', double: 'ja', extra: '<b>x</b>' } }, lines: zeilen, total: 8 });
  const roh = daten.get('groups|g:' + id);
  const e2 = r.s === 200 ? gespeichert(id).contributions[0].entries.classic : null;
  ok('2a qty als HTML: gespeichert als Zahl 1', r.s === 200 && e2 && e2.qty === 1 && typeof e2.qty === 'number');
  ok('2b im gespeicherten JSON steht kein <', !/[<>]/.test(roh.replace(/\\u003c|\\u003e/g, '')) && roh.indexOf('<') === -1);
  ok('2c double als echtes Boolean, unbekannte Felder entfernt', e2 && e2.double === false && !('extra' in e2));

  // 3. echte Schlüssel
  const burger = SK.MENU.find((m) => m.cat === 'burger' && m.id === 'whitebbq-veg').id;
  const echte = {
    classic: { menuId: 'classic', qty: 3, double: false },
    cheese__double: { menuId: 'cheese', qty: 2, double: true },
    ['pommes__dip-dip-mayo']: { menuId: 'pommes', qty: 1, double: false, dip: 'dip-mayo' },
    [burger + '__double__menu__spommes__fritz-zero__dip-sweetsour']: { menuId: burger, qty: 20, double: true, isMenu: true, side: 'spommes', drink: 'fritz-zero', dip: 'dip-sweetsour' },
  };
  r = await call(gruppe, { action: 'add', id, person: 'Alice', entries: echte, lines: zeilen, total: 30 });
  const c = r.s === 200 ? gespeichert(id).contributions[1] : null;
  ok('3a echte Schlüssel (einfach, Double, Dip, Menü) bleiben erhalten', !!c && Object.keys(c.entries).length === 4 && Object.keys(echte).every((k) => k in c.entries));
  ok('3b qty 3 bleibt 3, Double und Menü korrekt', !!c && c.entries.classic.qty === 3 && c.entries.cheese__double.double === true
    && c.entries[burger + '__double__menu__spommes__fritz-zero__dip-sweetsour'].isMenu === true
    && c.entries[burger + '__double__menu__spommes__fritz-zero__dip-sweetsour'].side === 'spommes'
    && c.entries['pommes__dip-dip-mayo'].dip === 'dip-mayo');
  r = await call(gruppe, { action: 'add', id, person: 'Bob', entries: { classic: { menuId: 'classic', qty: 99 }, cheese: { menuId: 'cheese', qty: 0 }, crispy: { menuId: 'crispy', qty: 2.7 } }, lines: zeilen, total: 8 });
  const e4 = r.s === 200 ? gespeichert(id).contributions[2].entries : {};
  ok('3c Menge wird auf ganze Zahl 1 bis 20 gebracht (99 -> 20, 0 -> 1, 2.7 -> 2)', r.s === 200 && e4.classic.qty === 20 && e4.cheese.qty === 1 && e4.crispy.qty === 2);

  // Alle echten Schlüssel passen zum Muster
  const MUSTER = /^[A-Za-z0-9_-]{1,120}$/;
  const alle = [];
  SK.MENU.forEach((m) => {
    alle.push(m.id, m.id + '__double');
    SK.MENU_SIDE_OPTIONS.forEach((s) => SK.MENU_DRINK_IDS.forEach((d) => SK.MENU_DIP_IDS.forEach((p) => {
      alle.push(m.id + '__menu__' + s.id + '__' + d + '__' + p, m.id + '__double__menu__' + s.id + '__' + d + '__' + p);
    })));
    SK.MENU_DIP_IDS.forEach((p) => alle.push(m.id + '__dip-' + p));
  });
  ok('3d alle denkbaren echten Schlüssel (' + alle.length + ') passen zum Muster', alle.every((k) => MUSTER.test(k)));

  // 4. Statusseite
  const ref = 'GNC-TEST1';
  daten.set('orders|o:' + ref, JSON.stringify({ checkoutId: 'ck-test', order: { mode: 'pickup', total: 8, items: [{ name: 'Classic', qty: '<div>X</div>', price: 8 }, { name: 'Pommes', qty: 500, price: 4 }, { name: 'Dip', qty: -3, price: 0.5 }, { name: 'Nug', qty: 2.9, price: 4 }] } }));
  const g = await status.handler({ httpMethod: 'GET', headers: { 'x-nf-client-connection-ip': '10.78.0.1' }, queryStringParameters: { ref, ck: 'ck-test' } });
  const st = JSON.parse(g.body);
  const q = (st.items || []).map((i) => i.qty);
  ok('4a Statusseite: qty als HTML wird Zahl 1', g.statusCode === 200 && q[0] === 1 && typeof q[0] === 'number');
  ok('4b Menge auf 1 bis 99 begrenzt (500 -> 99, -3 -> 1, 2.9 -> 2)', q[1] === 99 && q[2] === 1 && q[3] === 2);

  // 5. ereignisse.js
  const ev = fs.readFileSync(path.join(W, 'ereignisse.js'), 'utf8');
  const arten = (ev.match(/var ARTEN = \[([^\]]*)\]/) || [])[1] || '';
  ok('5a ereignisse.js: ARTEN ohne \'error\'', arten.length > 0 && !/error/.test(arten));
  const hit = [];
  (function lauf(d) {
    fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      if (['node_modules', '.git', '.superpowers'].includes(e.name)) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) return lauf(p);
      if (/\.(html|js|mjs)$/.test(e.name) && p !== __filename && fs.readFileSync(p, 'utf8').includes('data-on-error')) hit.push(p);
    });
  })(W);
  ok('5b keine Seite nutzt data-on-error', hit.length === 0);

  // 6. Client: Menge nur als Zahl im HTML
  const idx = fs.readFileSync(path.join(W, 'index.html'), 'utf8');
  const stat = fs.readFileSync(path.join(W, 'status.html'), 'utf8');
  ok('6a status.html: Menge mit Number() ausgegeben', /Number\(it\.qty\)/.test(stat) && !/\(it\.qty \|\| 1\) \+ '× '/.test(stat));
  ok('6b index.html: Gruppenzeilen geben Number(l.qty) aus', /Number\(l\.qty\) \+ '× '/.test(idx) && !/map\(l => l\.qty \+ '× '/.test(idx.split('groupBody').join('')));
  ok('6c index.html: data-swipekey mit escG', /data-swipekey="\$\{escG\(key\)\}"/.test(idx));
  ok('6d index.html: Übernehmen prüft Schlüsselmuster und Menge', /grpSchluesselOk\(key\)/.test(idx) && /grpMengeOk\(entry\.qty\)/.test(idx));

  console.log('\n' + (n - fehler) + ' von ' + n + ' grün');
  process.exit(fehler ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
