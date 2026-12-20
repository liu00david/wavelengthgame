// Shared between the Next.js app and the party server (party/room.ts) — the single
// source of truth for the wire protocol.
import type { QuestionBank, Prompt, PromptType } from "./prompts";
export type { QuestionBank, Prompt, PromptType };

export type Player = { id: string; nickname: string; isHost: boolean; emoji?: string };

export type LobbyState = {
  players: Player[];
  locked: boolean;
  N: number;
  disconnectedNicknames: string[];
};

export type GameMode = "game_questions" | "player_questions" | "host_questions";

export type GamePhase =
  | "lobby"
  | "question_submission"
  | "countdown"
  | "final_round" // "Last round — double points" announcement before the final question
  | "phase1"
  | "phase2"
  | "phase3"
  | "leaderboard"
  | "ended";

export type PlayerScore = {
  nickname: string;
  emoji?: string;
  total: number;
  roundScore: number; // points earned this round
  rank?: number;
};

export type RoundResult = {
  prompt: Prompt;
  phase1Answers: Record<string, string | number>; // nickname -> answer
  phase2Predictions: Record<string, string | number>; // nickname -> prediction
  phase2Wagers: Record<string, boolean>; // nickname -> doubled down?
  actualResult: string | number; // the real answer (count/average/winner)
  scores: Record<string, number>; // nickname -> points this round (after Double Down / Underdog)
  underdogs?: string[]; // nicknames whose points were boosted this round
  finalRound?: boolean; // the last question: worth double points
};

export type SubmittedQuestion = Prompt & { submittedBy: string };

export type GameState = {
  phase: GamePhase;
  round: number; // 1-indexed
  totalRounds: number;
  prompt: Prompt | null;
  phaseEndsAt: number | null; // server-clock unix ms; set for countdown, final_round, phase1, phase2
  phase1Duration: number; // seconds
  phase2Duration: number; // seconds
  roundResult: RoundResult | null;
  leaderboard: PlayerScore[];
  N: number;
  phase1AnsweredCount: number; // how many players answered phase1 (used as N for binary scoring)
  phase1AnsweredNicknames: string[]; // who answered phase1 (used to determine phase2 eligibility)
  answeredCount: number;
  answeredNicknames: string[]; // who has submitted in current phase
  doubleDownUsed: string[]; // nicknames who have already used their one double down
  paused: boolean;
  pausedTimeRemaining: number | null; // ms remaining when paused
  submittedQuestionCount: number;
  mode: GameMode;
  questionBank: QuestionBank;
  comebackBoost: boolean; // Underdog Boost enabled for this game
  comebackFromRound: number; // first round where the Underdog Boost can apply
  underdogs: string[]; // players boosted in the current round
  history: RoundResult[]; // every round's result — only filled once the game has ended
};

export type ServerMessage =
  | { type: "state"; lobby: LobbyState }
  | { type: "game"; game: GameState; serverNow?: number } // serverNow: server clock, for syncing timers
  | { type: "connected"; roomId: string; isHost: boolean }
  | { type: "room_not_found" }
  | { type: "unauthorized" }
  | { type: "kicked" }
  | { type: "disbanded" }
  | { type: "host_disconnected" }
  | { type: "host_reconnected" }
  | { type: "duplicate_tab" }
  | { type: "nickname_taken" }
  | { type: "error"; message: string }
  | { type: "question_received"; question: SubmittedQuestion };

export type ClientMessage =
  | { type: "join"; nickname: string; isHost?: boolean; hostToken?: string }
  | { type: "rejoin"; nickname: string; hostToken?: string }
  | { type: "lock" }
  | { type: "start_game"; numQuestions: number; phase1Time: number; phase2Time: number; mode: GameMode; hostPrompts?: Prompt[]; questionBank?: QuestionBank; comebackBoost?: boolean }
  | { type: "submit_answer"; answer: string | number }
  | { type: "submit_prediction"; prediction: string | number; doubleDown: boolean }
  | { type: "next_round" } // host only
  | { type: "disband_room" } // host only — resets hasHost so room appears gone
  | { type: "reset_to_lobby" } // host only — unlock room, return to lobby phase
  | { type: "kick_player"; nickname: string }
  | { type: "skip_question" }
  | { type: "set_emoji"; emoji: string }
  | { type: "leave" } // player voluntarily leaves
  | { type: "pause_timer" } // host only — pause current phase timer
  | { type: "resume_timer" } // host only — resume current phase timer
  | { type: "submit_question"; text: string; questionType: PromptType; options?: string[]; labelLow?: string; labelHigh?: string }
  | { type: "delete_question"; id: string } // host only
  | { type: "begin_game"; shuffle?: boolean }; // host only — start countdown after question_submission phase
