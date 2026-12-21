/**
 * The game engine for one room. Pure TypeScript with no Cloudflare APIs, so it can
 * be unit-tested (party/room.test.ts) and saved/restored as a plain snapshot.
 * party/index.ts wires it to a Durable Object: sockets, storage, alarms, Supabase.
 *
 * Timers are deadlines in state (`phaseDeadline`, `rejoinDeadlines`) rather than
 * setTimeout, so a restarted or redeployed server picks the game up where it was.
 */
import { PROMPTS_BY_BANK, getPromptsForGame } from "../src/lib/prompts";
import { comebackFromRound, computeActualResult, computeScores, pickUnderdogs } from "../src/lib/scoring";
import { ANSWER_GRACE_MS, COUNTDOWN_MS, FINAL_INTRO_MS } from "../src/lib/timing";
import type {
  ClientMessage,
  GameMode,
  GameState,
  LobbyState,
  Player,
  PlayerScore,
  Prompt,
  QuestionBank,
  RoundResult,
  ServerMessage,
  SubmittedQuestion,
} from "../src/lib/types";

export { ANSWER_GRACE_MS, COUNTDOWN_MS, FINAL_INTRO_MS };
export const REJOIN_GRACE_MS = 10 * 60 * 1000;
/** How long a round keeps waiting on a dropped phone before "everyone answered" skips it. */
export const ANSWER_WAIT_MS = 15_000;
export const MAX_MESSAGE_CHARS = 64 * 1024; // host-question games send every prompt at once
export const MAX_ROUNDS = 25;
const MAX_NICKNAME = 20;
const MAX_HOST_NAME = 60;
const MAX_QUESTION_TEXT = 120;
const MAX_OPTION = 40;
const MAX_LABEL = 20;
const MAX_EMOJI = 16;
const GAME_MODES: readonly GameMode[] = ["game_questions", "player_questions", "host_questions"];

export const SNAPSHOT_VERSION = 1;

export type RoomSnapshot = {
  v: typeof SNAPSHOT_VERSION;
  players: Player[];
  locked: boolean;
  hasHost: boolean;
  hostName: string;
  rejoinDeadlines: [string, number][];
  game: GameState;
  phaseDeadline: number | null;
  submittedQuestions: SubmittedQuestion[];
  hostQuestions: Prompt[];
  prompts: Prompt[];
  phase1Answers: [string, string | number][];
  phase2Predictions: [string, string | number][];
  phase2Wagers: [string, boolean][];
  totalScores: [string, number][];
  roundResults: RoundResult[];
  gameStartedAt: number;
};

export type GameRecord = {
  hostName: string;
  startedAt: number;
  endedAt: number;
  playerCount: number;
  totalRounds: number;
  mode: GameMode;
  leaderboard: PlayerScore[];
  rounds: RoundResult[];
  customQuestions: SubmittedQuestion[]; // player- or host-written questions, to save
};

export interface RoomIO {
  roomName(): string;
  now(): number;
  send(connId: string, msg: ServerMessage): void;
  broadcast(msg: ServerMessage): void;
  isConnected(connId: string): boolean;
  validateHostToken(token: string | undefined): Promise<boolean>;
  /** State changed: persist it and reschedule the wake-up for nextDeadline(). */
  onChange(): void;
  onGameEnded(record: GameRecord): void;
  /** The host never came back: the room is gone and its code can be reused. */
  onHostExpired(): void;
}

export function freshGame(): GameState {
  return {
    phase: "lobby",
    round: 0,
    totalRounds: 10,
    prompt: null,
    phaseEndsAt: null,
    phase1Duration: 25,
    phase2Duration: 20,
    roundResult: null,
    leaderboard: [],
    N: 0,
    phase1AnsweredCount: 0,
    phase1AnsweredNicknames: [],
    answeredCount: 0,
    answeredNicknames: [],
    doubleDownUsed: [],
    paused: false,
    pausedTimeRemaining: null,
    submittedQuestionCount: 0,
    mode: "game_questions",
    questionBank: "general",
    comebackBoost: true,
    comebackFromRound: 0,
    underdogs: [],
    history: [],
  };
}

// ---- Input validation ----

function cleanString(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 && s.length <= max ? s : null;
}

/** Optional label: absent/empty → undefined, too long or wrong type → null (invalid). */
function cleanOptional(v: unknown, max: number): string | undefined | null {
  if (v === undefined || v === null || v === "") return undefined;
  return cleanString(v, max);
}

