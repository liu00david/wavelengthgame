import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyDoubleDown,
  calculateProximityScore,
  comebackFromRound,
  comebackRoundCount,
  computeActualResult,
  computeScores,
  pickUnderdogs,
  roundMultiplier,
} from "../src/lib/scoring";
import type { Prompt } from "../src/lib/prompts";

const yesNo: Prompt = { id: "b", text: "Q?", type: "binary" };
const mc: Prompt = { id: "m", text: "Q?", type: "multiple_choice", options: ["A", "B", "C"] };

test("binary scoring is linear: off by half the room scores 0", () => {
  assert.equal(calculateProximityScore(4, 4, 4, "binary"), 1000);
  assert.equal(calculateProximityScore(3, 4, 4, "binary"), 500);
  assert.equal(calculateProximityScore(2, 4, 4, "binary"), 0);
});

test("scale scoring is quadratic: off by 2.0 scores 0", () => {
  assert.equal(calculateProximityScore(5, 5, 4, "scale"), 1000);
  assert.equal(calculateProximityScore(6, 5, 4, "scale"), 750);
  assert.equal(calculateProximityScore(7, 5, 4, "scale"), 0);
});

test("multiple choice rewards rarer winners and accepts tied winners", () => {
  const answers = new Map<string, string | number>([["a", "A"], ["b", "A"], ["c", "B"], ["d", "B"]]);
  const actual = computeActualResult(mc, answers);
  assert.equal(actual, "A|B");
  const votes = new Map([["A", 2], ["B", 2]]);
  assert.equal(calculateProximityScore("B", actual, 4, "multiple_choice", votes), 875);
  assert.equal(calculateProximityScore("C", actual, 4, "multiple_choice", votes), 0);
});

test("Double Down pays x2 at 750+ and 0 below", () => {
  assert.equal(applyDoubleDown(1000, true), 2000);
  assert.equal(applyDoubleDown(750, true), 1500);
  assert.equal(applyDoubleDown(749, true), 0);
  assert.equal(applyDoubleDown(500, false), 500);
});

test("Underdog multiplier applies on top of Double Down", () => {
  const answers = new Map<string, string | number>([["a", "yes"], ["b", "yes"], ["c", "yes"], ["d", "yes"]]);
  const predictions = new Map<string, string | number>([["a", 4], ["b", 4], ["c", 3], ["d", 4]]);
  const wagers = new Map([["a", false], ["b", true], ["c", true], ["d", true]]);
  const scores = computeScores(yesNo, answers, predictions, wagers, 4, 4, new Set(["d", "c"]));
  assert.deepEqual(scores, {
    a: 1000, // plain
    b: 2000, // Double Down hit
    c: 0, // Double Down missed (500 < 750), boost of 0 is still 0
    d: 3000, // Double Down hit, boosted x1.5
  });
});

test("comeback window covers the last quarter of the game, 2–4 rounds", () => {
  assert.deepEqual([5, 10, 15, 20, 25].map(comebackRoundCount), [2, 3, 4, 4, 4]);
  assert.equal(comebackFromRound(10), 8);
  assert.equal(comebackFromRound(5), 4);
  assert.equal(comebackRoundCount(1), 0); // never on the first round
});

test("underdogs: last place, bottom two with 6+ players, ties included, never the leader", () => {
  const p = (...totals: number[]) => totals.map((total, i) => ({ nickname: `p${i}`, total }));
  assert.deepEqual(pickUnderdogs(p(100, 0)), [], "needs 3+ players");
  assert.deepEqual(pickUnderdogs(p(300, 200, 100, 50)), ["p3"]);
  assert.deepEqual(pickUnderdogs(p(300, 50, 100, 50)).sort(), ["p1", "p3"], "ties at the cutoff");
  assert.deepEqual(pickUnderdogs(p(600, 500, 400, 300, 200, 100)).sort(), ["p4", "p5"], "6+ players get two");
  assert.deepEqual(pickUnderdogs(p(0, 0, 0, 0)), [], "nobody is behind");
});

test("final round: everything ×2, a successful Double Down ×3 (not ×4), a missed one still 0", () => {
  assert.equal(applyDoubleDown(800, false, true), 1600);
  assert.equal(applyDoubleDown(800, true, true), 2400);
  assert.equal(applyDoubleDown(749, true, true), 0);
  assert.equal(applyDoubleDown(300, false, true), 600);
  const answers = new Map<string, string | number>([["a", "yes"], ["b", "yes"], ["c", "yes"], ["d", "no"]]);
  const preds = new Map<string, string | number>([["a", 3], ["b", 3], ["c", 3], ["d", 2]]);
  const wagers = new Map([["b", true]]);
  // c is an underdog: ×2 final × ×1.5
  assert.deepEqual(computeScores(yesNo, answers, preds, wagers, 3, 4, new Set(["c"]), true), { a: 2000, b: 3000, c: 3000, d: 1000 });
});

test("roundMultiplier describes the combined boost", () => {
  assert.equal(roundMultiplier({ doubled: false, finalRound: false, underdog: false }), 1);
  assert.equal(roundMultiplier({ doubled: true, finalRound: false, underdog: false }), 2);
  assert.equal(roundMultiplier({ doubled: false, finalRound: true, underdog: false }), 2);
  assert.equal(roundMultiplier({ doubled: true, finalRound: true, underdog: false }), 3);
  assert.equal(roundMultiplier({ doubled: true, finalRound: true, underdog: true }), 4.5);
});
