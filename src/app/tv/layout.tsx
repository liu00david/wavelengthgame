import ScreenZoom from "@/components/ScreenZoom";

// Zoom for this screen is kept apart from the browser's per-site zoom (see screenZoom.ts).
// The before-first-paint part lives in the root layout (zoomBootScript).
export default function TvLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <ScreenZoom screen="tv" showOnMouseMove />
    </>
  );
}