export function sanitizePrompt(raw: unknown, fallbackId: string): Prompt | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const text = cleanString(r.text, MAX_QUESTION_TEXT);
  if (!text) return null;
  const id = typeof r.id === "string" && r.id.length > 0 && r.id.length <= 64 ? r.id : fallbackId;
  if (r.type === "binary") return { id, text, type: "binary" };
  if (r.type === "scale") {
    const labelLow = cleanOptional(r.labelLow, MAX_LABEL);
    const labelHigh = cleanOptional(r.labelHigh, MAX_LABEL);
    if (labelLow === null || labelHigh === null) return null;
    return { id, text, type: "scale", ...(labelLow ? { labelLow } : {}), ...(labelHigh ? { labelHigh } : {}) };
  }
  if (r.type === "multiple_choice") {
    if (!Array.isArray(r.options) || r.options.length < 2 || r.options.length > 4) return null;
    const options = r.options.map((o) => cleanString(o, MAX_OPTION));
    if (options.some((o) => o === null)) return null;
    if (new Set(options).size !== options.length) return null;
    return { id, text, type: "multiple_choice", options: options as string[] };
  }
  return null;
}

function validAnswer(prompt: Prompt, answer: unknown): string | number | null {
  if (prompt.type === "binary") return answer === "yes" || answer === "no" ? answer : null;
  if (prompt.type === "multiple_choice") {
    return typeof answer === "string" && (prompt.options ?? []).includes(answer) ? answer : null;
  }
  return typeof answer === "number" && Number.isInteger(answer) && answer >= 1 && answer <= 10 ? answer : null;
}

function validPrediction(prompt: Prompt, prediction: unknown, answered: number): string | number | null {
  if (prompt.type === "binary") {
    return typeof prediction === "number" && Number.isInteger(prediction) && prediction >= 0 && prediction <= answered
      ? prediction
      : null;
  }
  if (prompt.type === "multiple_choice") {
    return typeof prediction === "string" && (prompt.options ?? []).includes(prediction) ? prediction : null;
  }
  if (typeof prediction !== "number" || !Number.isFinite(prediction) || prediction < 1 || prediction > 10) return null;
  return Math.round(prediction * 10) / 10;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.min(max, Math.max(min, n));
}

function rerank(board: PlayerScore[]): PlayerScore[] {
  // Competition ranking: ties share a rank, the next rank skips (1, 1, 3)
  let rank = 1;
  return board.map((s, i) => {
    if (i > 0 && s.total < board[i - 1].total) rank = i + 1;
    return { ...s, rank };
  });
}

export class GameRoom {
  private players: Player[] = [];
  private locked = false;
  private hasHost = false;
  private hostName = "Host";
  private rejoinDeadlines = new Map<string, number>(); // nickname -> when their slot is dropped
  private game: GameState = freshGame();
  private phaseDeadline: number | null = null; // when countdown/phase1/phase2 auto-advances
  private submittedQuestions: SubmittedQuestion[] = [];
  private hostQuestions: Prompt[] = [];
  private prompts: Prompt[] = [];
  private phase1Answers = new Map<string, string | number>();
  private phase2Predictions = new Map<string, string | number>();
  private phase2Wagers = new Map<string, boolean>();
  private totalScores = new Map<string, number>();
  private roundResults: RoundResult[] = [];
  private gameStartedAt = 0;
  private io: RoomIO;

  constructor(io: RoomIO, saved?: RoomSnapshot | null) {
    this.io = io;
    if (saved && saved.v === SNAPSHOT_VERSION) this.restore(saved);
  }

  // ---- Persistence ----

  snapshot(): RoomSnapshot {
    return {
      v: SNAPSHOT_VERSION,
      players: this.players,
      locked: this.locked,
      hasHost: this.hasHost,
      hostName: this.hostName,
      rejoinDeadlines: [...this.rejoinDeadlines],
      game: this.game,
      phaseDeadline: this.phaseDeadline,
      submittedQuestions: this.submittedQuestions,
      hostQuestions: this.hostQuestions,
      prompts: this.prompts,
      phase1Answers: [...this.phase1Answers],
      phase2Predictions: [...this.phase2Predictions],
      phase2Wagers: [...this.phase2Wagers],
      totalScores: [...this.totalScores],
      roundResults: this.roundResults,
      gameStartedAt: this.gameStartedAt,
    };
  }

