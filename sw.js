// Opens the app from the copy on this phone, at once, with or without signal. Shortly after, it
// fetches the whole app again and swaps the copy only when every file arrived, so the page, the
// code and the styles always belong together. A new version shows the next time you open the app.
// There is no version number to bump.
//
// Brief data is never fetched through here: the page talks to api.github.com directly and keeps
// its own saved copy.
const LIVE = "brief-shell-live";
const NEXT = "brief-shell-next";
const EXTRA = "brief-shell-extra"; // icons you picked and other files, kept once they've been used
const REFRESH_AFTER_MS = 5000; // the page has everything it needs by then
const FILES = [
  "./", "index.html", "style.css", "app.js", "manifest.webmanifest",
  "fonts/atkinson-hyperlegible-next-latin-400-normal.woff2",
  "fonts/atkinson-hyperlegible-next-latin-700-normal.woff2",
  "fonts/newsreader-latin-400-normal.woff2",
  "fonts/newsreader-latin-500-normal.woff2",
  "icons/scout-180.png", "icons/scout-512.png",
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function refresh() {
  const next = await caches.open(NEXT);
  // Fails as a whole when one file fails, and then the copy stays as it was.
  await next.addAll(FILES.map((f) => new Request(f, { cache: "no-cache" })));
  const live = await caches.open(LIVE);
  for (const req of await next.keys()) await live.put(req, await next.match(req));
  await caches.delete(NEXT);
}

self.addEventListener("install", (e) => {
  e.waitUntil(refresh().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("brief-shell-") && ![LIVE, EXTRA].includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function answer(req) {
  const live = await caches.open(LIVE);
  const saved = await live.match(req, { ignoreSearch: true });
  if (saved) return saved;
  const extra = await caches.open(EXTRA);
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res.ok) await extra.put(req, res.clone());
    return res;
  } catch (err) {
    const kept = (await extra.match(req)) || (req.mode === "navigate" && (await live.match("index.html")));
    if (kept) return kept;
    throw err;
  }
}

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.includes("/__brief/")) return;
  e.respondWith(answer(e.request));
  if (e.request.mode === "navigate") e.waitUntil(sleep(REFRESH_AFTER_MS).then(refresh).catch(() => {}));
});
