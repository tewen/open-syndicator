// SPDX-License-Identifier: AGPL-3.0-only
/* global self, caches, fetch, URL, Response */
/*
 * Open Syndicator service worker.
 *
 * Caches ONLY the static app shell: hashed build assets under /_next/static/, icons, and a static
 * offline page. It never caches API responses (/api/*), page HTML, RSC payloads, documents or any
 * other financial or personal data. Those always go to the network.
 */
const VERSION = "v1";
const CACHE = `os-shell-${VERSION}`;
const PRECACHE = ["/offline.html", "/icons/icon.svg", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith("os-shell-") && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function isShellAsset(url) {
  return (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/offline.html"
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept API traffic.
  if (url.pathname.startsWith("/api/")) return;

  if (isShellAsset(url)) {
    // Hashed, immutable assets: cache-first.
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        const res = await fetch(request);
        if (res.ok && res.type === "basic") cache.put(request, res.clone());
        return res;
      }),
    );
    return;
  }

  if (request.mode === "navigate") {
    // Pages are always fetched from the network (they may contain personal data). When offline,
    // show the static offline page instead; the page itself is never cached.
    event.respondWith(
      fetch(request).catch(() => caches.match("/offline.html").then((r) => r || Response.error())),
    );
  }
  // Everything else: default network behaviour, no caching.
});
