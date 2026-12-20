// Pure scoring rules, shared by the party server and the UI. Covered by party/room.test.ts.
import type { Prompt, PromptType } from "./prompts";

/** Base points a Double Down prediction needs to pay ×2; below this it scores 0. */
export const DOUBLE_DOWN_THRESHOLD = 750;

/** The last question of every game is worth double… */
export const FINAL_ROUND_MULTIPLIER = 2;
/** …and a Double Down on it pays ×3 (not ×2 × ×2). Below the threshold it still scores 0. */
export const FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER = 3;

/** Underdog Boost: last place (bottom 2 with 6+ players) earns ×1.5 in the final rounds. */
export const UNDERDOG_MULTIPLIER = 1.5;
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

/**
 * Double Down pays ×2 for a strong prediction and wipes out a weak one. In the final round
 * everything is worth double, and a successful Double Down pays ×3 in total.
 */
export function applyDoubleDown(base: number, doubled: boolean, finalRound = false): number {
  if (!doubled) return finalRound ? base * FINAL_ROUND_MULTIPLIER : base;
  if (base < DOUBLE_DOWN_THRESHOLD) return 0;
  return base * (finalRound ? FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER : 2);
}

/** The combined multiplier on a round's base score (0 for a missed Double Down). */
export function roundMultiplier(opts: { doubled: boolean; finalRound: boolean; underdog: boolean }): number {
  const dd = opts.doubled
    ? (opts.finalRound ? FINAL_ROUND_DOUBLE_DOWN_MULTIPLIER : 2)
    : (opts.finalRound ? FINAL_ROUND_MULTIPLIER : 1);
  return dd * (opts.underdog ? UNDERDOG_MULTIPLIER : 1);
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
    let pts = applyDoubleDown(base, wagers.get(nickname) ?? false, finalRound);
    if (underdogs.has(nickname)) pts *= UNDERDOG_MULTIPLIER;
    scores[nickname] = Math.round(pts);
  });
  return scores;
}

/** How many final rounds the Underdog Boost covers: a quarter of the game, 2–4 rounds, never round 1. */
export function comebackRoundCount(totalRounds: number): number {
  return Math.max(0, Math.min(Math.max(2, Math.min(4, Math.ceil(totalRounds / 4))), totalRounds - 1));
}

export function comebackFromRound(totalRounds: number): number {
  return totalRounds - comebackRoundCount(totalRounds) + 1;
}

/**
 * Who gets the Underdog Boost this round: the lowest total (lowest two with 6+ players),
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
