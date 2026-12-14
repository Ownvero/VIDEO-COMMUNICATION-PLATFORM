// Exact, same-origin app shell only. Includes built-in examples. No shares, personal media, API calls or user data.
const name = "ownvero-__REVISION__";
const shell = [
  "/",
  "/app.js",
  "/audio-worklet.js",
  "/app.css",
  "/icon.svg",
  "/manifest.webmanifest",
  "/lens.webp",
  "/lesson-0.webp",
  "/lesson-0.webm",
  "/lesson-1.webp",
  "/lesson-1.webm",
  "/lesson-2.webp",
  "/lesson-2.webm",
  "/walkthrough.webm",
  "/walkthrough.mp4",
];
self.addEventListener("install", (e) =>
  e.waitUntil(
    caches
      .open(name)
      .then((cache) => cache.addAll(shell))
      .then(() => self.skipWaiting()),
  ),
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
      )
      .then(() => self.clients.claim()),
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
