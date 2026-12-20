// Timing shared by the party server and every screen, so they can't drift apart.

/** Rules slides + "Ready to read the room?" + 3‑2‑1 before round 1. */
export const COUNTDOWN_MS = 13_600;

/** "Last round — double points" announcement before the final question. */
export const FINAL_INTRO_MS = 5_000;

/**
 * Answers and predictions still count this long after the timer on screen hits 0, so one
 * tapped in the last instant isn't lost to network delay. Screens show the un-padded time.
 */
export const ANSWER_GRACE_MS = 500;

export type IntroStep =
  | "rules0" | "rules1" | "rules2" | "rules_out"
  | "tagline_in" | "tagline_out"
  | "3" | "2" | "1" | "done";

/** When each step of the round-1 intro starts, in ms after the countdown began. */
export const INTRO_STEPS: readonly (readonly [IntroStep, number])[] = [
  ["rules0", 0],
  ["rules1", 3_000],
  ["rules2", 6_000],
  ["rules_out", 9_000],
  ["tagline_in", 9_200],
  ["tagline_out", 10_800],
  ["3", 11_000],
  ["2", 12_000],
  ["1", 13_000],
  ["done", COUNTDOWN_MS],
];

/** The intro step showing `elapsedMs` into the countdown, and when that step began. */
export function introStepAt(elapsedMs: number): { step: IntroStep; startedAt: number } {
  let current = INTRO_STEPS[0];
  for (const entry of INTRO_STEPS) {
    if (elapsedMs >= entry[1]) current = entry;
  }
  return { step: current[0], startedAt: current[1] };
}

/** The 3‑2‑1 digit for the time left in the countdown (null before the digits start). */
export function countdownDigit(remainingMs: number): 3 | 2 | 1 | null {
  const { step } = introStepAt(COUNTDOWN_MS - remainingMs);
  return step === "3" ? 3 : step === "2" ? 2 : step === "1" ? 1 : null;
}