  private restore(s: RoomSnapshot) {
    this.players = s.players;
    this.locked = s.locked;
    this.hasHost = s.hasHost;
    this.hostName = s.hostName;
    this.rejoinDeadlines = new Map(s.rejoinDeadlines);
    this.game = { ...freshGame(), ...s.game };
    this.phaseDeadline = s.phaseDeadline;
    this.submittedQuestions = s.submittedQuestions;
    this.hostQuestions = s.hostQuestions;
    this.prompts = s.prompts;
    this.phase1Answers = new Map(s.phase1Answers);
    this.phase2Predictions = new Map(s.phase2Predictions);
    this.phase2Wagers = new Map(s.phase2Wagers);
    this.totalScores = new Map(s.totalScores);
    this.roundResults = s.roundResults;
    this.gameStartedAt = s.gameStartedAt;
    // Sockets don't survive a restart: everyone gets the usual grace period to reconnect.
    const graceEnds = this.io.now() + REJOIN_GRACE_MS;
    for (const p of this.players) {
      if (!this.io.isConnected(p.id) && !this.rejoinDeadlines.has(p.nickname)) {
        this.rejoinDeadlines.set(p.nickname, graceEnds);
      }
    }
  }

  /** True when nothing worth keeping is left (no host, no game). */
  isDormant(): boolean {
    return !this.hasHost && this.players.length === 0 && this.game.phase === "lobby";
  }

  nextDeadline(): number | null {
    const all = [...this.rejoinDeadlines.values()];
    if (this.phaseDeadline !== null) all.push(this.phaseDeadline);
    // When a dropped phone stops being waited on, re-check "everyone answered"
    const now = this.io.now();
    for (const t of this.answerWaitEnds()) if (t > now) all.push(t);
    return all.length > 0 ? Math.min(...all) : null;
  }

  /** Run whatever is due: phase auto-advance and expired reconnect windows. */
  tick() {
    const now = this.io.now();
    if (this.phaseDeadline !== null && now >= this.phaseDeadline) {
      this.phaseDeadline = null;
      const phase = this.game.phase;
      if (phase === "countdown") this.beginRound();
      else if (phase === "final_round") this.startPhase1();
      else if (phase === "phase1") this.startPhase2();
      else if (phase === "phase2") this.startPhase3();
    }
    for (const [nickname, at] of [...this.rejoinDeadlines]) {
      if (now >= at) this.expirePlayer(nickname);
    }
    if (!this.game.paused) this.advanceIfEveryoneAnswered();
    this.io.onChange();
  }

  info() {
    return {
      exists: this.hasHost,
      hostActive: this.hasHost && !this.rejoinDeadlines.has(this.hostName),
      inProgress: this.hasHost && this.locked,
      playerNicknames: this.members().map((p) => p.nickname),
    };
  }

  // ---- Helpers ----

  private members(): Player[] {
    return this.players.filter((p) => !p.isHost);
  }

  private sender(connId: string): Player | undefined {
    return this.players.find((p) => p.id === connId);
  }

  private isHostConn(connId: string): boolean {
    return this.sender(connId)?.isHost === true;
  }

  private visibleLobby(): LobbyState {
    const members = this.members();
    return {
      players: members,
      locked: this.locked,
      N: members.length,
      disconnectedNicknames: [...this.rejoinDeadlines.keys()],
    };
  }

  private broadcastLobby() {
    this.io.broadcast({ type: "state", lobby: this.visibleLobby() });
    this.io.onChange();
  }

  private broadcastGame() {
    this.io.broadcast(this.gameMessage());
    this.io.onChange();
  }

  /** Game state plus the server's clock, so every screen can correct for its own clock. */
  private gameMessage(): ServerMessage {
    return { type: "game", game: this.game, serverNow: this.io.now() };
  }

  private buildLeaderboard(roundScores?: Record<string, number>): PlayerScore[] {
    const board = this.members().map((p) => ({
      nickname: p.nickname,
      emoji: p.emoji,
      total: this.totalScores.get(p.nickname) ?? 0,
      roundScore: roundScores?.[p.nickname] ?? 0,
    }));
    board.sort((a, b) => b.total - a.total);
    return rerank(board);
  }

  /** Players we're waiting on: connected players (a dropped phone shouldn't stall the room). */
  /** When each dropped player was disconnected (derived from their rejoin deadline). */
  private droppedAt(nickname: string): number | null {
    const deadline = this.rejoinDeadlines.get(nickname);
    return deadline === undefined ? null : deadline - REJOIN_GRACE_MS;
  }

  /**
   * Players the current phase waits on: connected ones, plus anyone who dropped less than
   * ANSWER_WAIT_MS ago (a locked screen or Wi-Fi blip shouldn't cost them the round). While the
   * host has paused, everyone is waited on.
   */
  private waitedOnMembers(): Player[] {
    const now = this.io.now();
    return this.members().filter((p) => {
      const dropped = this.droppedAt(p.nickname);
      return dropped === null || this.game.paused || now < dropped + ANSWER_WAIT_MS;
    });
  }

