"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * Reads a localStorage/sessionStorage value without a setState-in-effect round trip.
 * Returns undefined while rendering on the server / hydrating, then the stored value (or null).
 */
export function useBrowserStorage(area: "local" | "session", key: string): string | null | undefined {
  return useSyncExternalStore(
    subscribe,
    () => (area === "local" ? localStorage : sessionStorage).getItem(key),
    () => undefined,
  );
}
