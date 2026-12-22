// Morning Brief player: downloads the newest brief from a private GitHub repo with a read-only
// token kept on this device, and plays the natural-voice audio made for it. If that audio isn't
// ready yet, it reads the brief with the iPhone's built-in voice instead.
"use strict";

const API = "https://api.github.com";
const DEFAULT_REPO = "Bubbyfishspla/morning-brief";
const DATA_CACHE = "brief-data-v1";
const RECHECK_MS = 30000;
const RECHECK_LIMIT = 20; // about 10 minutes of waiting for the audio
const WAIT_TEXT_MS = 8000; // weak signal: give up and use the saved copy
const WAIT_AUDIO_MS = 25000;
const CHUNK_CHARS = 220; // must match tts/make_audio.py in the brief repo
const SPEEDS = [1, 1.15, 1.3, 1.5];
const PLACE_KEEPS_MS = 12 * 3600000; // pick up where you stopped on the same day, not tomorrow

const ICONS = [
  { id: "scout", name: "Scout" },
  { id: "sunrise", name: "Sunrise" },
  { id: "waves", name: "Waves" },
  { id: "night", name: "Night" },
  { id: "ocean", name: "Ocean" },
  { id: "mono", name: "Mono" },
  { id: "play", name: "Play" },
];

const $ = (id) => document.getElementById(id);
const audio = $("audio");

const store = {
  get spot() { try { const s = JSON.parse(localStorage.getItem("spot")); return s && isFinite(s.lat) && isFinite(s.lon) ? s : null; } catch { return null; } },
  set spot(v) { v ? localStorage.setItem("spot", JSON.stringify(v)) : localStorage.removeItem("spot"); },
  get repo() { return localStorage.getItem("repo") || DEFAULT_REPO; },
  set repo(v) { localStorage.setItem("repo", v); },
  get token() { return localStorage.getItem("token") || ""; },
  set token(v) { v ? localStorage.setItem("token", v) : localStorage.removeItem("token"); },
  get icon() { const v = localStorage.getItem("icon"); return ICONS.some((i) => i.id === v) ? v : "scout"; },
  set icon(v) { localStorage.setItem("icon", v); },
  get rate() { return parseFloat(localStorage.getItem("rate") || "1.05"); },
  set rate(v) { localStorage.setItem("rate", String(v)); },
  get speed() { const v = parseFloat(localStorage.getItem("speed")); return SPEEDS.includes(v) ? v : 1; },
  set speed(v) { localStorage.setItem("speed", String(v)); },
  get place() { try { return JSON.parse(localStorage.getItem("place")) || null; } catch { return null; } },
  set place(v) { v ? localStorage.setItem("place", JSON.stringify(v)) : localStorage.removeItem("place"); },
};

const state = {
  brief: null,
  timing: null, // natural-voice timing, only when it matches the brief
  chunks: [], // [{text, start, end}] (times only in natural mode)
  mode: "none", // natural | apple | none
  current: -1,
  audioUrl: null,
  rechecks: 0,
  recheckTimer: null,
  apple: { index: 0, speaking: false, paused: false, utterance: null },
  pending: null, // {brief, timing, blob} that arrived while something was playing
  notice: null, // the spoken "This is Thursday's brief." before an old brief starts
  alerts: { list: [], at: 0 }, // active weather alerts, and when they were checked
};

// ---------------------------------------------------------------- helpers

function setStatus(text, warn = false) {
  const el = $("status");
  el.textContent = text || "";
  el.classList.toggle("warn", warn);
}

function fmt(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// How many days old a brief is, by the phone's own calendar. 0 for today, unknown and future dates.
function daysOld(brief) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((brief && brief.date) || "");
  if (!m) return 0;
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today - Date.UTC(+m[1], m[2] - 1, +m[3])) / 86400000));
}

// "This is Thursday's brief." or "" when it's today's.
function oldLine(brief) {
  const days = daysOld(brief);
  if (!days) return "";
  const date = new Date(`${brief.date}T12:00:00`);
  return days < 7
    ? `This is ${date.toLocaleDateString("en-US", { weekday: "long" })}'s brief.`
    : `This brief is from ${date.toLocaleDateString("en-US", { month: "long", day: "numeric" })}.`;
}

function timeOfDay() {
  const h = new Date().getHours();
  document.body.classList.remove("day", "dusk", "night");
  if (h >= 11 && h < 17) document.body.classList.add("day");
  else if (h >= 17 && h < 21) document.body.classList.add("dusk");
  else if (h >= 21 || h < 5) document.body.classList.add("night");
  return h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 17 ? "Good afternoon" : h >= 17 && h < 22 ? "Good evening" : "Good night";
}

function clean(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*#`>_]+/g, "")
    .split(/\s+/).filter(Boolean).join(" ");
}

