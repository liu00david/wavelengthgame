import { test } from "node:test";
import assert from "node:assert/strict";
import { ANSWER_GRACE_MS, ANSWER_WAIT_MS, COUNTDOWN_MS, FINAL_INTRO_MS, GameRoom, REJOIN_GRACE_MS, type GameRecord, type RoomIO, type RoomSnapshot } from "../party/room";
import type { ClientMessage, GameState, LobbyState, Prompt, ServerMessage } from "../src/lib/types";

class FakeIO implements RoomIO {
  time = 1_000_000;
  sent: { to: string; msg: ServerMessage }[] = [];
  broadcasts: ServerMessage[] = [];
  connected = new Set<string>();
  ended: GameRecord[] = [];
  hostExpired = 0;
  roomName = () => "TEST";
  now = () => this.time;
  send = (to: string, msg: ServerMessage) => { this.sent.push({ to, msg }); };
  broadcast = (msg: ServerMessage) => { this.broadcasts.push(msg); };
  isConnected = (id: string) => this.connected.has(id);
  validateHostToken = async (token: string | undefined) => token === "secret";
  onChange = () => {};
  onGameEnded = (r: GameRecord) => { this.ended.push(r); };
  onHostExpired = () => { this.hostExpired++; };
}

function harness(io = new FakeIO(), saved?: RoomSnapshot) {
  const room = new GameRoom(io, saved);
  const send = (id: string, msg: ClientMessage | Record<string, unknown>) => room.message(id, JSON.stringify(msg));
  const game = (): GameState => {
    const last = [...io.broadcasts].reverse().find((m) => m.type === "game");
    assert.ok(last && last.type === "game", "no game broadcast yet");
    return last.game;
  };
  const lobby = (): LobbyState => {
    const last = [...io.broadcasts].reverse().find((m) => m.type === "state");
    assert.ok(last && last.type === "state");
    return last.lobby;
  };
  const sentTo = (id: string) => io.sent.filter((s) => s.to === id).map((s) => s.msg);
  const advance = (ms: number) => { io.time += ms; room.tick(); };
  return { io, room, send, game, lobby, sentTo, advance };
}

async function withPlayers(names: string[]) {
  const h = harness();
  h.io.connected.add("host");
  await h.send("host", { type: "join", nickname: "Hosty", isHost: true, hostToken: "secret" });
  for (const n of names) {
    h.io.connected.add(n);
    await h.send(n, { type: "join", nickname: n });
  }
  return h;
}

const binaryPrompts = (n: number): Prompt[] =>
  Array.from({ length: n }, (_, i) => ({ id: `q${i}`, text: `Question number ${i}?`, type: "binary" as const }));

async function startHostGame(h: Awaited<ReturnType<typeof withPlayers>>, prompts: Prompt[], extra: Partial<Extract<ClientMessage, { type: "start_game" }>> = {}) {
  await h.send("host", { type: "lock" });
  await h.send("host", {
    type: "start_game", numQuestions: prompts.length, phase1Time: 20, phase2Time: 20,
    mode: "host_questions", hostPrompts: prompts, ...extra,
  });
  assert.equal(h.game().phase, "countdown");
  h.advance(COUNTDOWN_MS);
  assert.equal(h.game().phase, "phase1");
}

/** Everyone answers YES, then predicts the given count (with optional Double Down). */
async function playBinaryRound(h: Awaited<ReturnType<typeof withPlayers>>, names: string[], predictions: Record<string, number>, doubled: string[] = []) {
  for (const n of names) await h.send(n, { type: "submit_answer", answer: "yes" });
  assert.equal(h.game().phase, "phase2", "advances once everyone answered");
  for (const n of names) await h.send(n, { type: "submit_prediction", prediction: predictions[n], doubleDown: doubled.includes(n) });
  assert.equal(h.game().phase, "phase3");
  return h.game().roundResult!.scores;
}

test("host-question games far over the old 2 KB message limit still start", async () => {
  const h = await withPlayers(["ann", "bob"]);
  const prompts: Prompt[] = Array.from({ length: 25 }, (_, i) => ({
    id: `hq_${i}`, text: `A fairly long custom question number ${i} for the group?`,
    type: "multiple_choice", options: ["First option", "Second option", "Third option", "Fourth option"],
  }));
  const msg = { type: "start_game", numQuestions: 25, phase1Time: 20, phase2Time: 20, mode: "host_questions", hostPrompts: prompts };
  assert.ok(JSON.stringify(msg).length > 4000);
  await h.send("host", msg);
  assert.equal(h.game().phase, "countdown");
  assert.equal(h.game().totalRounds, 25);
});

