// Exact, same-origin app shell only. No shares, media, API calls or user data.
const name = "ownvero-__REVISION__";
const shell = [
  "/",
  "/app.js",
  "/app.css",
  "/icon.svg",
  "/manifest.webmanifest",
  "/ribbon.svg",
];
self.addEventListener("install", (e) =>
  e.waitUntil(caches.open(name).then((cache) => cache.addAll(shell))),
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("ownvero-") && k !== name)
            .map((k) => caches.delete(k)),
        ),
      ),
  ),
);
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (
    e.request.method !== "GET" ||
    url.origin !== location.origin ||
    url.search ||
    !shell.includes(url.pathname)
  )
    return;
  e.respondWith(
    caches
      .open(name)
      .then(
        async (cache) => (await cache.match(e.request)) || fetch(e.request),
      ),
  );
});
