/**
 * lib/statuslink.js
 * ----------------------------------------------------------------------------
 * Signierte Status-Knöpfe für die Inhabermail.
 *
 * Jeder Link trägt einen eigenen Token, der nur für genau diese Bestellung und
 * genau diesen Status gilt (HMAC-SHA256 mit STATUS_UPDATE_SECRET). Das rohe
 * Geheimnis steht nie in einem Link, einer Mail oder einer Antwort. Die
 * Bestelldaten stehen nicht im Link, status-update.js lädt sie aus dem Speicher.
 * ----------------------------------------------------------------------------
 */
const crypto = require('crypto');

function statusToken(ref, status) {
  const geheim = process.env.STATUS_UPDATE_SECRET || '';
  if (!geheim) return '';
  return crypto.createHmac('sha256', geheim)
    .update('status-v2|' + ref + '|' + status)
    .digest('hex')
    .slice(0, 32);
}

function pruefeStatusToken(ref, status, token) {
  const soll = statusToken(ref, status);
  if (!soll || typeof token !== 'string' || token.length !== soll.length) return false;
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(soll));
}

function statusLink(basisUrl, ref, status) {
  return `${basisUrl}/status-update?ref=${encodeURIComponent(ref)}&status=${status}&token=${statusToken(ref, status)}`;
}

module.exports = { statusToken, pruefeStatusToken, statusLink };
