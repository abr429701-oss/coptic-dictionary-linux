import { useEffect, useState } from "react";
import { Platform } from "react-native";

// Real CSS env() safe-area insets on web (requires viewport-fit=cover in index.html).
// react-native-safe-area-context returns 0 on web, so an iPhone PWA in standalone
// mode (where the iOS status bar overlays the page top) would otherwise get 0 and
// top controls (like the word-details close button) end up untappable under the
// status bar. Falls back to 59px when running as an installed iOS PWA whose cached
// index.html predates viewport-fit=cover (env() then reads 0).
export function useWebSafeArea(): { top: number; bottom: number } {
  const [insets, setInsets] = useState<{ top: number; bottom: number }>(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return { top: 0, bottom: 0 };
    const iosPwa = (window.navigator as any).standalone === true;
    return { top: iosPwa ? 59 : 0, bottom: iosPwa ? 34 : 0 };
  });
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:absolute;visibility:hidden;pointer-events:none;" +
      "padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);";
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const top = parseFloat(cs.paddingTop) || 0;
    const bottom = parseFloat(cs.paddingBottom) || 0;
    document.body.removeChild(probe);
    const iosPwa = (window.navigator as any).standalone === true;
    setInsets({ top: Math.max(top, iosPwa ? 59 : 0), bottom: Math.max(bottom, iosPwa ? 34 : 0) });
  }, []);
  return insets;
}