  /** When dropped players who still owe an answer this phase stop being waited on. */
  private answerWaitEnds(): number[] {
    if (this.game.paused || (this.game.phase !== "phase1" && this.game.phase !== "phase2")) return [];
    const owes = (nick: string) =>
      this.game.phase === "phase1"
        ? !this.phase1Answers.has(nick)
        : this.phase1Answers.has(nick) && !this.phase2Predictions.has(nick);
    const ends: number[] = [];
    for (const p of this.members()) {
      const dropped = this.droppedAt(p.nickname);
      if (dropped !== null && owes(p.nickname)) ends.push(dropped + ANSWER_WAIT_MS);
    }
    return ends;
  }

  private allAnswered(phase: "phase1" | "phase2"): boolean {
    if (phase === "phase1") {
      const waitingOn = this.waitedOnMembers();
      return waitingOn.length > 0 && waitingOn.every((p) => this.phase1Answers.has(p.nickname));
    }
    if (this.phase1Answers.size === 0) return true;
    const active = new Set(this.waitedOnMembers().map((p) => p.nickname));
    const waitingOn = [...this.phase1Answers.keys()].filter((nick) => active.has(nick));
    return waitingOn.length > 0 && waitingOn.every((nick) => this.phase2Predictions.has(nick));
  }

  private advanceIfEveryoneAnswered() {
    if (this.game.phase === "phase1" && this.allAnswered("phase1")) this.startPhase2();
    else if (this.game.phase === "phase2" && this.allAnswered("phase2")) this.startPhase3();
  }

  private resetRoom() {
    this.hasHost = false;
    this.phaseDeadline = null;
    this.submittedQuestions = [];
    this.hostQuestions = [];
    this.players = [];
    this.locked = false;
    this.rejoinDeadlines.clear();
    this.game = freshGame();
  }

  /** Drop a player's slot (kick, leave, or reconnect window ran out). */
  private removePlayer(nickname: string) {
    this.rejoinDeadlines.delete(nickname);
    this.players = this.players.filter((p) => p.nickname !== nickname);
    if (this.game.phase !== "lobby") {
      this.game = {
        ...this.game,
        leaderboard: rerank(this.game.leaderboard.filter((s) => s.nickname !== nickname)),
        N: this.members().length,
      };
    }
    this.broadcastLobby();
    if (this.game.phase !== "lobby") this.broadcastGame();
    this.advanceIfEveryoneAnswered();
  }

  private expirePlayer(nickname: string) {
    const player = this.players.find((p) => p.nickname === nickname);
    this.rejoinDeadlines.delete(nickname);
    if (!player) return;
    if (player.isHost) {
      // Host never came back: close the room and free the code
      this.resetRoom();
      this.io.broadcast({ type: "disbanded" });
      this.io.onHostExpired();
      this.io.onChange();
      return;
    }
    this.removePlayer(nickname);
  }

  // ---- Game flow ----

  private startNewGame(opts: {
    mode: GameMode;
    totalRounds: number;
    phase1Duration: number;
    phase2Duration: number;
    questionBank: QuestionBank;
    comebackBoost: boolean;
  }) {
    this.totalScores.clear();
    this.members().forEach((p) => this.totalScores.set(p.nickname, 0));
    this.roundResults = [];
    this.gameStartedAt = this.io.now();
    this.phase1Answers.clear();
    this.phase2Predictions.clear();
    this.phase2Wagers.clear();
    this.locked = true;
    this.game = {
      ...freshGame(),
      round: 1,
      totalRounds: opts.totalRounds,
      phase1Duration: opts.phase1Duration,
      phase2Duration: opts.phase2Duration,
      N: this.members().length,
      mode: opts.mode,
      questionBank: opts.questionBank,
      comebackBoost: opts.comebackBoost,
      comebackFromRound: comebackFromRound(opts.totalRounds),
    };
  }

  private startCountdown() {
    // Screens time the intro (rules slides, 3‑2‑1) from phaseEndsAt, so they stay in step
    const phaseEndsAt = this.io.now() + COUNTDOWN_MS;
    this.phaseDeadline = phaseEndsAt;
    this.game = { ...this.game, phase: "countdown", round: 1, phaseEndsAt };
    this.broadcastLobby();
    this.broadcastGame();
  }

  /** Start the current round, announcing it first if it's the last one. */
  private beginRound() {
    if (this.game.round - 1 >= this.prompts.length) {
      this.endGame();
      return;
    }
    if (this.game.round >= this.game.totalRounds) this.startFinalIntro();
    else this.startPhase1();
  }