function splitChunks(text, limit = CHUNK_CHARS) {
  const sentences = clean(text).split(/(?<=[.!?…])["')\]]*\s+/);
  const chunks = [];
  let cur = "";
  for (let s of sentences) {
    s = s.trim();
    if (!s) continue;
    if (cur && cur.length + 1 + s.length > limit) { chunks.push(cur); cur = s; }
    else cur = (cur + " " + s).trim();
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function briefId(spoken) {
  const bytes = new TextEncoder().encode(spoken.trim());
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

// ---------------------------------------------------------------- GitHub + offline copy

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function ghFile(path, kind) {
  const url = `${API}/repos/${store.repo}/contents/${path}?ref=main`;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), kind === "json" ? WAIT_TEXT_MS : WAIT_AUDIO_MS);
  try {
    const res = await fetch(url, {
      cache: "no-store",
      signal: stop.signal,
      headers: {
        Authorization: `Bearer ${store.token}`,
        Accept: "application/vnd.github.raw+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!res.ok) throw new HttpError(res.status, `GitHub answered ${res.status} for ${path}`);
    if (kind === "json") return await res.json();
    // GitHub labels raw files with its own media type; Safari needs to be told this is an mp3.
    return new Blob([await res.arrayBuffer()], { type: "audio/mpeg" });
  } finally {
    clearTimeout(timer);
  }
}

async function saveCopy(name, body, type) {
  try {
    const cache = await caches.open(DATA_CACHE);
    await cache.put(`./__brief/${name}`, new Response(body, { headers: { "Content-Type": type } }));
  } catch { /* storage full or unavailable: the copy is only a convenience */ }
}

async function loadCopy(name, kind) {
  try {
    const cache = await caches.open(DATA_CACHE);
    const res = await cache.match(`./__brief/${name}`);
    if (!res) return null;
    return kind === "json" ? res.json() : res.blob();
  } catch { return null; }
}

async function savedBrief() {
  const brief = await loadCopy("latest.json", "json");
  if (!brief) return null;
  let timing = await loadCopy("latest.timing.json", "json");
  let blob = null;
  if (timing && timing.brief_id === (await briefId(brief.spoken || ""))) blob = await loadCopy("latest.mp3", "blob");
  if (!blob) timing = null;
  return { brief, timing, blob };
}

// ---------------------------------------------------------------- loading

async function load({ quiet = false } = {}) {
  if (!store.token) return showSample();
  $("welcome").hidden = true;
  $("refresh").classList.add("spin");
  if (!state.brief) {
    // Show the saved copy right away, so weak signal never means an empty screen.
    const saved = await savedBrief();
    if (saved && !state.brief) {
      show(saved.brief, saved.timing, saved.blob, "");
      // An old one waits for the check, or a quick tap on Play would start last week's news.
      if (daysOld(saved.brief)) $("play").disabled = true;
    }
  }
  if (!quiet) setStatus(state.brief ? "Checking for a newer brief…" : "Checking for your brief…");
  let brief, timing = null, blob = null, trouble = "";
  try {
    brief = await ghFile("briefs/latest.json", "json");
    try {
      timing = await ghFile("briefs/latest.timing.json", "json");
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    if (timing && timing.brief_id === (await briefId(brief.spoken || ""))) {
      const same = state.timing && state.timing.brief_id === timing.brief_id && state.audioUrl;
      if (!same) {
        try {
          blob = await ghFile("briefs/latest.mp3", "blob");
        } catch (e) {
          if (e instanceof HttpError && e.status !== 404) throw e;
          timing = null; // the words made it but the audio didn't: today's brief in the iPhone voice beats an old one
        }
      }
    } else {
      timing = null;
    }
    await saveCopy("latest.json", JSON.stringify(brief), "application/json");
    if (timing && blob) {
      await saveCopy("latest.timing.json", JSON.stringify(timing), "application/json");
      await saveCopy("latest.mp3", blob, "audio/mpeg");
    }
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 0;
    trouble = status === 401 ? "token" : status === 403 || status === 404 ? "access" : "offline";
    const saved = await savedBrief();
    if (!saved) {
      $("refresh").classList.remove("spin");
      showEmpty();
      tell(trouble);
      return;
    }
    ({ brief, timing, blob } = saved);
  }
  $("refresh").classList.remove("spin");
  show(brief, timing, blob, trouble);
  $("play").disabled = state.mode === "none";
}

// What the line at the top says: what went wrong, whether this brief is old, and the voice.
function tell(trouble) {
  const old = oldLine(state.brief);
  const say = {
    token: "GitHub no longer accepts your token. It has probably expired. Paste a new one in Settings.",
    access: "Your token can't open the brief repository. In Settings, check which repository it can read.",
    offline: state.brief ? "Can't reach GitHub right now." : "Can't reach GitHub right now, and there's no saved brief yet.",
  }[trouble] || "";
  const which = !state.brief ? ""
    : old ? `${old}${trouble ? "" : [0, 6].includes(new Date().getDay()) ? " It's the newest one." : " Today's isn't here yet."}`
    : trouble ? "Today's brief is saved on this phone." : "";
  $("fix-token").hidden = trouble !== "token" && trouble !== "access";
  setStatus([say, which, trouble || old ? "" : statusLine()].filter(Boolean).join(" "),
    trouble === "token" || trouble === "access" || !!old || !state.brief || (!trouble && state.mode === "apple"));
}

function showEmpty() {
  $("title").textContent = "Your brief";
  $("subtitle").textContent = "";
  $("play").disabled = true;
  $("reading-card").hidden = true;
  $("sections").replaceChildren();
}

function show(brief, timing, blob, trouble) {
  const isNew = !state.brief || state.brief.generated_at !== brief.generated_at || state.brief.spoken !== brief.spoken;
  const audioArrived = timing && (!state.timing || state.timing.brief_id !== timing.brief_id);
  const busy = isPlaying();

  if (!isNew && !audioArrived) {
    tell(trouble);
    scheduleRecheck();
    return;
  }
  if (busy) {
    // Never cut off what is being read. The new one is used the next time Play is pressed.
    state.pending = { brief, timing, blob };
    setStatus(`${isNew ? "A newer brief" : "The natural voice"} is ready. It starts the next time you press Play.`);
    return;
  }
  stopAll();
  state.pending = null;
  state.brief = brief;
  $("title").textContent = brief.title || "Your brief";
  const date = brief.date ? new Date(`${brief.date}T12:00:00`) : null;
  $("subtitle").textContent = date && !isNaN(date)
    ? date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
    : "";
  renderSections(brief.sections || []);
  useAudio(timing, blob);
  tell(trouble);
  scheduleRecheck();
}

function usePending() {
  const p = state.pending;
  if (!p) return;
  state.pending = null;
  show(p.brief, p.timing, p.blob, "");
}

function useAudio(timing, blob) {
  if (state.audioUrl && (!timing || blob)) { URL.revokeObjectURL(state.audioUrl); state.audioUrl = null; }
  if (timing && (blob || state.audioUrl)) {
    if (blob) {
      state.audioUrl = URL.createObjectURL(blob);
      audio.src = state.audioUrl;
      audio.load();
    }
    state.timing = timing;
    state.mode = "natural";
    state.chunks = timing.chunks.map((c) => ({ ...c }));
    audio.playbackRate = audio.defaultPlaybackRate = store.speed;
  } else {
    state.timing = null;
    state.mode = state.brief && state.brief.spoken ? "apple" : "none";
    state.chunks = state.brief ? splitChunks(state.brief.spoken || "").map((text) => ({ text })) : [];
    audio.removeAttribute("src");
  }
  state.current = -1;
  $("play").disabled = state.mode === "none";
  $("voice-label").textContent = state.mode === "natural" ? "Natural voice" : state.mode === "apple" ? "iPhone voice" : "";
  $("total").textContent = state.mode === "natural" ? fmt(timing.duration) : "";
  $("elapsed").textContent = state.mode === "natural" ? "0:00" : "";
  $("fill").style.width = "0%";
  renderReading();
  renderParts();
  updateMediaSession();
  goToPlace();
}

function statusLine() {
  if (state.mode === "natural") return "";
  if (state.mode === "apple") return "The natural voice isn't ready yet, so Play uses the iPhone voice. The app checks again every 30 seconds.";
  return "This brief has nothing to read aloud.";
}

function scheduleRecheck() {
  clearTimeout(state.recheckTimer);
  if ((state.mode !== "apple" && !daysOld(state.brief)) || state.rechecks >= RECHECK_LIMIT || document.hidden) return;
  state.recheckTimer = setTimeout(() => { state.rechecks += 1; load({ quiet: true }); }, RECHECK_MS);
}

// ---------------------------------------------------------------- rendering

function renderSections(sections) {
  const wrap = $("sections");
  wrap.replaceChildren();
  for (const sec of sections) {
    if (!sec || !Array.isArray(sec.items) || !sec.items.length) continue;
    const card = document.createElement("section");
    card.className = "section";
    const h = document.createElement("h2");
    h.textContent = String(sec.title || "");
    const ul = document.createElement("ul");
    for (const item of sec.items) {
      const li = document.createElement("li");
      li.textContent = String(item);
      ul.append(li);
    }
    card.append(h, ul);
    wrap.append(card);
  }
}

// While you scroll around yourself, the page doesn't pull you back to the part being read.
const HANDS_OFF_MS = 6000;
let lastTouch = 0;
for (const type of ["touchmove", "wheel"]) window.addEventListener(type, () => { lastTouch = Date.now(); }, { passive: true });

function renderReading() {
  const box = $("reading");
  box.replaceChildren();
  state.chunks.forEach((c, i) => {
    // A real button inside each paragraph, so VoiceOver, Switch Control and a keyboard can use it.
    const p = document.createElement("p");
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = c.text;
    b.addEventListener("click", () => jumpTo(i, true));
    p.append(b);
    box.append(p);
  });
  $("reading-card").hidden = state.chunks.length === 0;
  updateSeek();
}

// ---------------------------------------------------------------- sections, speed, your place

// Where School, Mail, News... start. Older briefs don't say, and then there are no buttons.
function parts() {
  const list = state.mode === "natural" && state.timing && state.timing.parts;
  return Array.isArray(list) && list.length > 1 ? list.filter((p) => p && isFinite(p.start)) : [];
}

function currentPart(t = audio.currentTime) {
  return parts().findLastIndex((p) => t + 0.05 >= p.start);
}

function renderParts() {
  const row = $("parts");
  row.replaceChildren();
  $("ticks").replaceChildren();
  parts().forEach((p, i) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip";
    b.textContent = String(p.title || `Part ${i + 1}`);
    b.addEventListener("click", () => { audio.currentTime = p.start; markPart(); play(); });
    li.append(b);
    row.append(li);
    if (i && state.timing.duration) {
      const tick = document.createElement("i");
      tick.style.left = `${(p.start / state.timing.duration) * 100}%`;
      $("ticks").append(tick);
    }
  });
  markPart();
}

function markPart() {
  const now = currentPart();
  const row = $("parts");
  [...row.querySelectorAll(".chip")].forEach((b, i) => {
    if (i !== now) return b.removeAttribute("aria-current");
    if (b.hasAttribute("aria-current")) return;
    b.setAttribute("aria-current", "true");
    row.scrollLeft = b.offsetLeft - row.offsetLeft - 60; // keep the section before it in view
  });
}

// One press of Next skips the rest of the mail and starts the news. Without sections it moves on
// by a few sentences, as before.
function skip(step) {
  const list = parts();
  if (!list.length) {
    const i = currentIndex();
    const inside = state.mode === "natural" && state.chunks[i] && audio.currentTime - state.chunks[i].start > 2;
    return jumpTo(step < 0 && inside ? i : i + step, isPlaying());
  }
  const now = Math.max(0, currentPart());
  const inside = audio.currentTime - list[now].start > 2;
  const to = step < 0 && inside ? now : Math.max(0, now + step);
  if (to >= list.length) return;
  audio.currentTime = list[to].start;
  markPart();
}

function showSpeed() {
  $("speed").textContent = `${store.speed}×`;
  $("speed").setAttribute("aria-label", `Speed ${store.speed}. Tap to change.`);
}

$("speed").addEventListener("click", () => {
  store.speed = SPEEDS[(SPEEDS.indexOf(store.speed) + 1) % SPEEDS.length];
  audio.playbackRate = audio.defaultPlaybackRate = store.speed;
  showSpeed();
});
showSpeed();

function savePlace() {
  if (state.mode !== "natural" || !state.timing) return;
  const t = audio.currentTime;
  store.place = t > 5 && t < state.timing.duration - 5 ? { id: state.timing.brief_id, t: Math.round(t), at: Date.now() } : null;
}

audio.addEventListener("pause", savePlace);
audio.addEventListener("ended", () => { store.place = null; });

function goToPlace() {
  const p = store.place;
  if (state.mode !== "natural" || !p || p.id !== state.timing.brief_id || Date.now() - p.at > PLACE_KEEPS_MS) return;
  audio.currentTime = Math.max(0, p.t - 2); // two seconds back, to pick up the thread
  $("elapsed").textContent = fmt(audio.currentTime);
  $("fill").style.width = `${(audio.currentTime / state.timing.duration) * 100}%`;
  markPart();
}

function highlight(i) {
  if (i === state.current) return;
  state.current = i;
  // The iPhone voice has no timeline, so the bar shows how many parts have been read.
  if (state.mode === "apple" && state.chunks.length) {
    $("fill").style.width = `${Math.max(0, Math.min(1, i / state.chunks.length)) * 100}%`;
  }
  const ps = $("reading").children;
  for (let k = 0; k < ps.length; k++) {
    ps[k].classList.toggle("now", k === i);
    ps[k].classList.toggle("done", k < i);
    if (k === i) ps[k].firstChild.setAttribute("aria-current", "true");
    else ps[k].firstChild.removeAttribute("aria-current");
  }
  if (i >= 0 && ps[i] && document.visibilityState === "visible" && Date.now() - lastTouch > HANDS_OFF_MS) {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    ps[i].scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
  }
}

function setPlayingUi(playing) {
  for (const b of [$("play"), $("car-play")]) {
    b.classList.toggle("playing", playing);
    b.setAttribute("aria-label", playing ? "Pause" : "Play");
  }
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
}

// ---------------------------------------------------------------- natural voice (mp3)

audio.addEventListener("timeupdate", () => {
  if (state.mode !== "natural") return;
  const t = audio.currentTime;
  const d = audio.duration || (state.timing && state.timing.duration) || 0;
  $("elapsed").textContent = fmt(t);
  $("fill").style.width = d ? `${Math.min(100, (t / d) * 100)}%` : "0%";
  let idx = -1;
  for (let i = 0; i < state.chunks.length; i++) if (t + 0.05 >= state.chunks[i].start) idx = i;
  highlight(idx);
  markPart();
  if (!audio.paused && Math.abs(t - (store.place ? store.place.t : 0)) >= 5) savePlace();
  if ("mediaSession" in navigator && navigator.mediaSession.setPositionState && isFinite(d) && d > 0) {
    try { navigator.mediaSession.setPositionState({ duration: d, position: Math.min(t, d), playbackRate: audio.playbackRate }); } catch {}
  }
});
audio.addEventListener("play", () => setPlayingUi(true));
audio.addEventListener("pause", () => { if (!state.notice) setPlayingUi(false); });
audio.addEventListener("ended", () => { setPlayingUi(false); highlight(state.chunks.length); usePending(); });
audio.addEventListener("error", () => {
  if (state.mode === "natural" && audio.getAttribute("src")) setStatus("The audio file wouldn't play. Tap the refresh button to download it again.", true);
});

// ---------------------------------------------------------------- iPhone voice fallback

function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.startsWith("en"));
  const rank = (v) => (/premium/i.test(v.name) ? 3 : /enhanced/i.test(v.name) ? 2 : v.localService ? 1 : 0);
  voices.sort((a, b) => rank(b) - rank(a) || (b.lang === "en-US") - (a.lang === "en-US"));
  return voices[0] || null;
}

function speakFrom(index) {
  speechSynthesis.cancel();
  const a = state.apple;
  a.index = index;
  if (index >= state.chunks.length) {
    a.speaking = false;
    setPlayingUi(false);
    highlight(state.chunks.length);
    usePending();
    return;
  }
  const old = index === 0 ? `${firstWords()} ` : "";
  const u = new SpeechSynthesisUtterance((old + state.chunks[index].text).trim());
  const v = pickVoice();
  if (v) u.voice = v;
  u.rate = Math.min(2, store.rate * store.speed);
  u.onend = () => { if (a.utterance === u && a.speaking && !a.paused) speakFrom(index + 1); };
  u.onerror = () => { if (a.utterance === u) { a.speaking = false; setPlayingUi(false); } };
  a.utterance = u;
  a.speaking = true;
  a.paused = false;
  highlight(index);
  setPlayingUi(true);
  speechSynthesis.speak(u);
}

// ---------------------------------------------------------------- weather alerts, checked now

// The brief is written hours before you drive. This asks the National Weather Service directly,
// each time the app opens and when Play is pressed. The place never leaves this phone except to them.
const ALERTS_API = "https://api.weather.gov/alerts/active";
const ALERTS_KEEP_MS = 5 * 60000;
const SEVERITY = ["Extreme", "Severe", "Moderate", "Minor"];

function untilText(iso) {
  const end = iso ? new Date(iso) : null;
  if (!end || isNaN(end)) return "";
  const time = end.toLocaleTimeString("en-US", { hour: "numeric", ...(end.getMinutes() ? { minute: "2-digit" } : {}) });
  const today = end.toDateString() === new Date().toDateString();
  return ` until ${time}${today ? "" : ` ${end.toLocaleDateString("en-US", { weekday: "long" })}`}`;
}

async function checkAlerts() {
  const spot = store.spot;
  if (!spot || Date.now() - state.alerts.at < ALERTS_KEEP_MS) return;
  state.alerts.at = Date.now();
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 6000);
  try {
    const res = await fetch(`${ALERTS_API}?point=${spot.lat},${spot.lon}`, { headers: { Accept: "application/geo+json" }, signal: stop.signal });
    if (!res.ok) throw new Error(String(res.status));
    const seen = new Set();
    state.alerts.list = (await res.json()).features
      .map((f) => f.properties)
      .filter((p) => p && p.event && p.status === "Actual" && !(new Date(p.ends || p.expires) <= new Date()))
      .sort((a, b) => (SEVERITY.indexOf(a.severity) + 9) % 9 - (SEVERITY.indexOf(b.severity) + 9) % 9)
      .filter((p) => !seen.has(p.event) && seen.add(p.event))
      .slice(0, 2)
      .map((p) => ({ event: String(p.event), text: `${p.event}${untilText(p.ends || p.expires)}` }));
  } catch {
    state.alerts.at = 0; // try again next time; the brief itself doesn't need this
  } finally {
    clearTimeout(timer);
  }
  renderAlerts();
}

function renderAlerts() {
  const box = $("alerts");
  box.replaceChildren();
  for (const a of state.alerts.list) {
    const p = document.createElement("p");
    p.textContent = a.text;
    box.append(p);
  }
  box.hidden = !state.alerts.list.length;
}

// Only what today's brief doesn't already say.
function alertLine() {
  const told = daysOld(state.brief) ? "" : ((state.brief && state.brief.spoken) || "").toLowerCase();
  const fresh = state.alerts.list.filter((a) => !told.includes(a.event.toLowerCase()));
  return fresh.length ? `Weather alert: ${fresh.map((a) => a.text).join(", and ")}.` : "";
}

function firstWords() {
  return [alertLine(), oldLine(state.brief)].filter(Boolean).join(" ");
}

function showSpot() {
  $("spot-state").textContent = store.spot ? "Weather alerts are on for the place you picked." : "Weather alerts are off.";
  $("spot-off").hidden = !store.spot;
}

$("spot-on").addEventListener("click", () => {
  $("spot-state").textContent = "Asking the phone where you are…";
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      // Two decimals is about a kilometer: enough for a weather alert, and no more than that.
      store.spot = { lat: Number(coords.latitude.toFixed(2)), lon: Number(coords.longitude.toFixed(2)) };
      state.alerts.at = 0;
      showSpot();
      checkAlerts();
    },
    () => { $("spot-state").textContent = "The phone didn't share a place, so alerts stay as they were."; },
    { maximumAge: 600000, timeout: 15000 },
  );
});
$("spot-off").addEventListener("click", () => {
  store.spot = null;
  state.alerts = { list: [], at: 0 };
  renderAlerts();
  showSpot();
});

// ---------------------------------------------------------------- old brief or new alert, said out loud

// With your eyes on the road the line at the top doesn't help, so these are said first.
function sayFirst(words) {
  // The phone only lets sound start right after a tap. Starting the audio now, and holding it,
  // keeps it allowed to go on by itself when the notice is over.
  audio.play().catch(() => {});
  audio.pause();
  const u = new SpeechSynthesisUtterance(words);
  const v = pickVoice();
  if (v) u.voice = v;
  const go = () => {
    if (state.notice !== u) return;
    state.notice = null;
    clearTimeout(timer);
    startAudio();
  };
  const timer = setTimeout(go, 3000 + 90 * words.length); // the voice never came: read the brief anyway
  u.onend = go;
  u.onerror = go;
  state.notice = u;
  setPlayingUi(true);
  speechSynthesis.speak(u);
}

function dropNotice() {
  if (!state.notice) return;
  state.notice = null;
  speechSynthesis.cancel();
  setPlayingUi(false);
}

function startAudio() {
  if (state.notice) { state.notice = null; speechSynthesis.cancel(); }
  if (audio.ended) audio.currentTime = 0;
  audio.play().catch(() => { setPlayingUi(false); setStatus("Tap Play again to start the audio.", true); });
}

// ---------------------------------------------------------------- controls

function isPlaying() {
  if (state.notice) return true;
  return state.mode === "natural" ? !audio.paused : state.apple.speaking && !state.apple.paused;
}

function stopAll() {
  dropNotice();
  audio.pause();
  if (state.apple.speaking) {
    state.apple.speaking = false;
    state.apple.utterance = null;
    speechSynthesis.cancel();
  }
  setPlayingUi(false);
}

function play() {
  if (!isPlaying()) usePending();
  if (state.mode === "natural") {
    const fromTheStart = audio.ended || audio.currentTime < 0.5;
    const words = fromTheStart ? firstWords() : "";
    if (words && "speechSynthesis" in window) sayFirst(words);
    else startAudio();
  } else if (state.mode === "apple") {
    const a = state.apple;
    if (a.speaking && a.paused) {
      a.paused = false;
      speechSynthesis.resume();
      setPlayingUi(true);
    } else {
      speakFrom(a.index >= state.chunks.length ? 0 : Math.max(0, a.index));
    }
  }
}

function pause() {
  if (state.notice) dropNotice();
  else if (state.mode === "natural") audio.pause();
  else if (state.mode === "apple" && state.apple.speaking) {
    state.apple.paused = true;
    speechSynthesis.pause();
    setPlayingUi(false);
  }
}

function toggle() { isPlaying() ? pause() : play(); }

function seekBy(seconds) {
  if (state.mode === "natural") {
    audio.currentTime = Math.max(0, Math.min((audio.duration || 0) - 0.1, audio.currentTime + seconds));
  } else if (state.mode === "apple") {
    jumpTo(state.apple.index + (seconds > 0 ? 1 : -1), isPlaying());
  }
}

function jumpTo(i, andPlay) {
  i = Math.max(0, Math.min(state.chunks.length - 1, i));
  if (state.mode === "natural") {
    audio.currentTime = state.chunks[i].start;
    highlight(i);
    if (andPlay) play();
  } else if (state.mode === "apple") {
    state.apple.index = i;
    highlight(i);
    if (andPlay || isPlaying()) speakFrom(i);
  }
}

function currentIndex() {
  return state.mode === "apple" ? state.apple.index : Math.max(0, state.current);
}

$("play").addEventListener("click", toggle);
$("back").addEventListener("click", () => seekBy(-15));
$("fwd").addEventListener("click", () => seekBy(15));
$("prev").addEventListener("click", () => skip(-1));
$("next").addEventListener("click", () => skip(1));
$("refresh").addEventListener("click", () => { state.rechecks = 0; load(); });

function seekFromBar(ev) {
  if (state.mode !== "natural" || !audio.duration) return;
  const r = $("bar").getBoundingClientRect();
  const x = (ev.touches ? ev.touches[0].clientX : ev.clientX) - r.left;
  audio.currentTime = Math.max(0, Math.min(1, x / r.width)) * audio.duration;
}
$("bar").addEventListener("pointerdown", (ev) => {
  seekFromBar(ev);
  const move = (e) => seekFromBar(e);
  const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
});

// The same bar for VoiceOver (swipe up or down) and the keyboard (arrow keys): an invisible slider
// on top of it that says the time.
const seek = document.createElement("input");
Object.assign(seek, { type: "range", id: "seek", className: "seek", min: "0", max: "100", step: "1", value: "0" });
seek.setAttribute("aria-label", "Position in the brief");
$("bar").append(seek);

function updateSeek() {
  const d = state.mode === "natural" ? (state.timing && state.timing.duration) || audio.duration || 0 : 0;
  seek.disabled = !d;
  if (!d) return;
  seek.max = String(Math.floor(d));
  seek.value = String(Math.floor(audio.currentTime));
  seek.setAttribute("aria-valuetext", `${spokenTime(audio.currentTime)} of ${spokenTime(d)}`);
}

function spokenTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const part = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return [m && part(m, "minute"), (s || !m) && part(s, "second")].filter(Boolean).join(" ");
}

