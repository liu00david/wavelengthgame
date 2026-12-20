/**
 * Places the final leaderboard on a 3-step podium. Ranks are competition-style (1, 1, 3), so
 * after a tie for first the next step goes to rank 3, never rank 2. Anyone who doesn't fit on
 * the podium (e.g. a third player tied for 2nd) goes in `rest`, so nobody disappears.
 */
export function podiumLayout<T extends { nickname: string; rank?: number }>(leaderboard: T[]) {
  const atRank = (r: number) => leaderboard.filter((p) => p.rank === r);
  const rank1 = atRank(1);
  const rank2 = atRank(2);
  const rank3 = atRank(3);

  let left: T | null;
  let center: T | null;
  let right: T | null;
  if (rank1.length >= 2) {
    // Tied for 1st: two winners side by side, then a third winner or the next rank
    left = rank1[0];
    center = rank1[1];
    right = rank1[2] ?? rank3[0] ?? null;
  } else {
    // Winner in the middle, 2nd on the left, the other 2nd (tie) or 3rd on the right
    center = rank1[0] ?? null;
    left = rank2[0] ?? null;
    right = rank2[1] ?? rank3[0] ?? null;
  }

  const placed = new Set([left, center, right].filter((p): p is T => p !== null).map((p) => p.nickname));
  return { left, center, right, rest: leaderboard.filter((p) => !placed.has(p.nickname)) };
}