  /** "Last round: double points" screen before the final question (every game, any length). */
  private startFinalIntro() {
    const phaseEndsAt = this.io.now() + FINAL_INTRO_MS;
    this.phaseDeadline = phaseEndsAt;
    this.game = {
      ...this.game,
      phase: "final_round",
      prompt: null,
      phaseEndsAt,
      roundResult: null,
      answeredCount: 0,
      answeredNicknames: [],
      phase1AnsweredCount: 0,
      phase1AnsweredNicknames: [],
      paused: false,
      pausedTimeRemaining: null,
      // Known now so the announcement can already tell boosted players
      underdogs: this.pickRoundUnderdogs(),
    };
    this.broadcastGame();
  }

  /** Who gets the Final Chance Boost this round, from the current standings. */
  private pickRoundUnderdogs(): string[] {
    return this.game.comebackBoost && this.game.round >= this.game.comebackFromRound
      ? pickUnderdogs(this.members().map((p) => ({ nickname: p.nickname, total: this.totalScores.get(p.nickname) ?? 0 })))
      : [];
  }

  private startPhase1() {
    const promptIndex = this.game.round - 1;
    if (promptIndex >= this.prompts.length) {
      this.endGame();
      return;
    }
    this.phase1Answers.clear();
    this.phase2Predictions.clear();
    this.phase2Wagers.clear();

    const underdogs = this.pickRoundUnderdogs();

    const phaseEndsAt = this.io.now() + this.game.phase1Duration * 1000;
    this.phaseDeadline = phaseEndsAt + ANSWER_GRACE_MS;
    this.game = {
      ...this.game,
      phase: "phase1",
      prompt: this.prompts[promptIndex],
      phaseEndsAt,
      roundResult: null,
      answeredCount: 0,
      answeredNicknames: [],
      phase1AnsweredCount: 0,
      phase1AnsweredNicknames: [],
      paused: false,
      pausedTimeRemaining: null,
      underdogs,
    };
    this.broadcastGame();
  }

  private startPhase2() {
    if (this.game.phase !== "phase1") return;
    // Nobody answered: skip predictions, everyone scores 0
    if (this.phase1Answers.size === 0) {
      this.startPhase3();
      return;
    }
    const phaseEndsAt = this.io.now() + this.game.phase2Duration * 1000;
    this.phaseDeadline = phaseEndsAt + ANSWER_GRACE_MS;
    this.game = {
      ...this.game,
      phase: "phase2",
      phaseEndsAt,
      phase1AnsweredCount: this.phase1Answers.size,
      phase1AnsweredNicknames: [...this.phase1Answers.keys()],
      answeredCount: 0,
      answeredNicknames: [],
      paused: false,
      pausedTimeRemaining: null,
    };
    this.broadcastGame();
  }

  private startPhase3() {
    if (this.game.phase !== "phase1" && this.game.phase !== "phase2") return;
    this.phaseDeadline = null;
    const prompt = this.game.prompt!;
    const actual = computeActualResult(prompt, this.phase1Answers);
    // Vote share and YES counts are relative to who actually answered
    const scoringN = this.phase1Answers.size || this.members().length;
    const underdogs = this.game.underdogs;
    const finalRound = this.game.round >= this.game.totalRounds;
    const scores = computeScores(
      prompt,
      this.phase1Answers,
      this.phase2Predictions,
      this.phase2Wagers,
      actual,
      scoringN,
      new Set(underdogs),
      finalRound,
    );
    Object.entries(scores).forEach(([nickname, pts]) => {
      this.totalScores.set(nickname, (this.totalScores.get(nickname) ?? 0) + pts);
    });

    const roundResult: RoundResult = {
      prompt,
      phase1Answers: Object.fromEntries(this.phase1Answers),
      phase2Predictions: Object.fromEntries(this.phase2Predictions),
      phase2Wagers: Object.fromEntries(this.phase2Wagers),
      actualResult: actual,
      scores,
      underdogs,
      finalRound,
    };
    this.roundResults.push(roundResult);

    this.game = {
      ...this.game,
      phase: "phase3",
      phaseEndsAt: null,
      roundResult,
      leaderboard: this.buildLeaderboard(scores),
    };
    this.broadcastGame();
    // No auto-advance: the host moves on
  }

  private startLeaderboard() {
    if (this.game.round >= this.game.totalRounds) {
      this.endGame();
      return;
    }
    this.game = { ...this.game, phase: "leaderboard", phaseEndsAt: null };
    this.broadcastGame();
  }

  private advanceToNextRound() {
    this.game = { ...this.game, round: this.game.round + 1 };
    this.beginRound();
  }