test("invalid host questions are rejected with an error and the room unlocks", async () => {
  const h = await withPlayers(["ann", "bob"]);
  await h.send("host", { type: "lock" });
  await h.send("host", {
    type: "start_game", numQuestions: 2, phase1Time: 20, phase2Time: 20, mode: "host_questions",
    hostPrompts: [{ id: "1", text: "ok?", type: "binary" }, { id: "2", text: "", type: "binary" }],
  });
  assert.ok(h.sentTo("host").some((m) => m.type === "error"));
  assert.equal(h.lobby().locked, false);
});

test("a full game: Double Down, Final Chance Boost and the last round add up, history at the end", async () => {
  const names = ["ann", "bob", "cat", "dan"];
  const h = await withPlayers(names);
  await startHostGame(h, binaryPrompts(5));
  assert.equal(h.game().comebackFromRound, 4);
  assert.deepEqual(h.game().underdogs, [], "no boost before the final rounds");

  // Round 1: cat's Double Down doubles a 500 (no minimum score); bob and dan score 0
  let scores = await playBinaryRound(h, names, { ann: 4, bob: 2, cat: 3, dan: 0 }, ["cat"]);
  assert.deepEqual(scores, { ann: 1000, bob: 0, cat: 1000, dan: 0 });
  for (let r = 2; r <= 3; r++) {
    await h.send("host", { type: "next_round" }); // phase3 -> leaderboard
    assert.equal(h.game().phase, "leaderboard");
    await h.send("host", { type: "next_round" }); // -> next round
    await playBinaryRound(h, names, { ann: 4, bob: 4, cat: 4, dan: 0 });
  }

  // Round 4: dan is last and boosted; boost + Double Down = 1× + 1× + 1×
  await h.send("host", { type: "next_round" });
  await h.send("host", { type: "next_round" });
  assert.deepEqual(h.game().underdogs, ["dan"]);
  scores = await playBinaryRound(h, names, { ann: 4, bob: 4, cat: 4, dan: 4 }, ["dan"]);
  assert.equal(scores.dan, 3000);
  assert.equal(scores.ann, 1000);
  assert.deepEqual(h.game().roundResult!.underdogs, ["dan"]);
  assert.equal(h.game().doubleDownUsed.includes("dan"), true);

  // Round 5 is the last: first the "last round, double points" screen, then the question
  await h.send("host", { type: "next_round" });
  await h.send("host", { type: "next_round" });
  assert.equal(h.game().phase, "final_round");
  assert.equal(h.game().round, 5);
  assert.equal(h.game().prompt, null, "question stays hidden during the announcement");
  assert.equal(h.game().phaseEndsAt, h.io.time + FINAL_INTRO_MS);
  // bob and dan are tied for last (3000): both boosted, already known during the announcement
  assert.deepEqual(h.game().underdogs, ["bob", "dan"]);
  h.advance(FINAL_INTRO_MS);
  assert.equal(h.game().phase, "phase1");
  assert.deepEqual(h.game().underdogs, ["bob", "dan"]);
  scores = await playBinaryRound(h, names, { ann: 4, bob: 4, cat: 3, dan: 4 }, ["ann", "bob", "dan"]);
  assert.equal(scores.ann, 3000, "last round + Double Down: ×3");
  assert.equal(scores.bob, 4000, "last round + Double Down + boost: ×4");
  assert.equal(scores.cat, 1000, "last round doubles everyone: 500 × 2");
  assert.equal(scores.dan, 3000, "a second Double Down is ignored: last round + boost, ×3");
  assert.equal(h.game().roundResult!.finalRound, true);

  await h.send("host", { type: "next_round" }); // last round -> ended
  const end = h.game();
  assert.equal(end.phase, "ended");
  assert.equal(end.history.length, 5);
  assert.deepEqual(end.history.map((r) => r.finalRound), [false, false, false, false, true]);
  assert.deepEqual(end.leaderboard.map((p) => [p.nickname, p.total]), [["ann", 7000], ["bob", 7000], ["dan", 6000], ["cat", 5000]]);
  assert.deepEqual(end.leaderboard.map((p) => p.rank), [1, 1, 3, 4]);
  assert.equal(h.io.ended.length, 1);
  assert.equal(h.io.ended[0].customQuestions.length, 5);
});

test("the Final Chance Boost can be switched off", async () => {
  const names = ["ann", "bob", "cat"];
  const h = await withPlayers(names);
  await startHostGame(h, binaryPrompts(5), { comebackBoost: false });
  for (let r = 1; r <= 3; r++) {
    await playBinaryRound(h, names, { ann: 3, bob: 3, cat: 0 });
    await h.send("host", { type: "next_round" });
    await h.send("host", { type: "next_round" });
  }
  assert.deepEqual(h.game().underdogs, []);
});

