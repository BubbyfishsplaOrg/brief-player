// Opens the real index.html and app.js in a pretend browser, with a pretend GitHub, audio player
// and iPhone voice. Nothing here touches the network.
import { readFileSync } from "node:fs";
import { webcrypto, createHash } from "node:crypto";
import { afterEach } from "node:test";
import { JSDOM } from "jsdom";

const root = new URL("../", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf8").replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, "");
const scripts = [...html.matchAll(/<script src="([\w./-]+?)(?:\?[^"]*)?"[^>]*><\/script>/g)].map((m) => m[1]);

// Closes every page after its test, also when the test fails, so no timer keeps the run waiting.
const pages = new Set();
afterEach(() => { for (const w of pages) w.close(); pages.clear(); });

export const briefId = (spoken) => createHash("sha256").update(spoken.trim()).digest("hex").slice(0, 16);

// A day as the phone would write it. daysAgo(0) is today.
export function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function makeBrief(date, spoken = `Good morning. This was written on ${date}. The end.`) {
  const texts = spoken.match(/[^.]+\./g).map((s) => s.trim());
  return {
    brief: {
      date, title: `Brief for ${date}`, generated_at: `${date}T06:40:00-06:00`, spoken,
      sections: [{ title: "Weather", items: ["Clear"] }, { title: "News", items: ["A made-up story"] }],
    },
    timing: {
      brief_id: briefId(spoken), voice: "af_heart", duration: texts.length * 10,
      chunks: texts.map((text, i) => ({ text, start: i * 10, end: i * 10 + 9 })),
    },
  };
}

// github: {brief, timing, status (e.g. 401), down (no signal), hang (never answers), noAudio}
// saved: {brief, timing} already on the phone
export async function openPlayer({ github = {}, saved = null, token = "made-up", storage = {} } = {}) {
  const dom = new JSDOM(html, { url: "https://player.example/", runScripts: "outside-only", pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  pages.add(window);
  const log = { spoken: [], requests: [], plays: 0 };

  if (token) window.localStorage.setItem("token", token);
  for (const [k, v] of Object.entries(storage)) window.localStorage.setItem(k, v);
  Object.defineProperty(window, "crypto", { value: webcrypto });
  window.TextEncoder = TextEncoder;
  window.Response = Response;
  window.Blob = Blob;
  window.matchMedia = () => ({ matches: false, addEventListener() {} });
  window.URL.createObjectURL = () => "blob:made-up";
  window.URL.revokeObjectURL = () => {};
  window.HTMLElement.prototype.scrollIntoView = function () { log.scrolls = (log.scrolls || 0) + 1; };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };

  // --- a pretend audio player that only keeps time when told to
  const audio = document.getElementById("audio");
  const clock = { t: 0, paused: true, ended: false, rate: 1, duration: NaN, allowed: true };
  const def = (name, get, set) => Object.defineProperty(audio, name, { configurable: true, get, set });
  def("currentTime", () => clock.t, (v) => { clock.t = v; clock.ended = false; });
  def("paused", () => clock.paused);
  def("ended", () => clock.ended);
  def("duration", () => clock.duration);
  def("playbackRate", () => clock.rate, (v) => { clock.rate = v; audio.dispatchEvent(new window.Event("ratechange")); });
  audio.load = () => { clock.t = 0; clock.ended = false; clock.paused = true; clock.duration = github.timing?.duration ?? saved?.timing?.duration ?? NaN; clock.rate = audio.defaultPlaybackRate || 1; };
  audio.play = () => {
    if (!clock.allowed) return Promise.reject(new Error("NotAllowedError"));
    log.plays += 1; clock.paused = false; clock.ended = false;
    queueMicrotask(() => audio.dispatchEvent(new window.Event("play")));
    return Promise.resolve();
  };
  audio.pause = () => { if (clock.paused) return; clock.paused = true; queueMicrotask(() => audio.dispatchEvent(new window.Event("pause"))); };

  // --- a pretend iPhone voice: finish() ends the line that is being said
  let line = null;
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  window.speechSynthesis = {
    getVoices: () => [], pause() {}, resume() {},
    speak(u) { line = u; log.spoken.push(u.text); },
    cancel() { line = null; },
  };

  // --- a pretend shelf for the saved copy
  const shelf = new Map();
  if (saved) {
    shelf.set("latest.json", JSON.stringify(saved.brief));
    if (saved.timing) { shelf.set("latest.timing.json", JSON.stringify(saved.timing)); shelf.set("latest.mp3", "old audio"); }
  }
  const key = (u) => u.split("/").pop();
  window.caches = {
    open: async () => ({
      put: async (u, res) => { shelf.set(key(u), await res.text()); },
      match: async (u) => (shelf.has(key(u)) ? new Response(shelf.get(key(u))) : undefined),
    }),
    delete: async () => { shelf.clear(); return true; },
  };

  // --- a pretend GitHub
  window.fetch = async (url, { signal } = {}) => {
    log.requests.push(url);
    if (!url.startsWith("https://api.github.com/")) return github.other ? github.other(url) : Promise.reject(new TypeError("no network"));
    if (github.hang) return new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("AbortError"))));
    if (github.down) throw new TypeError("no network");
    if (github.status) return new Response("{}", { status: github.status });
    const name = key(url.split("?")[0]);
    if (name === "latest.json" && github.brief) return new Response(JSON.stringify(github.brief));
    if (name === "latest.timing.json" && github.timing) return new Response(JSON.stringify(github.timing));
    if (name === "latest.mp3" && github.timing) {
      if (github.noAudio) throw new TypeError("no network");
      return new Response("audio");
    }
    return new Response("{}", { status: 404 });
  };

  for (const file of scripts) window.eval(readFileSync(new URL(file, root), "utf8"));

  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)); };
  await settle();
  const $ = (id) => document.getElementById(id);
  return {
    window, document, audio, clock, log, github, shelf, settle, $,
    status: () => $("status").textContent,
    click: async (id) => { $(id).click(); await settle(); },
    finish: async () => { const u = line; line = null; u?.onend?.(); await settle(); },
    at: async (t) => { clock.t = t; audio.dispatchEvent(new window.Event("timeupdate")); await settle(); },
    end: async () => { clock.t = clock.duration; clock.paused = true; clock.ended = true; audio.dispatchEvent(new window.Event("ended")); await settle(); },
  };
}
