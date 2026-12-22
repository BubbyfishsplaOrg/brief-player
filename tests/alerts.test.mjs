import test from "node:test";
import assert from "node:assert/strict";
import { openPlayer, makeBrief, daysAgo } from "./harness.mjs";

const inHours = (h) => new Date(Date.now() + h * 3600000).toISOString();
const spot = { spot: JSON.stringify({ lat: 1.23, lon: -4.56 }) };
const nws = (...alerts) => async () => new Response(JSON.stringify({ features: alerts.map((a) => ({ properties: { status: "Actual", severity: "Moderate", expires: inHours(2), ...a } })) }));
const shown = (p) => [...p.document.querySelectorAll("#alerts p")].map((el) => el.textContent);

test("off until you pick a place: nothing is asked", async () => {
  const p = await openPlayer({ github: { ...makeBrief(daysAgo(0)), other: nws({ event: "Dense Fog Advisory" }) } });
  assert.equal(p.log.requests.filter((u) => u.includes("weather.gov")).length, 0);
  assert.equal(p.$("alerts").hidden, true);
});

test("a new alert is shown, and said before the brief", async () => {
  const p = await openPlayer({ github: { ...makeBrief(daysAgo(0)), other: nws({ event: "Dense Fog Advisory" }) }, storage: spot });
  assert.match(shown(p)[0], /^Dense Fog Advisory until \d/);
  await p.click("play");
  assert.match(p.log.spoken[0], /^Weather alert: Dense Fog Advisory until \d[^.]*\.$/);
  assert.equal(p.clock.paused, true);
  await p.finish();
  assert.equal(p.clock.paused, false);
});

test("an alert that today's brief already mentions isn't said twice", async () => {
  const brief = makeBrief(daysAgo(0), "Good morning. There is a dense fog advisory until eleven. The end.");
  const p = await openPlayer({ github: { ...brief, other: nws({ event: "Dense Fog Advisory" }) }, storage: spot });
  assert.equal(shown(p).length, 1);
  await p.click("play");
  assert.deepEqual(p.log.spoken, []);
  assert.equal(p.clock.paused, false);
});

test("worst first, two at most, and none that are over, tests or repeats", async () => {
  const p = await openPlayer({
    github: { ...makeBrief(daysAgo(0)), other: nws(
      { event: "Wind Advisory", severity: "Minor" }, { event: "Flood Watch", severity: "Severe" }, { event: "Flood Watch", severity: "Severe" },
      { event: "Tornado Warning", severity: "Extreme" }, { event: "Old Warning", severity: "Extreme", expires: inHours(-1) },
      { event: "Test Message", severity: "Extreme", status: "Test" }) },
    storage: spot,
  });
  assert.deepEqual(shown(p).map((s) => s.split(" until")[0]), ["Tornado Warning", "Flood Watch"]);
});

test("when the weather service doesn't answer, the brief plays as always", async () => {
  for (const other of [async () => { throw new TypeError("down"); }, async () => new Response("{}", { status: 500 }), async () => new Response("<html>")]) {
    const p = await openPlayer({ github: { ...makeBrief(daysAgo(0)), other }, storage: spot });
    assert.equal(p.$("alerts").hidden, true);
    await p.click("play");
    assert.equal(p.clock.paused, false);
  }
});

test("the place comes from a tap, is rounded, and can be turned off", async () => {
  const p = await openPlayer({ github: { ...makeBrief(daysAgo(0)), other: nws({ event: "Freeze Warning" }) } });
  Object.defineProperty(p.window.navigator, "geolocation", { value: { getCurrentPosition: (ok) => ok({ coords: { latitude: 12.345678, longitude: -98.765432 } }) } });
  await p.click("open-settings");
  await p.click("spot-on");
  assert.deepEqual(JSON.parse(p.window.localStorage.getItem("spot")), { lat: 12.35, lon: -98.77 });
  assert.ok(p.log.requests.some((u) => u === "https://api.weather.gov/alerts/active?point=12.35,-98.77"));
  assert.equal(shown(p).length, 1);
  await p.click("spot-off");
  assert.equal(p.window.localStorage.getItem("spot"), null);
  assert.equal(p.$("alerts").hidden, true);
});

test("an alert and an old brief are both said, alert first", async () => {
  const p = await openPlayer({ github: { ...makeBrief(daysAgo(2)), other: nws({ event: "Ice Storm Warning" }) }, storage: spot });
  await p.click("play");
  assert.match(p.log.spoken[0], /^Weather alert: Ice Storm Warning.*\. This is \w+'s brief\.$/);
});