test("answers and predictions that the UI could never send are ignored", async () => {
  const h = await withPlayers(["ann", "bob"]);
  await startHostGame(h, [
    { id: "s", text: "Scale?", type: "scale" },
    { id: "m", text: "Pick?", type: "multiple_choice", options: ["X", "Y"] },
  ]);
  await h.send("ann", { type: "submit_answer", answer: 1_000_000 });
  await h.send("ann", { type: "submit_answer", answer: 7.5 });
  await h.send("ann", { type: "submit_answer", answer: "7" });
  assert.equal(h.game().answeredCount, 0);
  await h.send("ann", { type: "submit_answer", answer: 7 });
  await h.send("bob", { type: "submit_answer", answer: 8 });
  assert.equal(h.game().phase, "phase2");
  await h.send("ann", { type: "submit_prediction", prediction: 11, doubleDown: false });
  assert.equal(h.game().answeredCount, 0);
  await h.send("ann", { type: "submit_prediction", prediction: 7.46, doubleDown: false });
  await h.send("bob", { type: "submit_prediction", prediction: 7.5, doubleDown: false });
  assert.equal(h.game().roundResult!.phase2Predictions.ann, 7.5, "rounded to one decimal");
  assert.equal(h.game().roundResult!.actualResult, 7.5);

  await h.send("host", { type: "next_round" });
  await h.send("host", { type: "next_round" });
  await h.send("ann", { type: "submit_answer", answer: "Z" });
  assert.equal(h.game().answeredCount, 0);
});

test("oversized messages are dropped", async () => {
  const h = await withPlayers(["ann"]);
  const padded: Record<string, unknown> = { type: "set_emoji", emoji: "🦊", pad: "x".repeat(70_000) };
  await h.send("ann", padded);
  assert.equal(h.lobby().players[0].emoji, undefined);
});

test("a dropped phone holds the round for 15 s, then is skipped, and can rejoin with its answer intact", async () => {
  const names = ["ann", "bob", "cat"];
  const h = await withPlayers(names);
  await startHostGame(h, binaryPrompts(5));
  await h.send("ann", { type: "submit_answer", answer: "yes" });
  await h.send("bob", { type: "submit_answer", answer: "no" });
  assert.equal(h.game().phase, "phase1");
  h.io.connected.delete("cat");
  h.room.disconnect("cat");
  assert.deepEqual(h.lobby().disconnectedNicknames, ["cat"]);
  assert.equal(h.game().phase, "phase1", "a blip doesn't skip cat");
  assert.equal(h.room.nextDeadline(), h.io.time + ANSWER_WAIT_MS, "alarm armed for the end of the wait");
  h.io.time += ANSWER_WAIT_MS;
  h.room.tick();
  assert.equal(h.game().phase, "phase2", "no longer waiting on cat");

  h.io.connected.add("cat-2");
  await h.send("cat-2", { type: "rejoin", nickname: "cat" });
  assert.ok(h.sentTo("cat-2").some((m) => m.type === "connected"));
  assert.deepEqual(h.lobby().disconnectedNicknames, []);
  assert.deepEqual(h.game().phase1AnsweredNicknames, ["ann", "bob"]);
});

test("a phone that reconnects within 15 s still gets to answer", async () => {
  const h = await withPlayers(["ann", "bob", "cat"]);
  await startHostGame(h, binaryPrompts(5));
  await h.send("ann", { type: "submit_answer", answer: "yes" });
  h.io.connected.delete("cat");
  h.room.disconnect("cat");
  await h.send("bob", { type: "submit_answer", answer: "no" });
  assert.equal(h.game().phase, "phase1", "still waiting on cat");
  h.io.time += 5_000;
  h.io.connected.add("cat-2");
  await h.send("cat-2", { type: "rejoin", nickname: "cat" });
  await h.send("cat-2", { type: "submit_answer", answer: "yes" });
  assert.equal(h.game().phase, "phase2");
  assert.deepEqual(h.game().phase1AnsweredNicknames, ["ann", "bob", "cat"]);
});

