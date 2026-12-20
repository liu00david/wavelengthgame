"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  ZOOM_STYLE_ID,
  applyZoom,
  clampZoom,
  readStoredZoom,
  zoomStorageKey,
  type ZoomScreen,
} from "@/lib/screenZoom";

const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

const ZOOM_IN_KEYS = new Set(["=", "+", "Equal", "NumpadAdd"]);
const ZOOM_OUT_KEYS = new Set(["-", "_", "Minus", "NumpadSubtract"]);
const ZOOM_RESET_KEYS = new Set(["0", "Digit0", "Numpad0"]);

/**
 * Takes over Cmd/Ctrl +/−/0 and Ctrl+scroll on this screen so zooming it never
 * touches the browser's per-site zoom (which the host and TV windows share).
 * Sizes here are in px on purpose: the control itself shouldn't scale.
 */
export default function ScreenZoom({ screen, showOnMouseMove = false }: { screen: ZoomScreen; showOnMouseMove?: boolean }) {
  const zoom = useSyncExternalStore(subscribe, () => readStoredZoom(screen), () => 1);
  const [visible, setVisible] = useState(false);
  const [hovered, setHovered] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reveal = useCallback(() => {
    setVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setVisible(false), 2500);
  }, []);

  const setZoom = useCallback((next: number) => {
    const z = clampZoom(next);
    try { localStorage.setItem(zoomStorageKey(screen), String(z)); } catch { /* private mode */ }
    applyZoom(z);
    listeners.forEach((l) => l());
    reveal();
  }, [screen, reveal]);

  // The boot script in the layout applies the saved zoom before first paint;
  // cover the case where it didn't run, and drop the override when leaving.
  useEffect(() => {
    if (!document.getElementById(ZOOM_STYLE_ID)) applyZoom(readStoredZoom(screen));
    return () => {
      document.getElementById(ZOOM_STYLE_ID)?.remove();
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [screen]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const current = readStoredZoom(screen);
      let next: number | null = null;
      if (ZOOM_IN_KEYS.has(e.key) || ZOOM_IN_KEYS.has(e.code)) next = current + ZOOM_STEP;
      else if (ZOOM_OUT_KEYS.has(e.key) || ZOOM_OUT_KEYS.has(e.code)) next = current - ZOOM_STEP;
      else if (ZOOM_RESET_KEYS.has(e.key) || ZOOM_RESET_KEYS.has(e.code)) next = 1;
      if (next === null) return;
      e.preventDefault();
      setZoom(next);
    }

    let lastWheel = 0;
    function onWheel(e: WheelEvent) {
      if (!e.ctrlKey) return; // Ctrl+scroll and trackpad pinch
      e.preventDefault();
      const now = performance.now();
      if (e.deltaY === 0 || now - lastWheel < 120) return;
      lastWheel = now;
      setZoom(readStoredZoom(screen) + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("wheel", onWheel, { passive: false });
    if (showOnMouseMove) window.addEventListener("mousemove", reveal);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("mousemove", reveal);
    };
  }, [screen, setZoom, reveal, showOnMouseMove]);

  const shown = visible || hovered;
  const btn = "flex h-[28px] w-[28px] items-center justify-center rounded-full bg-white/10 text-[16px] font-bold hover:bg-white/20 disabled:opacity-30";

  return (
    <div
      role="group"
      aria-label={`${screen === "tv" ? "TV" : "Screen"} zoom`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="fixed left-1/2 top-[12px] z-[200] flex -translate-x-1/2 items-center gap-[6px] rounded-full border border-[#2a4a8a] bg-[#0f2660]/90 px-[8px] py-[6px] text-[13px] text-white shadow-xl backdrop-blur transition-opacity duration-300"
      style={{ opacity: shown ? 1 : 0, pointerEvents: shown ? "auto" : "none" }}
    >
      <span className="pl-[6px] text-[#b8c0e8]">{screen === "tv" ? "TV zoom" : "Zoom"}</span>
      <button type="button" aria-label="Zoom out" className={btn} disabled={zoom <= ZOOM_MIN} onClick={() => setZoom(zoom - ZOOM_STEP)}>−</button>
      <button
        type="button"
        title="Reset to 100%"
        className="min-w-[52px] rounded-full px-[6px] py-[4px] font-mono font-bold tabular-nums hover:bg-white/10"
        onClick={() => setZoom(1)}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" aria-label="Zoom in" className={btn} disabled={zoom >= ZOOM_MAX} onClick={() => setZoom(zoom + ZOOM_STEP)}>+</button>
      <span className="pr-[6px] text-[#aba9d0]">⌘/Ctrl +/−</span>
    </div>
  );
}