seek.addEventListener("input", () => { audio.currentTime = Number(seek.value); updateSeek(); });
for (const type of ["timeupdate", "loadedmetadata", "emptied", "seeked"]) audio.addEventListener(type, updateSeek);
updateSeek();

// The controls grow with your text size, and the page keeps clear of them.
const deck = document.querySelector(".deck");
if ("ResizeObserver" in window) {
  new ResizeObserver(() => document.documentElement.style.setProperty("--deck-h", `${deck.offsetHeight}px`)).observe(deck);
}

// Lock screen, Control Center, CarPlay and headphone buttons.
function updateMediaSession() {
  if (!("mediaSession" in navigator) || !state.brief) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: state.brief.title || "Morning brief",
    artist: "Morning Brief",
    album: $("subtitle").textContent,
    artwork: [{ src: `icons/${store.icon}-512.png`, sizes: "512x512", type: "image/png" }],
  });
  const set = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
  set("play", play);
  set("pause", pause);
  // The iPhone shows only one pair of buttons, so with sections the 15 second ones step aside.
  const sections = parts().length > 0;
  set("seekbackward", sections ? null : () => seekBy(-15));
  set("seekforward", sections ? null : () => seekBy(15));
  set("previoustrack", () => skip(-1));
  set("nexttrack", () => skip(1));
  set("seekto", (d) => { if (state.mode === "natural" && d.seekTime != null) audio.currentTime = d.seekTime; });
}

