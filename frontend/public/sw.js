// Self-destroying service worker: there is no offline cache anymore.
// Existing clients update to this worker on their next visit; it
// deletes every cache, unregisters itself, and reloads open pages
// once so they run fresh from the network. New clients never
// register a service worker at all.
self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys();
      await Promise.allSettled(cacheNames.map((name) => caches.delete(name)));
      await self.registration.unregister();
      const clients = await self.clients.matchAll({ type: "window" });
      await Promise.allSettled(
        clients.map((client) => client.navigate(client.url)),
      );
    })(),
  );
});
