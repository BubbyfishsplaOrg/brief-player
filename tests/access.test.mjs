import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openPlayer, makeBrief, daysAgo } from "./harness.mjs";

test("the position is a real slider that says the time", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0), "One. Two. Three. Four. Five. Six. Seven.") });
  const seek = p.$("seek");
  assert.equal(seek.type, "range");
  assert.equal(seek.disabled, false);
  assert.equal(seek.max, "70");
  await p.at(31);
  assert.equal(seek.value, "31");
  assert.equal(seek.getAttribute("aria-valuetext"), "31 seconds of 1 minute 10 seconds");
  seek.value = "61";
  seek.dispatchEvent(new p.window.Event("input"));
  assert.equal(p.clock.t, 61);
  assert.equal(seek.getAttribute("aria-valuetext"), "1 minute 1 second of 1 minute 10 seconds");
});

test("the slider is off when the iPhone voice reads, because it has no timeline", async () => {
  const { brief } = makeBrief(daysAgo(0));
  const p = await openPlayer({ github: { brief } });
  assert.equal(p.$("seek").disabled, true);
});

test("each read-along line is a button, and the one being read is marked", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0), "One. Two. Three.") });
  const lines = [...p.document.querySelectorAll("#reading p > button")];
  assert.deepEqual(lines.map((b) => b.textContent), ["One.", "Two.", "Three."]);
  lines[1].click();
  await p.settle();
  assert.equal(p.clock.t, 10);
  assert.equal(p.clock.paused, false);
  assert.deepEqual(lines.map((b) => b.getAttribute("aria-current")), [null, "true", null]);
  await p.at(25);
  assert.deepEqual(lines.map((b) => b.getAttribute("aria-current")), [null, null, "true"]);
});

test("the page follows the voice, but not while you scroll yourself", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0), "One. Two. Three.") });
  await p.at(11);
  const before = p.log.scrolls;
  assert.ok(before > 0);
  p.window.dispatchEvent(new p.window.Event("touchmove"));
  await p.at(21);
  assert.equal(p.log.scrolls, before);
});

test("every button and field has a name", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0)) });
  await p.click("open-settings");
  for (const el of p.document.querySelectorAll("button, input")) {
    const name = el.getAttribute("aria-label") || el.textContent.trim() || el.closest("label")?.textContent.trim();
    assert.ok(name, `${el.tagName} #${el.id} has no name`);
  }
});

test("text sizes follow the phone's setting: none is fixed in px", () => {
  const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const sizes = [...css.matchAll(/font(?:-size)?:[^;]+/g)].map((m) => m[0]);
  const fixed = sizes.filter((s) => /\dpx/.test(s) && !s.includes("rem") && !s.includes("11px")); // 11px: the "15" drawn inside the skip icon
  assert.deepEqual(fixed, []);
});

// Contrast by the WCAG formula, for every text and background pair in both color sets.
test("text colors reach 4.5 to 1 in dark and light mode", () => {
  const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const sets = [...css.matchAll(/:root \{([^}]*--ink:[^}]*)\}/g)].map((m) => Object.fromEntries([...m[1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((x) => [x[1], x[2]])));
  assert.equal(sets.length, 2);
  const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
  for (const c of sets) for (const [fg, bg] of [["text", "ink"], ["muted", "ink"], ["faint", "ink"], ["sun-text", "ink"], ["muted", "deck"], ["danger", "deck"], ["sun-ink", "sun"], ["text", "raised"]]) {
    assert.ok(ratio(c[fg], c[bg]) >= 4.5, `${fg} on ${bg}: ${ratio(c[fg], c[bg]).toFixed(2)}`);
  }
});
