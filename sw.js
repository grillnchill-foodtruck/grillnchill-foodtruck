/* ====================================================================
   GRILL'N CHILL – Service Worker
   Macht die Seite installierbar & offline-fähig.

   WICHTIG zur Strategie (nach Bugfix):
   - HTML, JS (index.html, i18n.js): IMMER Network-First.
     Code-Dateien dürfen NIE veraltet aus dem Cache kommen, sonst
     passen index.html und i18n.js nicht zusammen → Fehler.
   - /gebaut/<name>.<hash>.js|css (ausgelagerter Code der Startseite,
     werkzeug/auslagern.js): Cache-First. Der Hash im Namen ändert sich
     mit jedem neuen Inhalt, ein Treffer im Cache stimmt also immer. Neue
     Stände verdrängen ältere derselben Datei.
   - Bilder/Icons: Stale-While-Revalidate (ändern sich selten, dürfen
     aus dem Cache kommen).
   - Google-Bewertungen (/google-reviews): Stale-While-Revalidate.
   - Netlify Functions / externe APIs: NIE cachen.
   ==================================================================== */

// Bei jedem Deploy mit Code-Änderung hochzählen!
const CACHE_VERSION = 'gnc-v255';
const CACHE_NAME = `grillnchill-${CACHE_VERSION}`;

// Nur unkritische, statische Assets vorladen (KEIN HTML/JS – die kommen frisch)
const PRECACHE_URLS = [
  '/fonts/bowlby-one-latin-400-normal.woff2',
  '/fonts/inter-latin-400-normal.woff2',
  '/fonts/inter-latin-500-normal.woff2',
  '/fonts/inter-latin-600-normal.woff2',
  '/fonts/inter-latin-700-normal.woff2',
  '/fonts/inter-latin-800-normal.woff2',
  '/logo.png',
  '/icon-192.png',
  '/icon-512.png',
  '/manifest.webmanifest',
];

// /gebaut/start-1.6bce7f2f74.js -> /gebaut/start-1.js (gleiche Datei, anderer Stand)
function gebautStamm(pfad) {
  const m = /^(\/gebaut\/.+)\.[0-9a-f]{10}\.(js|css)$/.exec(pfad);
  return m ? m[1] + '.' + m[2] : null;
}

// Code-Dateien, die IMMER frisch aus dem Netz geladen werden
function isCodeFile(url) {
  return url.pathname === '/' ||
         url.pathname.endsWith('.html') ||
         url.pathname.endsWith('.js') ||
         url.pathname.endsWith('.css');   // seitenkopf.css: neue Stile gleich beim ersten Aufruf
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k.startsWith('grillnchill-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Google-Bewertungen: Stale-While-Revalidate. Die letzte Antwort kommt sofort
  // aus dem Cache, im Hintergrund holt der Worker die frische für das nächste
  // Mal. Die Funktion cached ohnehin 24 h, die Liste muss nicht warten.
  if (url.hostname === self.location.hostname && (url.pathname.startsWith('/google-reviews') || url.pathname === '/.netlify/functions/google-reviews')) {
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      const alt = await cache.match(request);
      const frisch = fetch(request).then((res) => {
        if (res && res.ok) cache.put(request, res.clone());
        return res;
      }).catch(() => alt || Response.error());
      if (alt) { event.waitUntil(frisch.catch(() => {})); return alt; }
      return frisch;
    }));
    return;
  }

  // NIE cachen: Netlify Functions, SumUp, externe Domains (immer Netzwerk)
  if (
    url.pathname.startsWith('/.netlify/') ||
    url.pathname.startsWith('/sumup-checkout') ||
    url.pathname.startsWith('/send-email') ||
    url.pathname.startsWith('/status-update') ||
    url.pathname.startsWith('/shop-status') ||
    url.pathname.startsWith('/wallet-pass') ||   // persönliche Pässe: nie cachen
    url.pathname.startsWith('/track') ||
    url.pathname.startsWith('/push-subscribe') ||
    url.pathname.startsWith('/push-send') ||
    url.pathname.startsWith('/voucher-check') ||
    url.pathname.startsWith('/retarget-optout') ||
    // Login-Loop: Safari fragt Videos in Teilen ab (Range), das kann nur das Netz
    /^\/hero\/login-loop\.(mp4|webm)$/.test(url.pathname) ||
    url.hostname !== self.location.hostname
  ) {
    return; // normaler Netzwerk-Request
  }

  // Ausgelagerter Code mit Hash im Namen: CACHE-FIRST. Beim Speichern eines
  // neuen Stands fliegen ältere Stände derselben Datei raus, sonst sammelte
  // sich je Deploy rund 1 MB im Cache.
  if (gebautStamm(url.pathname)) {
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      const treffer = await cache.match(request);
      if (treffer) return treffer;
      const res = await fetch(request);
      if (res && res.status === 200) {
        const kopie = res.clone();
        const stamm = gebautStamm(url.pathname);
        event.waitUntil(cache.keys()
          .then((keys) => Promise.all(keys
            .filter((k) => { const p = new URL(k.url).pathname; return p !== url.pathname && gebautStamm(p) === stamm; })
            .map((k) => cache.delete(k))))
          .then(() => cache.put(request, kopie))
          .catch(() => {}));
      }
      return res;
    }));
    return;
  }

  // HTML + JS: NETWORK-FIRST (Code immer aktuell, Cache nur Offline-Fallback)
  if (isCodeFile(url) || request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() =>
          caches.match(request)
            // Seite mit Suchteil (/cockpit?app=1): genau der Pfad ohne Suchteil (/cockpit, / bei der Startseite), nur als HTML.
            // Nie die Antwort eines anderen Suchteils.
            .then((r) => r || (request.mode === 'navigate'
              ? caches.match(url.origin + url.pathname).then((h) => (h && /text\/html/i.test(h.headers.get('content-type') || '') ? h : null))
              : null))
            .then((r) => r || caches.match('/index.html'))
        )
    );
    return;
  }

  // Bilder/Icons/sonstiges: Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});

// Push-Benachrichtigungen (für später)
self.addEventListener('push', (event) => {
  let data = { title: 'Grilln Chill', body: 'Es gibt Neuigkeiten vom Foodtruck.' };
  try { if (event.data) data = event.data.json(); } catch (e) {}
  event.waitUntil(
    self.registration.showNotification(data.title || 'Grilln Chill', {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.includes(target) && 'focus' in c) return c.focus();
      }
      if (clients.openWindow) return clients.openWindow(target);
    })
  );
});
