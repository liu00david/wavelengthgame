// Pure scoring rules, shared by the party server and the UI. Covered by tests/scoring.test.ts.
import type { Prompt, PromptType } from "./prompts";

/**
 * Bonuses add up: each one adds another 1× of the round's base score.
 * - Double Down (once per game): 2×
 * - The last round of every game: 2× for everyone
 * - Final Chance Boost (called "underdog" in code): 2× for last place in the final rounds
 * Any two make 3×, all three make 4×.
 */
export const DOUBLE_DOWN_MULTIPLIER = 2;
export const FINAL_ROUND_MULTIPLIER = 2;
/** A Double Down on the last round: 1× + 1× + 1×. */
export const FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER = 3;
/** Final Chance Boost: last place (bottom 2 with 6+ players) in the final rounds. */
export const UNDERDOG_MULTIPLIER = 2;
export const UNDERDOG_MIN_PLAYERS = 3;
export const UNDERDOG_TWO_SLOT_PLAYERS = 6;

export function calculateProximityScore(
  prediction: string | number,
  actual: string | number,
  N: number,
  type: PromptType,
  voteCounts?: Map<string, number>,
): number {
  if (type === "multiple_choice") {
    // actual may be "|"-joined tied winners
    const predStr = String(prediction).trim();
    const winners = String(actual).split("|").map((w) => w.trim());
    if (!winners.includes(predStr)) return 0;
    // Rarer winners pay more: 1125 - 500 * (votes_for_winner / N)
    const votes = voteCounts?.get(predStr) ?? 0;
    const score = N > 0 ? 1125 - 500 * (votes / N) : 1000;
    return Math.max(0, Math.round(score));
  }

  const diff = Math.abs(Number(prediction) - Number(actual));

  if (type === "binary") {
    // Linear: off by half the room = 0
    const score = N > 0 ? 1000 - 2000 * (diff / N) : diff === 0 ? 1000 : 0;
    return Math.max(0, Math.round(score));
  }

  // Scale: quadratic, off by 2.0 = 0
  return Math.max(0, Math.round(1000 - 250 * diff * diff));
}

export function computeVoteCounts(answers: Map<string, string | number>): Map<string, number> {
  const counts = new Map<string, number>();
  answers.forEach((v) => {
    const key = String(v);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  return counts;
}

export function computeActualResult(prompt: Prompt, answers: Map<string, string | number>): string | number {
  if (prompt.type === "binary") {
    let yes = 0;
    answers.forEach((v) => { if (v === "yes") yes++; });
    return yes;
  }

  if (prompt.type === "multiple_choice") {
    // Most common answer(s), ties included
    const counts = computeVoteCounts(answers);
    const max = Math.max(0, ...counts.values());
    return [...counts].filter(([, c]) => c === max).map(([opt]) => opt).join("|");
  }

  // Scale: average to one decimal
  if (answers.size === 0) return 5;
  let sum = 0;
  answers.forEach((v) => { sum += Number(v); });
  return Math.round((sum / answers.size) * 10) / 10;
}

/** The combined multiplier on a round's base score: 1× plus 1× for each bonus. */
export function roundMultiplier(opts: { doubled: boolean; finalRound: boolean; underdog: boolean }): number {
  return 1 + Number(opts.doubled) + Number(opts.finalRound) + Number(opts.underdog);
}

export function computeScores(
  prompt: Prompt,
  answers: Map<string, string | number>,
  predictions: Map<string, string | number>,
  wagers: Map<string, boolean>,
  actual: string | number,
  N: number,
  underdogs: ReadonlySet<string> = new Set(),
  finalRound = false,
): Record<string, number> {
  const voteCounts = prompt.type === "multiple_choice" ? computeVoteCounts(answers) : undefined;
  const scores: Record<string, number> = {};
  predictions.forEach((prediction, nickname) => {
    const base = calculateProximityScore(prediction, actual, N, prompt.type, voteCounts);
    scores[nickname] = base * roundMultiplier({
      doubled: wagers.get(nickname) ?? false,
      finalRound,
      underdog: underdogs.has(nickname),
    });
  });
  return scores;
}

/** How many final rounds the Final Chance Boost covers: a quarter of the game, 2–4 rounds, never round 1. */
export function comebackRoundCount(totalRounds: number): number {
  return Math.max(0, Math.min(Math.max(2, Math.min(4, Math.ceil(totalRounds / 4))), totalRounds - 1));
}

export function comebackFromRound(totalRounds: number): number {
  return totalRounds - comebackRoundCount(totalRounds) + 1;
}

/**
 * Who gets the Final Chance Boost this round: the lowest total (lowest two with 6+ players),
 * plus anyone tied at the cutoff. Nobody tied with the leader qualifies, so a dead-even
 * game (e.g. everyone on 0) boosts no one.
 */
export function pickUnderdogs(totals: { nickname: string; total: number }[]): string[] {
  if (totals.length < UNDERDOG_MIN_PLAYERS) return [];
  const sorted = [...totals].sort((a, b) => a.total - b.total);
  const leader = sorted[sorted.length - 1].total;
  const slots = totals.length >= UNDERDOG_TWO_SLOT_PLAYERS ? 2 : 1;
  const cutoff = sorted[slots - 1].total;
  return sorted.filter((p) => p.total <= cutoff && p.total < leader).map((p) => p.nickname);
}