  private endGame() {
    this.phaseDeadline = null;
    const leaderboard = this.buildLeaderboard();
    this.game = {
      ...this.game,
      phase: "ended",
      phaseEndsAt: null,
      leaderboard,
      underdogs: [],
      history: this.roundResults,
    };
    this.broadcastGame();
    this.io.onGameEnded({
      hostName: this.hostName,
      startedAt: this.gameStartedAt,
      endedAt: this.io.now(),
      playerCount: this.members().length,
      totalRounds: this.game.totalRounds,
      mode: this.game.mode,
      leaderboard,
      rounds: this.roundResults,
      customQuestions:
        this.game.mode === "player_questions"
          ? this.submittedQuestions
          : this.game.mode === "host_questions"
          ? this.hostQuestions.map((q) => ({ ...q, submittedBy: this.hostName }))
          : [],
    });
  }

  // ---- Connection lifecycle ----

  connect(connId: string) {
    this.io.send(connId, { type: "state", lobby: this.visibleLobby() });
    if (this.game.phase !== "lobby") this.io.send(connId, this.gameMessage());
  }

  disconnect(connId: string) {
    const player = this.sender(connId);
    if (!player) return;
    this.rejoinDeadlines.set(player.nickname, this.io.now() + REJOIN_GRACE_MS);
    if (player.isHost) this.io.broadcast({ type: "host_disconnected" });
    this.broadcastLobby();
    // No answer check here: the round keeps waiting ANSWER_WAIT_MS (see tick / nextDeadline)
  }

  /** Point an existing slot at a new connection (reconnect / takeover of a dropped slot). */
  private reattach(player: Player, connId: string) {
    const wasAway = this.rejoinDeadlines.delete(player.nickname);
    player.id = connId;
    if (player.isHost) this.hasHost = true;
    this.io.send(connId, { type: "connected", roomId: this.io.roomName(), isHost: player.isHost });
    if (player.isHost && wasAway) this.io.broadcast({ type: "host_reconnected" });
    this.broadcastLobby();
    if (this.game.phase !== "lobby") this.io.send(connId, this.gameMessage());
  }

  // ---- Messages ----

  async message(connId: string, raw: string) {
    if (raw.length > MAX_MESSAGE_CHARS) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") return;

    switch (msg.type) {
      case "join":
        return this.handleJoin(connId, msg);
      case "rejoin":
        return this.handleRejoin(connId, msg);
      case "lock":
        if (!this.isHostConn(connId)) return;
        this.locked = true;
        this.broadcastLobby();
        return;
      case "set_emoji":
        return this.handleSetEmoji(connId, msg.emoji);
      case "start_game":
        return this.handleStartGame(connId, msg);
      case "submit_question":
        return this.handleSubmitQuestion(connId, msg);
      case "delete_question":
        if (!this.isHostConn(connId) || this.game.phase !== "question_submission") return;
        this.submittedQuestions = this.submittedQuestions.filter((q) => q.id !== msg.id);
        this.game = { ...this.game, submittedQuestionCount: this.submittedQuestions.length };
        this.broadcastGame();
        return;
      case "begin_game":
        if (!this.isHostConn(connId) || this.game.phase !== "question_submission") return;
        if (this.submittedQuestions.length < this.game.totalRounds) return;
        this.prompts = (msg.shuffle ? shuffle(this.submittedQuestions) : [...this.submittedQuestions]).slice(
          0,
          this.game.totalRounds,
        );
        this.totalScores.clear();
        this.members().forEach((p) => this.totalScores.set(p.nickname, 0));
        this.startCountdown();
        return;
      case "submit_answer":
        return this.handleAnswer(connId, msg.answer);
      case "submit_prediction":
        return this.handlePrediction(connId, msg.prediction, msg.doubleDown);
      case "next_round":
        return this.handleNextRound(connId);
      case "disband_room":
        if (!this.isHostConn(connId)) return;
        this.resetRoom();
        this.io.broadcast({ type: "disbanded" });
        this.io.onChange();
        return;
      case "reset_to_lobby":
        if (!this.isHostConn(connId)) return;
        this.phaseDeadline = null;
        this.submittedQuestions = [];
        this.hostQuestions = [];
        this.locked = false;
        this.game = freshGame();
        this.broadcastLobby();
        this.broadcastGame();
        return;
      case "kick_player": {
        if (!this.isHostConn(connId)) return;
        const kicked = this.players.find((p) => p.nickname === msg.nickname && !p.isHost);
        if (!kicked) return;
        this.io.send(kicked.id, { type: "kicked" });
        this.removePlayer(kicked.nickname);
        return;
      }
      case "leave": {
        const player = this.sender(connId);
        if (!player || player.isHost) return;
        this.removePlayer(player.nickname);
        return;
      }
      case "pause_timer": {
        if (!this.isHostConn(connId)) return;
        if ((this.game.phase !== "phase1" && this.game.phase !== "phase2") || this.game.paused) return;
        const remaining = this.game.phaseEndsAt ? Math.max(0, this.game.phaseEndsAt - this.io.now()) : 0;
        this.phaseDeadline = null;
        this.game = { ...this.game, paused: true, pausedTimeRemaining: remaining, phaseEndsAt: null };
        this.broadcastGame();
        return;
      }
      case "resume_timer": {
        if (!this.isHostConn(connId) || !this.game.paused) return;
        const phaseEndsAt = this.io.now() + (this.game.pausedTimeRemaining ?? 0);
        this.phaseDeadline = phaseEndsAt + ANSWER_GRACE_MS;
        this.game = { ...this.game, paused: false, pausedTimeRemaining: null, phaseEndsAt };
        this.broadcastGame();
        this.advanceIfEveryoneAnswered(); // anyone who dropped during the pause may be skipped now
        return;
      }
      case "skip_question":
        if (!this.isHostConn(connId)) return;
        if (this.game.phase !== "phase1" && this.game.phase !== "phase2") return;
        this.phaseDeadline = null;
        if (this.game.round >= this.game.totalRounds) this.endGame();
        else this.advanceToNextRound();
        return;
    }
  }