test("while paused, dropped players are never skipped; resuming re-checks", async () => {
  const h = await withPlayers(["ann", "bob", "cat"]);
  await startHostGame(h, binaryPrompts(5));
  await h.send("ann", { type: "submit_answer", answer: "yes" });
  await h.send("host", { type: "pause_timer" });
  // Everyone else drops at once (e.g. the venue Wi-Fi), well past the wait
  for (const n of ["bob", "cat"]) { h.io.connected.delete(n); h.room.disconnect(n); }
  h.io.time += 60_000;
  h.room.tick();
  assert.equal(h.game().phase, "phase1");
  assert.equal(h.game().paused, true);
  await h.send("host", { type: "resume_timer" });
  assert.equal(h.game().phase, "phase2", "after resuming, bob and cat (gone 60 s) are skipped");
});

test("a second tab for a connected player is refused", async () => {
  const h = await withPlayers(["ann"]);
  h.io.connected.add("ann-tab2");
  await h.send("ann-tab2", { type: "rejoin", nickname: "ann" });
  assert.ok(h.sentTo("ann-tab2").some((m) => m.type === "duplicate_tab"));
});

test("nobody can take over a dropped host slot without the host token", async () => {
  const h = await withPlayers(["ann"]);
  h.io.connected.delete("host");
  h.room.disconnect("host");
  h.io.connected.add("intruder");
  await h.send("intruder", { type: "join", nickname: "hosty" });
  assert.ok(h.sentTo("intruder").some((m) => m.type === "unauthorized"));
  await h.send("intruder", { type: "lock" });
  assert.equal(h.lobby().locked, false);

  h.io.connected.add("host-2");
  await h.send("host-2", { type: "rejoin", nickname: "Hosty", hostToken: "secret" });
  assert.ok(h.sentTo("host-2").some((m) => m.type === "connected" && m.isHost));
});

test("players who never come back are dropped; a vanished host closes the room", async () => {
  const h = await withPlayers(["ann", "bob"]);
  h.io.connected.delete("bob");
  h.room.disconnect("bob");
  h.advance(REJOIN_GRACE_MS);
  assert.deepEqual(h.lobby().players.map((p) => p.nickname), ["ann"]);

  h.io.connected.delete("host");
  h.room.disconnect("host");
  assert.equal(h.room.info().hostActive, false);
  h.advance(REJOIN_GRACE_MS);
  assert.ok(h.io.broadcasts.some((m) => m.type === "disbanded"));
  assert.equal(h.io.hostExpired, 1);
  assert.equal(h.room.isDormant(), true);
  assert.equal(h.room.nextDeadline(), null);
});

test("pause stops the clock; resume restarts it with the time that was left", async () => {
  const h = await withPlayers(["ann", "bob"]);
  await startHostGame(h, binaryPrompts(5));
  await h.send("ann", { type: "submit_answer", answer: "yes" });
  h.io.time += 5_000;
  await h.send("host", { type: "pause_timer" });
  assert.equal(h.game().pausedTimeRemaining, 15_000);
  assert.equal(h.room.nextDeadline(), null);
  h.advance(60_000);
  assert.equal(h.game().phase, "phase1");
  await h.send("host", { type: "resume_timer" });
  assert.equal(h.game().phaseEndsAt, h.io.time + 15_000, "screens show the 15 s that were left");
  assert.equal(h.room.nextDeadline(), h.io.time + 15_000 + ANSWER_GRACE_MS);
  h.advance(15_000 + ANSWER_GRACE_MS);
  assert.equal(h.game().phase, "phase2");
});

test("a game survives a server restart mid-round", async () => {
  const names = ["ann", "bob", "cat"];
  const h = await withPlayers(names);
  await startHostGame(h, binaryPrompts(5));
  await h.send("ann", { type: "submit_answer", answer: "yes" });

  // Simulate the Durable Object being evicted: only the JSON-able snapshot survives
  const saved = JSON.parse(JSON.stringify(h.room.snapshot())) as RoomSnapshot;
  const io2 = new FakeIO();
  io2.time = h.io.time;
  const h2 = harness(io2, saved);

  // Everyone is offline until they reconnect, and the phase timer is still armed
  assert.deepEqual(h2.room.info().playerNicknames, names);
  assert.equal(h2.room.info().hostActive, false);
  assert.equal(h2.room.snapshot().phaseDeadline, saved.phaseDeadline, "phase timer still armed");
  // …and the first alarm is the 15 s wait for bob and cat to come back before they're skipped
  assert.equal(h2.room.nextDeadline(), io2.time + ANSWER_WAIT_MS);

  for (const n of [...names, "host"]) io2.connected.add(`${n}-new`);
  await h2.send("host-new", { type: "rejoin", nickname: "Hosty", hostToken: "secret" });
  for (const n of names) await h2.send(`${n}-new`, { type: "rejoin", nickname: n });
  assert.ok(io2.sent.some((s) => s.to === "ann-new" && s.msg.type === "game" && s.msg.game.phase === "phase1"));

  // The round carries on from where it was
  await h2.send("ann-new", { type: "submit_answer", answer: "no" }); // already answered: ignored
  await h2.send("bob-new", { type: "submit_answer", answer: "yes" });
  await h2.send("cat-new", { type: "submit_answer", answer: "no" });
  assert.equal(h2.game().phase, "phase2");
  assert.equal(h2.game().phase1AnsweredCount, 3);
  for (const n of names) await h2.send(`${n}-new`, { type: "submit_prediction", prediction: 2, doubleDown: false });
  assert.equal(h2.game().roundResult!.actualResult, 2);
});

