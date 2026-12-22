/**
 * lib/telegram.js
 * ----------------------------------------------------------------------------
 * Eine Nachricht an Kubis Telegram-Chat, für alle Functions gleich:
 *
 *     const { telegram } = require('./lib/telegram');
 *     await telegram('<b>Neue Bewertung</b> 2 Sterne', { html: true });
 *
 * Env: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID. Fehlt eins davon, passiert
 * nichts. Wirft nie: Eine Benachrichtigung darf keine Bestellung und keinen
 * Zeitplan-Lauf scheitern lassen. Rückgabe true, wenn Telegram angenommen hat.
 *
 * Bei html: true Nutzereingaben vorher mit esc() entschärfen. Lehnt Telegram
 * das HTML trotzdem ab (400, z. B. weil die Kürzung ein Tag zerschnitten hat),
 * geht derselbe Text einmal ohne Formatierung raus.
 * fristMs: optional, Frist in ms für beide Versuche zusammen.
 * ----------------------------------------------------------------------------
 */

const { abrufMitFrist } = require('./kasse-abloesen');

const TELEGRAM_MAX = 4000;   // Telegram nimmt höchstens 4096 Zeichen

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// HTML aus esc() und <b>/<i>/<a> zurück in einfachen Text (&amp; zuletzt)
const ohneHtml = (s) => String(s).replace(/<\/?[a-z][^<>]*>/gi, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

async function telegram(text, opts = {}) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || !text) return false;
  const ende = opts.fristMs ? Date.now() + opts.fristMs : 0;
  const sende = async (inhalt, html) => {
    const url = 'https://api.telegram.org/bot' + token + '/sendMessage';
    const optionen = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chat,
        text: inhalt.slice(0, TELEGRAM_MAX),
        parse_mode: html ? 'HTML' : undefined,
        disable_web_page_preview: true,
      }),
    };
    if (!ende) return fetch(url, optionen);
    return (await abrufMitFrist(url, optionen, ende - Date.now())).res;
  };
  try {
    let r = await sende(String(text), !!opts.html);
    if (!r.ok && r.status === 400 && opts.html && !(ende && ende <= Date.now())) r = await sende(ohneHtml(text), false);
    if (!r.ok) console.error('telegram: HTTP', r.status);
    return r.ok;
  } catch (e) {
    console.error('telegram:', e.message);
    return false;
  }
}

module.exports = { telegram, esc, TELEGRAM_MAX };