  private async handleJoin(connId: string, msg: Extract<ClientMessage, { type: "join" }>) {
    const joiningAsHost = msg.isHost === true;
    const nickname = cleanString(msg.nickname, joiningAsHost ? MAX_HOST_NAME : MAX_NICKNAME);
    if (!nickname) return;

    // Taking over a dropped slot is allowed even when locked; never someone who's still here
    const taken = this.players.find((p) => p.nickname.toLowerCase() === nickname.toLowerCase());
    if (taken) {
      if (!this.rejoinDeadlines.has(taken.nickname)) {
        this.io.send(connId, { type: "nickname_taken" });
        return;
      }
      // The host's slot needs the host's token
      if (taken.isHost && !(await this.io.validateHostToken(msg.hostToken))) {
        this.io.send(connId, { type: "unauthorized" });
        return;
      }
      this.reattach(taken, connId);
      return;
    }

    if (this.locked || this.sender(connId)) return;
    if (!joiningAsHost && !this.hasHost) {
      this.io.send(connId, { type: "room_not_found" });
      return;
    }
    if (joiningAsHost && !(await this.io.validateHostToken(msg.hostToken))) {
      this.io.send(connId, { type: "unauthorized" });
      return;
    }

    this.players.push({ id: connId, nickname, isHost: joiningAsHost });
    if (joiningAsHost) {
      this.hasHost = true;
      this.hostName = nickname;
    }
    this.broadcastLobby();
    this.io.send(connId, { type: "connected", roomId: this.io.roomName(), isHost: joiningAsHost });
  }

  private async handleRejoin(connId: string, msg: Extract<ClientMessage, { type: "rejoin" }>) {
    const player = this.players.find((p) => p.nickname === msg.nickname);
    if (!player) {
      this.io.send(connId, { type: "room_not_found" });
      return;
    }
    if (player.isHost && !(await this.io.validateHostToken(msg.hostToken))) {
      this.io.send(connId, { type: "unauthorized" });
      return;
    }
    // The old connection is still open: this is a second tab
    if (player.id !== connId && this.io.isConnected(player.id)) {
      this.io.send(connId, { type: "duplicate_tab" });
      return;
    }
    this.reattach(player, connId);
  }

  private handleSetEmoji(connId: string, emoji: unknown) {
    const player = this.sender(connId);
    const clean = cleanString(emoji, MAX_EMOJI);
    if (!player || player.isHost || !clean) return;
    player.emoji = clean;
    this.broadcastLobby();
    // Keep the TV leaderboard's avatar in sync
    if (this.game.phase !== "lobby" && this.game.leaderboard.length > 0) {
      this.game = {
        ...this.game,
        leaderboard: this.game.leaderboard.map((s) => (s.nickname === player.nickname ? { ...s, emoji: clean } : s)),
      };
      this.broadcastGame();
    }
  }

