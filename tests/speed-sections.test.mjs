import test from "node:test";
import assert from "node:assert/strict";
import { openPlayer, makeBrief, daysAgo } from "./harness.mjs";

const spoken = "Hello there. Clear and cold. Essay due. Two mails. First story. Second story.";
function withParts() {
  const b = makeBrief(daysAgo(0), spoken);
  b.timing.parts = [{ title: "Weather", start: 0 }, { title: "School", start: 20 }, { title: "Mail", start: 30 }, { title: "News", start: 40 }];
  return b;
}
const chips = (p) => [...p.document.querySelectorAll("#parts .chip")];
const current = (p) => p.document.querySelector("#parts [aria-current]")?.textContent;

test("each section has a button that starts there", async () => {
  const p = await openPlayer({ github: withParts() });
  assert.deepEqual(chips(p).map((b) => b.textContent), ["Weather", "School", "Mail", "News"]);
  assert.equal(current(p), "Weather");
  chips(p)[3].click();
  await p.settle();
  assert.equal(p.clock.t, 40);
  assert.equal(p.clock.paused, false);
  assert.equal(current(p), "News");
  assert.equal(p.$("ticks").children.length, 3);
});

test("Next skips to the next section, Back goes to the start of this one first", async () => {
  const p = await openPlayer({ github: withParts() });
  await p.at(3);
  await p.click("next");
  assert.equal(p.clock.t, 20);
  await p.at(27);
  await p.click("prev");
  assert.equal(p.clock.t, 20);
  await p.click("prev");
  assert.equal(p.clock.t, 0);
  await p.at(45);
  await p.click("next");
  assert.equal(p.clock.t, 45, "nothing after the last section");
});

test("without sections there are no buttons, and Next works as before", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0), spoken) });
  assert.equal(chips(p).length, 0);
  await p.at(1);
  await p.click("next");
  assert.equal(p.clock.t, 10);
});

test("speed changes the natural voice, is remembered, and survives a new brief", async () => {
  const p = await openPlayer({ github: withParts() });
  assert.equal(p.$("speed").textContent, "1×");
  await p.click("speed");
  assert.equal(p.clock.rate, 1.15);
  assert.equal(p.$("speed").textContent, "1.15×");
  const again = await openPlayer({ github: withParts(), storage: { speed: "1.3" } });
  assert.equal(again.clock.rate, 1.3);
  const odd = await openPlayer({ github: withParts(), storage: { speed: "banana" } });
  assert.equal(odd.clock.rate, 1);
});

test("it picks up where you stopped, but only for the same brief on the same day", async () => {
  const b = withParts();
  const first = await openPlayer({ github: b });
  await first.click("play");
  await first.at(33);
  await first.click("play");
  const place = first.window.localStorage.getItem("place");
  assert.equal(JSON.parse(place).t, 33);

  const later = await openPlayer({ github: b, storage: { place } });
  assert.equal(later.clock.t, 31);
  assert.equal(current(later), "Mail");
  assert.equal(later.$("elapsed").textContent, "0:31");

  const other = await openPlayer({ github: makeBrief(daysAgo(0), "Another one. With more. And more."), storage: { place } });
  assert.equal(other.clock.t, 0);
  const old = JSON.stringify({ ...JSON.parse(place), at: Date.now() - 13 * 3600000 });
  assert.equal((await openPlayer({ github: b, storage: { place: old } })).clock.t, 0);
  assert.equal((await openPlayer({ github: b, storage: { place: "{broken" } })).clock.t, 0);
});

test("finishing the brief forgets the place", async () => {
  const p = await openPlayer({ github: withParts() });
  await p.click("play");
  await p.at(33);
  await p.end();
  assert.equal(p.window.localStorage.getItem("place"), null);
});
