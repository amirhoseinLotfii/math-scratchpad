/* Minimal offline app shell for Math Scratchpad.
 * Same-origin GET responses are cached so the notebook opens without a network
 * after the first online visit. Cross-origin traffic (Google, Worker, Notion)
 * is never intercepted, and no request data is stored. Cache cleanup touches
 * only this app's own math-scratchpad-* caches, never other caches on the origin.
 */
const CACHE = 'math-scratchpad-shell-v1';
const CACHE_PREFIX = 'math-scratchpad-';
const APP_SHELL_PATHS = ['.', 'index.html'];

async function precacheBuildAssets(cache) {
  // The HTML shell references hashed /assets/ files; cache them at install so a
  // single online visit is enough for a fully working offline reload.
  const shell = await cache.match(new URL('index.html', self.registration.scope).href);
  if (!shell) return;
  const html = await shell.text();
  const urls = new Set();
  for (const match of html.matchAll(/(?:src|href)="((?:\.\/)?assets\/[^"]+)"/g)) {
    const url = new URL(match[1], self.registration.scope);
    if (url.origin === self.location.origin) urls.add(url.href);
  }
  await Promise.allSettled([...urls].map(url => cache.add(url)));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await Promise.allSettled(APP_SHELL_PATHS.map(path => cache.add(new URL(path, self.registration.scope).href)));
    await precacheBuildAssets(cache);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== CACHE && key.startsWith(CACHE_PREFIX)).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function cacheFirst(request) {
  const cached = await caches.match(request, { ignoreVary: true }) ?? await caches.match(request.url, { ignoreVary: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    const cache = await caches.open(CACHE);
    cache.put(request, response.clone());
  }
  return response;
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreVary: true }) ?? await cache.match(request.url, { ignoreVary: true });
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await cache.match(new URL('index.html', self.registration.scope).href, { ignoreVary: true });
      if (shell) return shell;
    }
    throw new Error('Offline and not cached.');
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Hashed build output and fonts are immutable: cache-first.
  event.respondWith(url.pathname.includes('/assets/') ? cacheFirst(request) : networkFirst(request));
});
