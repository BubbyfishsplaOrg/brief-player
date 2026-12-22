import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openPlayer, makeBrief, daysAgo, briefId } from "./harness.mjs";

const source = readFileSync(new URL("../sample/sample.js", import.meta.url), "utf8");
async function first(options = {}) {
  const p = await openPlayer({ token: "", ...options });
  if (!options.broken) { // the pretend browser doesn't load files by itself
    p.window.eval(source);
    p.document.querySelector('script[src="sample/sample.js"]').onload();
    await p.settle();
  }
  return p;
}

test("without a token you get a sample to play and the steps, not an empty page", async () => {
  const p = await first();
  assert.equal(p.$("welcome").hidden, false);
  assert.equal(p.$("title").textContent, "A sample brief");
  assert.equal(p.$("settings").open, false, "Settings doesn't jump in your face");
  assert.equal(p.$("play").disabled, false);
  assert.equal(p.audio.getAttribute("src"), "sample/brief.mp3");
  await p.click("play");
  assert.equal(p.clock.paused, false);
  assert.deepEqual(p.log.requests, []);
  await p.click("start-setup");
  assert.equal(p.$("settings").open, true);
});

test("with a token the sample is never loaded", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0)) });
  assert.equal(p.$("welcome").hidden, true);
  assert.equal(p.document.querySelector('script[src="sample/sample.js"]'), null);
});

test("saving a token replaces the sample with your brief", async () => {
  const p = await first({ github: makeBrief(daysAgo(0)) });
  await p.click("start-setup");
  p.$("token").value = "made-up";
  p.$("settings-form").dispatchEvent(new p.window.Event("submit", { cancelable: true }));
  await p.settle();
  assert.equal(p.$("title").textContent, `Brief for ${daysAgo(0)}`);
  assert.equal(p.$("welcome").hidden, true);
  assert.equal(p.audio.getAttribute("src"), "blob:made-up");
});

test("removing the token brings the sample back", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0)) });
  p.window.eval(source);
  await p.click("forget");
  assert.equal(p.$("title").textContent, "A sample brief");
  assert.equal(p.$("welcome").hidden, false);
});

test("the sample's words and times belong together", () => {
  const window = {};
  new Function("window", source)(window);
  const { brief, timing } = window.SAMPLE;
  assert.equal(timing.brief_id, briefId(brief.spoken));
  assert.ok(timing.parts.length > 1);
  assert.ok(timing.chunks.at(-1).end <= timing.duration);
});
