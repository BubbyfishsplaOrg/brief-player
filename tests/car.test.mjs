import test from "node:test";
import assert from "node:assert/strict";
import { openPlayer, makeBrief, daysAgo } from "./harness.mjs";

const today = () => makeBrief(daysAgo(0), "First part. Second part. Third part.");

function withLock(p) {
  const lock = { asked: 0, released: 0 };
  Object.defineProperty(p.window.navigator, "wakeLock", {
    value: { request: async () => { lock.asked += 1; return { released: false, async release() { this.released = true; lock.released += 1; } }; } },
  });
  return lock;
}
const close = async (p) => { await p.click("car-close"); p.$("car").dispatchEvent(new p.window.Event("close")); await p.settle(); };

test("the big button plays and pauses, and both play buttons agree", async () => {
  const p = await openPlayer({ github: today() });
  await p.click("open-car");
  assert.equal(p.$("car").open, true);
  await p.click("car-play");
  assert.equal(p.clock.paused, false);
  assert.equal(p.$("car-play").getAttribute("aria-label"), "Pause");
  assert.equal(p.$("play").getAttribute("aria-label"), "Pause");
  await p.click("car-play");
  assert.equal(p.clock.paused, true);
  assert.equal(p.$("car-play").getAttribute("aria-label"), "Play");
});

test("Say again repeats this part, or the one before when this one has just begun", async () => {
  const p = await openPlayer({ github: today() });
  await p.click("open-car");
  await p.at(17);
  await p.click("car-again");
  assert.equal(p.clock.t, 10);
  assert.equal(p.clock.paused, false);
  await p.at(11);
  await p.click("car-again");
  assert.equal(p.clock.t, 0);
});

test("Next does what the small Next button does", async () => {
  const p = await openPlayer({ github: today() });
  await p.click("open-car");
  await p.click("car-play");
  await p.at(3);
  await p.click("car-next");
  assert.equal(p.clock.t, 10);
  assert.equal(p.clock.paused, false);
});

test("the screen stays on only while car mode is open", async () => {
  const p = await openPlayer({ github: today() });
  const lock = withLock(p);
  await p.click("open-car");
  assert.deepEqual(lock, { asked: 1, released: 0 });
  await close(p);
  assert.deepEqual(lock, { asked: 1, released: 1 });
});

test("a phone that can't keep its screen on still gets car mode", async () => {
  const p = await openPlayer({ github: today() });
  await p.click("open-car");
  assert.equal(p.$("car").open, true);
  await close(p);
  assert.equal(p.$("car").open, false);
});

test("there is no way into car mode without something to play", async () => {
  const p = await openPlayer({ github: {} });
  assert.equal(p.$("reading-card").hidden, true);
  assert.equal(p.$("reading-card").contains(p.$("open-car")), true);
});
