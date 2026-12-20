import { test } from "node:test";
import assert from "node:assert/strict";
import { podiumLayout } from "../src/lib/podium";

const board = (...entries: [string, number][]) => entries.map(([nickname, rank]) => ({ nickname, rank }));
const names = (r: ReturnType<typeof podiumLayout<{ nickname: string; rank?: number }>>) => ({
  left: r.left?.nickname ?? null,
  center: r.center?.nickname ?? null,
  right: r.right?.nickname ?? null,
  rest: r.rest.map((p) => p.nickname),
});

test("no ties: 2nd left, 1st center, 3rd right", () => {
  assert.deepEqual(names(podiumLayout(board(["a", 1], ["b", 2], ["c", 3], ["d", 4]))), { left: "b", center: "a", right: "c", rest: ["d"] });
});

test("two tied for 1st: the rank-3 player still gets the third step", () => {
  // Regression: this used to look for a rank-2 player, which can't exist after a tie for 1st
  assert.deepEqual(names(podiumLayout(board(["bob", 1], ["cat", 1], ["ann", 3], ["dan", 4]))), { left: "bob", center: "cat", right: "ann", rest: ["dan"] });
});

test("three tied for 1st fill the podium", () => {
  assert.deepEqual(names(podiumLayout(board(["a", 1], ["b", 1], ["c", 1], ["d", 4]))), { left: "a", center: "b", right: "c", rest: ["d"] });
});

test("tied for 2nd share the side steps; overflow is listed, not dropped", () => {
  assert.deepEqual(names(podiumLayout(board(["a", 1], ["b", 2], ["c", 2], ["d", 2], ["e", 5]))), { left: "b", center: "a", right: "c", rest: ["d", "e"] });
  assert.deepEqual(names(podiumLayout(board(["a", 1], ["b", 1], ["c", 3], ["d", 3]))), { left: "a", center: "b", right: "c", rest: ["d"] });
});

test("two players", () => {
  assert.deepEqual(names(podiumLayout(board(["a", 1], ["b", 2]))), { left: "b", center: "a", right: null, rest: [] });
});
