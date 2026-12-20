"use client";

import { useSyncExternalStore } from "react";
import { serverNow } from "./serverClock";

// One shared 50 ms clock for every countdown on the page, on the server's time.
const TICK_MS = 50;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let now = 0;

const read = () => Math.floor(serverNow() / TICK_MS) * TICK_MS;

function subscribe(onTick: () => void) {
  listeners.add(onTick);
  if (!timer) {
    now = read();
    timer = setInterval(() => {
      now = read();
      listeners.forEach((l) => l());
    }, TICK_MS);
  }
  return () => {
    listeners.delete(onTick);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

// Fresh value on the very first render (no one-frame flash of 0), cached between ticks after.
const getNow = () => (timer ? now : read());
const zero = () => 0;
const noSubscribe = () => () => {};

/** Seconds left until `phaseEndsAt` (server unix ms); 0 when there's no deadline. */
export function useCountdown(phaseEndsAt: number | null): number {
  const t = useSyncExternalStore(phaseEndsAt ? subscribe : noSubscribe, phaseEndsAt ? getNow : zero, zero);
  if (!phaseEndsAt || t === 0) return 0;
  return Math.max(0, (phaseEndsAt - t) / 1000);
}
