import test from "node:test";
import assert from "node:assert/strict";
import { openPlayer, makeBrief, daysAgo } from "./harness.mjs";

const weekday = (n) => new Date(`${daysAgo(n)}T12:00:00`).toLocaleDateString("en-US", { weekday: "long" });

test("today's brief: no warning, and Play just plays", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(0)) });
  assert.equal(p.status(), "");
  await p.click("play");
  assert.deepEqual(p.log.spoken, []);
  assert.equal(p.clock.paused, false);
  assert.equal(p.$("play").getAttribute("aria-label"), "Pause");
});

test("an old brief says so on the screen, and out loud before it starts", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(4)) });
  assert.match(p.status(), new RegExp(`^This is ${weekday(4)}'s brief\\. (Today's isn't here yet|It's the newest one)\\.$`));
  assert.ok(p.$("status").classList.contains("warn"));
  await p.click("play");
  assert.deepEqual(p.log.spoken, [`This is ${weekday(4)}'s brief.`]);
  assert.equal(p.clock.paused, true, "the audio waits for the notice");
  assert.equal(p.$("play").getAttribute("aria-label"), "Pause", "it already counts as playing");
  await p.finish();
  assert.equal(p.clock.paused, false);
  assert.equal(p.$("play").getAttribute("aria-label"), "Pause");
});

test("the notice isn't repeated when you go on in the middle", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(2)) });
  await p.at(12);
  await p.click("play");
  assert.deepEqual(p.log.spoken, []);
});

test("pausing during the notice stops everything", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(2)) });
  await p.click("play");
  await p.click("play");
  assert.equal(p.$("play").getAttribute("aria-label"), "Play");
  await p.finish();
  assert.equal(p.clock.paused, true);
});

test("more than a week old gives the date", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(20)) });
  assert.match(p.status(), /^This brief is from \w+ \d+\./);
});

test("an expired token is named, even with a saved copy, and Settings is one tap away", async () => {
  const p = await openPlayer({ github: { status: 401 }, saved: makeBrief(daysAgo(3)) });
  assert.match(p.status(), /no longer accepts your token/);
  assert.match(p.status(), new RegExp(`This is ${weekday(3)}'s brief\\.`));
  assert.doesNotMatch(p.status(), /connection|reach/i);
  assert.equal(p.$("fix-token").hidden, false);
  await p.click("fix-token");
  assert.equal(p.$("settings").open, true);
});

test("a token without access is named too", async () => {
  for (const status of [403, 404]) {
    const p = await openPlayer({ github: { status }, saved: makeBrief(daysAgo(0)) });
    assert.match(p.status(), /can't open the brief repository.*Today's brief is saved on this phone\./);
    assert.equal(p.$("play").disabled, false);
  }
});

test("no signal: today's saved copy plays, without an alarm", async () => {
  const p = await openPlayer({ github: { down: true }, saved: makeBrief(daysAgo(0)) });
  assert.equal(p.status(), "Can't reach GitHub right now. Today's brief is saved on this phone.");
  assert.equal(p.$("status").classList.contains("warn"), false);
  assert.equal(p.$("fix-token").hidden, true);
  assert.equal(p.$("play").disabled, false);
});

test("weak signal: today's saved copy can play at once, an old one waits for the check", async () => {
  const today = await openPlayer({ github: { hang: true }, saved: makeBrief(daysAgo(0)) });
  assert.equal(today.$("play").disabled, false);
  assert.equal(today.status(), "Checking for a newer brief…");
  const old = await openPlayer({ github: { hang: true }, saved: makeBrief(daysAgo(1)) });
  assert.equal(old.$("play").disabled, true);
  assert.equal(old.$("title").textContent, `Brief for ${daysAgo(1)}`);
});

test("nothing saved and nothing reachable", async () => {
  const p = await openPlayer({ github: { down: true } });
  assert.match(p.status(), /no saved brief yet/);
  assert.equal(p.$("play").disabled, true);
});

test("today's words beat yesterday's audio when the audio won't download", async () => {
  const p = await openPlayer({ github: { ...makeBrief(daysAgo(0)), noAudio: true }, saved: makeBrief(daysAgo(1)) });
  assert.equal(p.$("title").textContent, `Brief for ${daysAgo(0)}`);
  assert.equal(p.$("voice-label").textContent, "iPhone voice");
  assert.equal(p.$("play").disabled, false);
});

test("a newer brief never cuts off the one being read", async () => {
  const p = await openPlayer({ github: makeBrief(daysAgo(1)) });
  await p.at(5);
  await p.click("play");
  Object.assign(p.github, makeBrief(daysAgo(0)));
  await p.click("refresh");
  assert.equal(p.clock.paused, false);
  assert.equal(p.$("title").textContent, `Brief for ${daysAgo(1)}`);
  assert.match(p.status(), /A newer brief is ready/);
  await p.end();
  assert.equal(p.$("title").textContent, `Brief for ${daysAgo(0)}`);
  assert.equal(p.clock.paused, true, "it is ready, and waits for you");
});

test("the iPhone voice reads an old brief with the same first words", async () => {
  const { brief } = makeBrief(daysAgo(2));
  const p = await openPlayer({ github: { brief } });
  await p.click("play");
  assert.match(p.log.spoken[0], new RegExp(`^This is ${weekday(2)}'s brief\\. Good morning\\.`));
});