// ---------------------------------------------------------------- car mode
// For a phone in a holder: three buttons you can hit without aiming, and nothing to read. The
// screen stays on while it's open. The car's own buttons do the same through the lock screen controls.

let awake = null;
async function stayAwake(on) {
  try {
    if (!on) { await awake?.release(); awake = null; }
    else if (navigator.wakeLock && (!awake || awake.released)) awake = await navigator.wakeLock.request("screen");
    if (awake && !$("car").open) { await awake.release(); awake = null; } // closed while the phone was answering
  } catch { /* the phone said no, for example in Low Power Mode */ }
}

// Goes back to the start of what is being said, or one further when that has only just begun.
function sayAgain() {
  const i = currentIndex();
  const justBegun = state.mode === "natural" && state.chunks[i] && audio.currentTime - state.chunks[i].start < 2;
  jumpTo(justBegun ? i - 1 : i, true);
}

$("open-car").addEventListener("click", () => { $("car").showModal(); stayAwake(true); });
$("car-close").addEventListener("click", () => $("car").close());
$("car").addEventListener("close", () => stayAwake(false));
$("car-play").addEventListener("click", toggle);
$("car-again").addEventListener("click", sayAgain);
$("car-next").addEventListener("click", () => $("next").click());
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && $("car").open) stayAwake(true); });

