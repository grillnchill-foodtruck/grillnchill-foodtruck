// werkzeug/vorschau-server.js
// Lokale Vorschau wie auf Netlify: /tr/* fällt auf das Hauptverzeichnis zurück
// (netlify.toml). Vorher `node werkzeug/seiten-bauen.js`, dann
// `node werkzeug/vorschau-server.js` und http://localhost:8644/tr/ öffnen.
// Schickt dieselbe Content-Security-Policy wie Netlify (aus _headers).
// Anderer Port: `PORT=8651 node werkzeug/vorschau-server.js` (z. B. je Arbeitskopie).
// Saubere Adressen wie /cockpit fallen auf cockpit.html zurück.
// Ausgelieferte Fassung (werkzeug/auslagern.js) ansehen:
//   node werkzeug/seiten-bauen.js --auslagern=.ausgelagert
//   AUSGELAGERT=.ausgelagert PORT=8645 node werkzeug/vorschau-server.js
// Dateien kommen dann zuerst aus diesem Ordner, sonst aus dem Projekt; die
// Policy aus seinem _headers, /gebaut/* mit Cache-Control wie auf Netlify.
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const OBEN = process.env.AUSGELAGERT ? path.resolve(ROOT, process.env.AUSGELAGERT) : null;
const csp = () => { try { return (/Content-Security-Policy: (.*)/.exec(fs.readFileSync(path.join(OBEN || ROOT, '_headers'), 'utf8')) || [])[1]; } catch (e) { return null; } };
const TYP = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.pdf': 'application/pdf', '.ico': 'image/x-icon' };
function dateiIn(wurzel, p) { let f = path.join(wurzel, decodeURIComponent(p)); if (!f.startsWith(wurzel)) return null; if (p.endsWith('/')) f = path.join(f, 'index.html'); return fs.existsSync(f) && fs.statSync(f).isFile() ? f : null; }
function datei(p) { return (OBEN && dateiIn(OBEN, p)) || dateiIn(ROOT, p); }
http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  let f = datei(p);
  if (!f && p.startsWith('/tr/')) f = datei(p.slice(3));
  if (!f && !path.extname(p) && p !== '/') f = datei(p.replace(/\/$/, '') + '.html');
  if (!f) { res.writeHead(404); return res.end('404'); }
  const kopf = { 'Content-Type': TYP[path.extname(f)] || 'application/octet-stream', 'Cache-Control': p.startsWith('/gebaut/') ? 'public, max-age=31536000, immutable' : 'no-store' };
  if (f.endsWith('.html') && csp()) kopf['Content-Security-Policy'] = csp();
  res.writeHead(200, kopf);
  fs.createReadStream(f).pipe(res);
}).listen(Number(process.env.PORT) || 8644, function () { console.log('vorschau ' + this.address().port + (OBEN ? ' (ausgelagerte Fassung aus ' + OBEN + ')' : '')); });