test("an unanswered round times out through the deadlines", async () => {
  const h = await withPlayers(["ann", "bob"]);
  await startHostGame(h, binaryPrompts(5));
  await h.send("ann", { type: "submit_answer", answer: "yes" });
  h.advance(20_000 + ANSWER_GRACE_MS);
  assert.equal(h.game().phase, "phase2");
  h.advance(20_000 + ANSWER_GRACE_MS);
  assert.equal(h.game().phase, "phase3");
  assert.deepEqual(h.game().roundResult!.scores, {});
});

test("an answer tapped as the on-screen timer hits 0 still counts (0.5 s grace); later ones don't", async () => {
  const h = await withPlayers(["ann", "bob", "cat"]);
  await startHostGame(h, binaryPrompts(5));
  const shownEnd = h.game().phaseEndsAt!;
  await h.send("ann", { type: "submit_answer", answer: "yes" });
  h.io.time = shownEnd + ANSWER_GRACE_MS - 100; // screens already show 0
  h.room.tick();
  assert.equal(h.game().phase, "phase1", "still open");
  await h.send("bob", { type: "submit_answer", answer: "no" });
  h.advance(100);
  assert.equal(h.game().phase, "phase2");
  assert.deepEqual(h.game().phase1AnsweredNicknames, ["ann", "bob"]);
  await h.send("cat", { type: "submit_answer", answer: "yes" }); // too late
  await h.send("cat", { type: "submit_prediction", prediction: 1, doubleDown: false });
  assert.deepEqual(h.game().phase1AnsweredNicknames, ["ann", "bob"]);
  assert.deepEqual(h.game().answeredNicknames, [], "cat can't predict after missing phase 1");
});

test("timers are synced: the countdown has a deadline and every game update carries the server clock", async () => {
  const h = await withPlayers(["ann", "bob"]);
  await h.send("host", { type: "lock" });
  await h.send("host", { type: "start_game", numQuestions: 2, phase1Time: 20, phase2Time: 20, mode: "host_questions", hostPrompts: binaryPrompts(2) });
  assert.equal(h.game().phase, "countdown");
  assert.equal(h.game().phaseEndsAt, h.io.time + COUNTDOWN_MS, "screens time the intro from this");
  const gameMsgs = [...h.io.broadcasts, ...h.io.sent.map((s) => s.msg)].filter((m) => m.type === "game");
  assert.ok(gameMsgs.length > 0 && gameMsgs.every((m) => m.type === "game" && m.serverNow === h.io.time));
  h.io.connected.add("tv");
  h.room.connect("tv");
  const tvMsg = h.sentTo("tv").find((m) => m.type === "game");
  assert.ok(tvMsg && tvMsg.type === "game" && tvMsg.serverNow === h.io.time, "late joiners get the clock too");
});

test("the last round is announced even in a one-question game", async () => {
  const h = await withPlayers(["ann", "bob", "cat"]);
  await h.send("host", { type: "lock" });
  await h.send("host", { type: "start_game", numQuestions: 1, phase1Time: 20, phase2Time: 20, mode: "host_questions", hostPrompts: binaryPrompts(1) });
  h.advance(COUNTDOWN_MS);
  assert.equal(h.game().phase, "final_round");
  h.advance(FINAL_INTRO_MS);
  assert.equal(h.game().phase, "phase1");
  const scores = await playBinaryRound(h, ["ann", "bob", "cat"], { ann: 3, bob: 3, cat: 3 }, ["bob"]);
  assert.deepEqual(scores, { ann: 2000, bob: 3000, cat: 2000 });
});

test("skipping the second-to-last question still announces the last round", async () => {
  const h = await withPlayers(["ann", "bob"]);
  await startHostGame(h, binaryPrompts(2));
  await h.send("host", { type: "skip_question" });
  assert.equal(h.game().phase, "final_round");
  assert.equal(h.game().round, 2);
});
