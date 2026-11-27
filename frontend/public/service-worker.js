const CACHE_NAME = "zamq-clinic-shell-v2";
const CORE_FILES = ["/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const page = await fetch("/", { cache: "reload" });
    if (!page.ok) throw new Error("Unable to cache the application shell");
    await cache.put("/", page.clone());
    await cache.addAll(CORE_FILES);

    const html = await page.text();
    const paths = Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g), (match) => match[1]);
    const assets = paths
      .map((path) => new URL(path, self.location.origin))
      .filter((url) => url.origin === self.location.origin && /\.(?:js|css)$/.test(url.pathname));
    await Promise.all(assets.map(async (url) => {
      const response = await fetch(url.href, { cache: "reload" });
      if (!response.ok) throw new Error(`Unable to cache ${url.pathname}`);
      await cache.put(url.href, response);
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith("zamq-clinic-") && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    const refresh = caches.open(CACHE_NAME).then(async (cache) => {
      const response = await fetch(request);
      if (response.ok) await cache.put("/", response.clone());
      return response;
    });
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match("/");
      return cached || refresh;
    }).catch(() => refresh));
    event.waitUntil(refresh.then(() => undefined).catch(() => undefined));
    return;
  }

  if (request.destination === "script" || request.destination === "style" ||
      request.destination === "font" || url.pathname === "/manifest.webmanifest" ||
      url.pathname === "/icon.svg" || url.pathname.startsWith("/assets/")) {
    const refresh = caches.open(CACHE_NAME).then(async (cache) => {
      const response = await fetch(request);
      if (response.ok && response.type === "basic") await cache.put(request, response.clone());
      return response;
    });
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => {
      const cached = await cache.match(request, { ignoreVary: true });
      return cached || refresh;
    }).catch(() => refresh));
    event.waitUntil(refresh.then(() => undefined).catch(() => undefined));
  }
});