  private handleStartGame(connId: string, msg: Extract<ClientMessage, { type: "start_game" }>) {
    if (!this.isHostConn(connId) || this.game.phase !== "lobby") return;
    const mode: GameMode = GAME_MODES.includes(msg.mode) ? msg.mode : "game_questions";
    const numQuestions = clampInt(msg.numQuestions, 1, MAX_ROUNDS, 10);
    const settings = {
      mode,
      phase1Duration: clampInt(msg.phase1Time, 10, 60, 20),
      phase2Duration: clampInt(msg.phase2Time, 10, 60, 30),
      comebackBoost: msg.comebackBoost !== false,
    };

    if (mode === "host_questions") {
      const raw = Array.isArray(msg.hostPrompts) ? msg.hostPrompts.slice(0, numQuestions) : [];
      const prompts = raw.map((p, i) => sanitizePrompt(p, `hq_${i}`));
      if (prompts.length !== numQuestions || prompts.some((p) => p === null)) {
        // Unlock so the host can fix the questions and try again
        this.locked = false;
        this.broadcastLobby();
        this.io.send(connId, {
          type: "error",
          message: `Couldn't start: ${numQuestions} valid questions are needed (got ${prompts.filter(Boolean).length}).`,
        });
        return;
      }
      this.hostQuestions = prompts as Prompt[];
      this.prompts = this.hostQuestions;
      this.startNewGame({ ...settings, totalRounds: this.prompts.length, questionBank: "general" });
      this.startCountdown();
      return;
    }

    if (mode === "player_questions") {
      this.submittedQuestions = [];
      this.startNewGame({ ...settings, totalRounds: numQuestions, questionBank: "general" });
      this.game = { ...this.game, phase: "question_submission", round: 0 };
      this.broadcastLobby();
      this.broadcastGame();
      return;
    }

    const questionBank: QuestionBank =
      typeof msg.questionBank === "string" && Object.hasOwn(PROMPTS_BY_BANK, msg.questionBank)
        ? msg.questionBank
        : "general";
    const totalRounds = Math.min(numQuestions, PROMPTS_BY_BANK[questionBank].length);
    this.prompts = getPromptsForGame(totalRounds, questionBank);
    this.startNewGame({ ...settings, totalRounds, questionBank });
    this.startCountdown();
  }

  private handleSubmitQuestion(connId: string, msg: Extract<ClientMessage, { type: "submit_question" }>) {
    if (this.game.phase !== "question_submission") return;
    if (this.submittedQuestions.length >= this.game.totalRounds) return;
    const player = this.sender(connId);
    if (!player) return;
    const id = `pq_${this.io.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const prompt = sanitizePrompt(
      { id, text: msg.text, type: msg.questionType, options: msg.options, labelLow: msg.labelLow, labelHigh: msg.labelHigh },
      id,
    );
    if (!prompt) return;
    const question: SubmittedQuestion = { ...prompt, submittedBy: player.isHost ? "Host" : player.nickname };
    this.submittedQuestions.push(question);
    this.game = { ...this.game, submittedQuestionCount: this.submittedQuestions.length };
    this.broadcastGame();
    const host = this.players.find((p) => p.isHost);
    if (host) this.io.send(host.id, { type: "question_received", question });
  }

  private handleAnswer(connId: string, answer: unknown) {
    if (this.game.phase !== "phase1" || !this.game.prompt) return;
    const player = this.sender(connId);
    if (!player || player.isHost || this.phase1Answers.has(player.nickname)) return;
    const value = validAnswer(this.game.prompt, answer);
    if (value === null) return;
    this.phase1Answers.set(player.nickname, value);
    this.game = {
      ...this.game,
      answeredCount: this.game.answeredCount + 1,
      answeredNicknames: [...this.game.answeredNicknames, player.nickname],
    };
    this.broadcastGame();
    this.advanceIfEveryoneAnswered();
  }

  private handlePrediction(connId: string, prediction: unknown, doubleDown: unknown) {
    if (this.game.phase !== "phase2" || !this.game.prompt) return;
    const player = this.sender(connId);
    if (!player || this.phase2Predictions.has(player.nickname)) return;
    if (!this.phase1Answers.has(player.nickname)) return; // missed phase 1
    const value = validPrediction(this.game.prompt, prediction, this.phase1Answers.size);
    if (value === null) return;
    // One Double Down per game
    const doubled = doubleDown === true && !this.game.doubleDownUsed.includes(player.nickname);
    this.phase2Predictions.set(player.nickname, value);
    this.phase2Wagers.set(player.nickname, doubled);
    this.game = {
      ...this.game,
      answeredCount: this.game.answeredCount + 1,
      answeredNicknames: [...this.game.answeredNicknames, player.nickname],
      doubleDownUsed: doubled ? [...this.game.doubleDownUsed, player.nickname] : this.game.doubleDownUsed,
    };
    this.broadcastGame();
    this.advanceIfEveryoneAnswered();
  }

  private handleNextRound(connId: string) {
    if (!this.isHostConn(connId)) return;
    switch (this.game.phase) {
      case "phase1":
        return this.startPhase2();
      case "phase2":
        return this.startPhase3();
      case "phase3":
        return this.startLeaderboard();
      case "leaderboard":
        return this.advanceToNextRound();
    }
  }
}

function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
