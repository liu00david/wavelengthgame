/**
 * Per-screen zoom, independent of the browser's zoom.
 *
 * Browsers store zoom per origin, so zooming the TV window to 150% with
 * Cmd/Ctrl + also zooms the host dashboard on the same machine. Instead, each
 * screen scales its own root font-size (all Tailwind sizes are rem-based) and
 * remembers its level under its own localStorage key.
 */

export type ZoomScreen = "tv" | "host";

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 0.1;

export const zoomStorageKey = (screen: ZoomScreen) => `consensus_zoom_${screen}`;
export const ZOOM_STYLE_ID = "screen-zoom";

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)) * 100) / 100;
}

export function readStoredZoom(screen: ZoomScreen): number {
  try {
    const raw = localStorage.getItem(zoomStorageKey(screen));
    return raw === null ? 1 : clampZoom(parseFloat(raw));
  } catch {
    return 1;
  }
}

export function applyZoom(z: number) {
  let el = document.getElementById(ZOOM_STYLE_ID);
  if (!el) {
    el = document.createElement("style");
    el.id = ZOOM_STYLE_ID;
    document.head.appendChild(el);
  }
  el.textContent = `html{font-size:${z * 100}%}`;
}

/**
 * Inline script for the root layout: applies the saved zoom for /tv/* or /host/* before first
 * paint on a full page load, so the page doesn't flash at 100%. Also accepts `?zoom=150` in the
 * URL (saved for later visits), handy for TV browsers without a keyboard. (Client-side navigations are covered by <ScreenZoom>; a script in a
 * nested layout would be re-created on those, which React can't run and reports as an error.)
 */
export function zoomBootScript(): string {
  const keys = JSON.stringify({ tv: zoomStorageKey("tv"), host: zoomStorageKey("host") });
  const id = JSON.stringify(ZOOM_STYLE_ID);
  return `(function(){try{var p=location.pathname,sc=p.indexOf("/tv/")===0?"tv":p.indexOf("/host/")===0?"host":null;` +
    `if(!sc)return;var k=${keys}[sc],q=new URLSearchParams(location.search).get("zoom"),z;` +
    `if(q!==null){z=parseFloat(q)/100;if(z>=${ZOOM_MIN}&&z<=${ZOOM_MAX})localStorage.setItem(k,String(z));}` +
    `z=parseFloat(localStorage.getItem(k)||"1");if(!(z>=${ZOOM_MIN}&&z<=${ZOOM_MAX}))return;` +
    `var s=document.createElement("style");s.id=${id};s.textContent="html{font-size:"+z*100+"%}";` +
    `document.head.appendChild(s)}catch(e){}})()`;
}