// ---------------------------------------------------------------- app icon
// iOS copies the icon when the app is added to the Home Screen, so a pick made in Safari before
// "Add to Home Screen" becomes the Home Screen icon. In the installed app a new pick changes the
// lock-screen artwork, and the Home Screen icon changes after removing and re-adding the app.

function isInstalled() {
  return navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
}

function applyIcon() {
  const id = store.icon;
  $("touch-icon").href = `icons/${id}-180.png`;
  $("manifest-link").href = id === "scout" ? "manifest.webmanifest" : `manifest-${id}.webmanifest`;
  updateMediaSession();
}

function renderIconGrid() {
  const grid = $("icon-grid");
  grid.replaceChildren();
  for (const icon of ICONS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "icon-choice";
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(icon.id === store.icon));
    const img = document.createElement("img");
    img.src = `icons/${icon.id}-180.png`;
    img.alt = "";
    const label = document.createElement("span");
    label.textContent = icon.name;
    b.append(img, label);
    b.addEventListener("click", () => {
      store.icon = icon.id;
      applyIcon();
      renderIconGrid();
    });
    grid.append(b);
  }
  grid.setAttribute("role", "radiogroup");
  $("icon-hint").textContent = isInstalled()
    ? "To see a new icon on your Home Screen, pick it in Safari, then remove Brief from your Home Screen and add it again. You'll need to paste your token again in the new copy."
    : "Pick an icon here, then tap Share › Add to Home Screen.";
}

