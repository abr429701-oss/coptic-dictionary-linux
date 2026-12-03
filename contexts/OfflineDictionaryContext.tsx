import React, { createContext, useContext, useEffect, useRef } from "react";
import { Platform, Text, View } from "react-native";
import { useOfflineDictionary, type OfflineDictionary } from "@/hooks/useOfflineDictionary";
import { warmOggOpusDecoder } from "@/lib/oggOpusWeb";

const Ctx = createContext<OfflineDictionary | null>(null);

// The offline dictionary (and its audio download loop) lives here, at the root of the app,
// so it keeps running whichever screen is open instead of being tied to the home screen.
export function OfflineDictionaryProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => { if (Platform.OS === "web") warmOggOpusDecoder(); }, []);
  const value = useOfflineDictionary();
  const active = value.downloadProgress.phase === "audio";
  const lockRef = useRef<any>(null);

  // Web/iOS: keep the screen awake while downloading (iOS suspends a PWA when the screen locks).
  useEffect(() => {
    if (Platform.OS !== "web" || typeof navigator === "undefined") return;
    const nav: any = navigator;
    let cancelled = false;
    const acquire = async () => {
      try {
        if (!cancelled && active && nav.wakeLock && !lockRef.current && document.visibilityState === "visible") {
          lockRef.current = await nav.wakeLock.request("screen");
          lockRef.current.addEventListener?.("release", () => { lockRef.current = null; });
        }
      } catch { /* unsupported or denied: harmless */ }
    };
    const onVisible = () => { if (document.visibilityState === "visible") void acquire(); };
    if (active) {
      void acquire();
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      try { lockRef.current?.release?.(); } catch { /* ignore */ }
      lockRef.current = null;
    };
  }, [active]);

  const p = value.downloadProgress;
  const pct = p.total > 0 ? Math.min(100, Math.floor(((p.overallProgress ?? p.current / p.total)) * 100)) : 0;

  return (
    <Ctx.Provider value={value}>
      {children}
      {active && p.total > 0 && (
        <View
          pointerEvents="none"
          style={{ position: "absolute", top: 6, left: 0, right: 0, alignItems: "center", zIndex: 99998 }}
        >
          <View style={{ backgroundColor: "rgba(139,0,0,0.92)", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4 }}>
            <Text style={{ color: "#fff", fontSize: 12 }}>
              {`تنزيل الصوتيات ${pct}% (${p.current.toLocaleString("en")} / ${p.total.toLocaleString("en")})`}
            </Text>
          </View>
        </View>
      )}
    </Ctx.Provider>
  );
}

export function useOfflineDictionaryContext(): OfflineDictionary {
  const v = useContext(Ctx);
  if (!v) throw new Error("OfflineDictionaryProvider missing");
  return v;
}
