// Device clocks can be seconds off (TVs and laptops especially). Every game update carries the
// server's time; we keep the difference so countdowns run on the server's clock, not the device's.
//
// serverNow − receivedAt = (true offset) − (network delay), so the largest recent sample is the
// one with the least delay — the best estimate. A short window lets a corrected device clock
// (e.g. an NTP adjustment mid-game) take over again.

const WINDOW = 10;
const samples: number[] = [];
let offsetMs = 0;

export function noteServerTime(serverNow: number, receivedAt = Date.now()) {
  samples.push(serverNow - receivedAt);
  if (samples.length > WINDOW) samples.shift();
  offsetMs = Math.max(...samples);
}

/** The current time on the server's clock (best estimate). */
export function serverNow(): number {
  return Date.now() + offsetMs;
}

/** For tests. */
export function resetServerClock() {
  samples.length = 0;
  offsetMs = 0;
}
