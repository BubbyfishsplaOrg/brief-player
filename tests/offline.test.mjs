// Runs sw.js against a pretend network and a pretend cache.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const code = readFileSync(new URL("sw.js", root), "utf8").replace("REFRESH_AFTER_MS = 5000", "REFRESH_AFTER_MS = 0");
const BASE = "https://player.example/";

function phone(net) {
  const stores = new Map();
  const abs = (r) => new URL(typeof r === "string" ? r : r.url, BASE).href;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name);
    const strip = (u) => u.split("?")[0];
    return {
      put: async (r, res) => { m.set(abs(r), await res.text()); },
      match: async (r, o = {}) => { const k = [...m.keys()].find((u) => (o.ignoreSearch ? strip(u) === strip(abs(r)) : u === abs(r))); return k ? new Response(m.get(k)) : undefined; },
      keys: async () => [...m.keys()].map((url) => ({ url })),
      addAll: async (rs) => { const got = await Promise.all(rs.map((r) => net.fetch(r))); if (got.some((g) => !g.ok)) throw new TypeError("addAll"); await Promise.all(rs.map(async (r, i) => m.set(abs(r), await got[i].text()))); },
    };
  };
  const on = {};
  const self = { addEventListener: (t, f) => { on[t] = f; }, skipWaiting: async () => {}, clients: { claim: async () => {} }, location: { origin: "https://player.example" } };
  vm.runInNewContext(code, {
    self, URL, Response, setTimeout, Promise, fetch: (r) => net.fetch(r),
    Request: class { constructor(u) { this.url = new URL(u, BASE).href; } },
    caches: { open, keys: async () => [...stores.keys()], delete: async (k) => stores.delete(k) },
  });
  const fire = async (type, extra = {}) => { const waits = []; let reply; on[type]({ ...extra, waitUntil: (p) => waits.push(p), respondWith: (p) => { reply = p; } }); return { reply, done: Promise.all(waits) }; };
  return {
    stores,
    install: async () => { await (await fire("install")).done; await (await fire("activate")).done; },
    get: async (path, mode = "no-cors") => { const f = await fire("fetch", { request: { url: new URL(path, BASE).href, method: "GET", mode } }); return { text: f.reply && (await (await f.reply).text()), later: f.done, handled: !!f.reply }; },
  };
}
const server = (version) => ({ version, broken: null, async fetch(r) {
  if (this.hang) return new Promise(() => {});
  if (this.down) throw new TypeError("no network");
  const name = new URL(r.url).pathname;
  return this.broken && name.endsWith(this.broken) ? new Response("oops", { status: 500 }) : new Response(`${name} ${this.version}`);
} });

test("opens from the phone at once, even when the network never answers", async () => {
  const net = server("one");
  const p = phone(net);
  await p.install();
  net.hang = true;
  assert.equal((await p.get("./", "navigate")).text, "/ one");
  assert.equal((await p.get("app.js?v=6")).text, "/app.js one");
});

test("a new version shows the next time, all files together", async () => {
  const net = server("one");
  const p = phone(net);
  await p.install();
  net.version = "two";
  const first = await p.get("./", "navigate");
  assert.equal(first.text, "/ one");
  await first.later;
  assert.equal((await p.get("./")).text, "/ two");
  assert.equal((await p.get("app.js")).text, "/app.js two");
});

test("when one file of a new version fails, none of it is used", async () => {
  const net = server("one");
  const p = phone(net);
  await p.install();
  Object.assign(net, { version: "two", broken: "style.css" });
  await (await p.get("./", "navigate")).later;
  for (const f of ["index.html", "app.js", "style.css"]) assert.equal((await p.get(f)).text, `/${f} one`);
});

test("another icon is fetched once and then works offline", async () => {
  const net = server("one");
  const p = phone(net);
  await p.install();
  await p.get("icons/ocean-512.png");
  net.down = true;
  assert.equal((await p.get("icons/ocean-512.png")).text, "/icons/ocean-512.png one");
  assert.equal((await p.get("some/page", "navigate")).text, "/index.html one");
});

test("brief data and other sites are left alone, and old copies are cleared", async () => {
  const p = phone(server("one"));
  p.stores.set("brief-shell-v6", new Map());
  p.stores.set("brief-data-v1", new Map());
  await p.install();
  assert.equal((await p.get("https://api.github.com/x")).handled, false);
  assert.equal((await p.get("__brief/latest.json")).handled, false);
  assert.deepEqual([...p.stores.keys()].sort(), ["brief-data-v1", "brief-shell-live"]);
});

test("every file it wants exists, and the first download is small", () => {
  const files = [...code.match(/FILES = \[([\s\S]*?)\]/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((f) => f !== "./");
  let bytes = 0;
  for (const f of files) {
    assert.ok(existsSync(new URL(f, root)), f);
    bytes += readFileSync(new URL(f, root)).length;
  }
  assert.ok(bytes < 300_000, `${bytes} bytes`);
});
