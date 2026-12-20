import { test } from "node:test";
import assert from "node:assert/strict";
import { noteServerTime, resetServerClock, serverNow } from "../src/lib/serverClock";
import { COUNTDOWN_MS, countdownDigit, introStepAt } from "../src/lib/timing";

test("server clock: a device 7 s slow still counts down on the server's time", () => {
  resetServerClock();
  const deviceNow = 1_000_000;
  const realServer = deviceNow + 7_000; // device clock is 7 s behind
  // Three updates arrive with 40–250 ms of network delay; the least-delayed one wins
  noteServerTime(realServer - 250, deviceNow);
  noteServerTime(realServer - 40, deviceNow);
  noteServerTime(realServer - 120, deviceNow);
  const offset = serverNow() - Date.now();
  assert.equal(offset, 7_000 - 40);
  resetServerClock();
});

test("server clock: a corrected device clock takes over once old samples age out", () => {
  resetServerClock();
  for (let i = 0; i < 10; i++) noteServerTime(5_000 + i, i); // offset ≈ 5 s
  for (let i = 0; i < 10; i++) noteServerTime(100 + i, i); // device fixed its clock
  assert.ok(Math.abs(serverNow() - Date.now() - 100) < 5);
  resetServerClock();
});

test("intro steps line up with the server countdown, wherever a screen joins", () => {
  assert.deepEqual(introStepAt(0), { step: "rules0", startedAt: 0 });
  assert.deepEqual(introStepAt(4_500), { step: "rules1", startedAt: 3_000 });
  assert.deepEqual(introStepAt(12_400), { step: "2", startedAt: 12_000 });
  assert.equal(introStepAt(COUNTDOWN_MS).step, "done");
  // 3‑2‑1 ends exactly when the server starts round 1
  assert.equal(countdownDigit(2_600), 3);
  assert.equal(countdownDigit(1_600), 2);
  assert.equal(countdownDigit(600), 1);
  assert.equal(countdownDigit(1), 1);
  assert.equal(countdownDigit(0), null);
  assert.equal(countdownDigit(5_000), null);
});