// ---------------------------------------------------------------- sample

$("start-setup").addEventListener("click", openSettings);

// Before it is set up, the player shows what it does with a made-up brief.
async function showSample() {
  $("welcome").hidden = false;
  if (state.brief) return;
  try {
    if (!window.SAMPLE) {
      await new Promise((done, failed) => {
        const s = document.createElement("script");
        s.src = "sample/sample.js";
        s.onload = done;
        s.onerror = failed;
        document.head.append(s);
      });
    }
    const { brief, timing } = window.SAMPLE;
    const d = new Date();
    const today = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    state.audioUrl = "sample/brief.mp3";
    audio.src = state.audioUrl;
    audio.load();
    show({ ...brief, date: today }, timing, null, false);
  } catch {
    showEmpty();
  }
}

// ---------------------------------------------------------------- settings

function openSettings() {
  $("repo").value = store.repo;
  $("token").value = store.token;
  $("rate").value = store.rate;
  renderIconGrid();
  showSpot();
  $("settings-result").textContent = store.token ? "" : "Paste your read-only GitHub token to load your brief.";
  if (!$("settings").open) $("settings").showModal();
}

$("open-settings").addEventListener("click", openSettings);
$("fix-token").addEventListener("click", openSettings);
$("cancel").addEventListener("click", () => $("settings").close());
$("forget").addEventListener("click", async () => {
  store.token = "";
  $("token").value = "";
  try { await caches.delete(DATA_CACHE); } catch {}
  stopAll();
  state.brief = null;
  state.timing = null;
  state.audioUrl = null;
  showEmpty();
  showSample();
  $("settings-result").textContent = "Token and saved brief removed from this phone.";
});
$("settings-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const repo = $("repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/+$/, "");
  const token = $("token").value.trim();
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(repo) || /\/\.\.?$/.test(repo)) { $("settings-result").textContent = "The repository should look like owner/name."; return; }
  if (!token) { $("settings-result").textContent = "Paste a token first."; return; }
  const oldRepo = store.repo;
  const oldToken = store.token;
  store.repo = repo;
  store.token = token;
  store.rate = parseFloat($("rate").value) || 1.05;
  $("settings-result").textContent = "Checking…";
  try {
    await ghFile("briefs/latest.json", "json");
  } catch (e) {
    store.repo = oldRepo;
    store.token = oldToken;
    $("settings-result").textContent = e.status === 401 ? "GitHub didn't accept that token."
      : e.status === 404 || e.status === 403 ? "That token can't see briefs/latest.json in that repository."
      : "Couldn't reach GitHub. Check your connection and try again.";
    return;
  }
  $("settings").close();
  if (repo !== oldRepo) { try { await caches.delete(DATA_CACHE); } catch {} state.brief = null; }
  state.rechecks = 0;
  load();
});

// ---------------------------------------------------------------- start

$("greeting").textContent = timeOfDay();
applyIcon();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    $("greeting").textContent = timeOfDay();
    if (!isPlaying()) { state.rechecks = 0; load({ quiet: true }); }
    checkAlerts();
  }
});
if ("speechSynthesis" in window) speechSynthesis.getVoices();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
load();
checkAlerts();
