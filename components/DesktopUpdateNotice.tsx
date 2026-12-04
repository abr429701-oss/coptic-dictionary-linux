import React, { useEffect, useState } from "react";
import { Platform, View, Text, Pressable, Linking, StyleSheet } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { APP_VERSION } from "@/lib/appVersion";

// Per-platform update metadata lives in the public metadata-only repo coptic-khmi-updates.
const METADATA_BASE = "https://raw.githubusercontent.com/abr429701-oss/coptic-khmi-updates/main";
const DISMISS_KEY = "@coptic/desktop-update-notice-dismissed-v2";
const DISMISS_MS = 24 * 60 * 60 * 1000;
const RECHECK_INTERVAL_MS = 30 * 60 * 1000;
const RECHECK_MIN_GAP_MS = 60 * 1000;

type PlatformKey = "windows" | "linux" | "macos";
type PerArch = string | { x64?: string; arm64?: string };
type UpdateMetadata = { version?: string; notes?: string; url?: PerArch; sha256?: PerArch };

const isNewerVersion = (current: string, latest: string): boolean => {
  const c = String(current).split(".").map(Number);
  const l = String(latest).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((l[i] || 0) > (c[i] || 0)) return true;
    if ((l[i] || 0) < (c[i] || 0)) return false;
  }
  return false;
};

// Desktop builds are the web bundle running inside Electron; the PWA/browser path is excluded here.
const detectDesktopPlatform = (): PlatformKey | null => {
  if (Platform.OS !== "web" || typeof navigator === "undefined") return null;
  const ua = navigator.userAgent || "";
  if (!ua.includes("Electron")) return null;
  if (ua.includes("Windows NT")) return "windows";
  if (ua.includes("Mac OS X") || ua.includes("Macintosh")) return "macos";
  if (ua.includes("Linux")) return "linux";
  return null;
};

// Real build architecture: the Electron preload bridge exposes process.arch.
// Returns null only outside Electron (this notice renders inside Electron
// only), where we must never guess x64 on an arm64 machine.
const detectBuildArch = (): "x64" | "arm64" | null => {
  const a = (globalThis as { khmiUpdate?: { arch?: string } }).khmiUpdate?.arch;
  return a === "x64" || a === "arm64" ? a : null;
};

export function DesktopUpdateNotice() {
  const [info, setInfo] = useState<UpdateMetadata | null>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const key = detectDesktopPlatform();
    if (!key) return;
    let cancelled = false;
    let running = false;
    let lastRun = 0;
    const check = async (force = false) => {
      // Recheck at most once a minute (focus events can fire in bursts).
      const now = Date.now();
      if (running || (!force && now - lastRun < RECHECK_MIN_GAP_MS)) return;
      running = true;
      lastRun = now;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`${METADATA_BASE}/latest-${key}.json?cb=${Date.now()}`, {
          signal: controller.signal,
          cache: "no-store" as any,
        });
        clearTimeout(timer);
        if (!res.ok) return;
        const data: UpdateMetadata = await res.json();
        const latest = String(data.version || "").trim();
        const current = APP_VERSION;
        if (!latest || !isNewerVersion(current, latest)) return;
        // "Later" hides the notice for one day only, then it comes back.
        let dismissedAt = 0;
        try {
          const raw = await AsyncStorage.getItem(DISMISS_KEY);
          if (raw) {
            const d = JSON.parse(raw);
            if (d && d.version === latest) dismissedAt = Number(d.at) || 0;
          }
        } catch {}
        if (cancelled) return;
        if (dismissedAt && Date.now() - dismissedAt < DISMISS_MS) return;
        setInfo({ ...data, version: latest });
        setVisible(true);
        // OS-level notice too, so a user in background/tray mode still sees that
        // an update is available (once per version per day, deduped by the native shell).
        try {
          const kn = (globalThis as { khmiNotifications?: { showOnce?: (m: { id: string; title: string; body: string }) => Promise<unknown> } }).khmiNotifications;
          if (kn && typeof kn.showOnce === "function") {
            const day = new Date().toISOString().slice(0, 10);
            void kn.showOnce({
              id: `update-available-${latest}-${day}`,
              title: "تحديث جديد من ⲭⲏⲙⲓ",
              body: `الإصدار ${latest} متاح الآن — افتح التطبيق للتحديث`,
            }).catch(() => {});
          }
        } catch {}
      } catch {
        // Offline or blocked: stay silent (offline-first app, never nag about network).
      } finally {
        running = false;
      }
    };
    void check(true);
    const interval = setInterval(() => { void check(true); }, RECHECK_INTERVAL_MS);
    const onFocus = () => { void check(false); };
    const onVisible = () => { if (typeof document !== "undefined" && document.visibilityState === "visible") void check(false); };
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      clearInterval(interval);
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!visible || !info) return null;
  const arch = detectBuildArch();
  const pickPerArch = (value: UpdateMetadata["url"]): string => {
    if (!value) return "";
    if (typeof value === "string") return value.trim();
    // Never guess an architecture: use the real build arch, or stay empty and
    // let the UI offer explicit per-arch choices instead of a wrong download.
    if (arch && value[arch]) return value[arch]!.trim();
    return "";
  };
  const url = pickPerArch(info.url);
  const urlIsMap = !!info.url && typeof info.url !== "string";
  const altArch = arch === "arm64" ? "x64" : arch === "x64" ? "arm64" : null;

  // In-app download+install is available only inside Electron (preload exposes khmiUpdate).
  // In-app install requires a sha256 in the feed: installing remote executables
  // without integrity verification is not acceptable; without it we open the browser.
  const khmiUpdate: any = (globalThis as any).khmiUpdate;
  const hasHash = typeof info.sha256 === "string" ? !!info.sha256.trim() : !!(info.sha256 && (info.sha256.x64 || info.sha256.arm64));
  const inApp = !!khmiUpdate && hasHash;

  const handleDownload = async () => {
    if (!inApp) { Linking.openURL(url); return; }
    setBusy(true);
    try {
      const staged = await khmiUpdate.downloadAndStage(info.url, info.sha256 || null);
      await khmiUpdate.relaunch(staged); // quits the app; swap script completes install
    } catch (e) {
      setBusy(false);
      const reason = String((e as any)?.message || e || "").replace(/\s+/g, " ").slice(0, 140);
      setError(`تعذر التنزيل داخل التطبيق — افتح الرابط في المتصفح${reason ? ` (${reason})` : ""}`);
      setFailed(true);
    }
  };

  const dismiss = async () => {
    setVisible(false);
    try {
      await AsyncStorage.setItem(DISMISS_KEY, JSON.stringify({ version: String(info.version), at: Date.now() }));
    } catch {}
  };

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <View style={styles.card}>
        <Text style={styles.title}>متوفر إصدار جديد من التطبيق ({info.version})</Text>
        {!!info.notes && <Text style={styles.notes}>{info.notes}</Text>}
        {!!error && <Text style={styles.notes}>{error}</Text>}
        <View style={styles.row}>
          {(inApp || !!url) && (
            <Pressable style={[styles.btn, styles.btnPrimary]} disabled={busy} onPress={handleDownload}>
              <Text style={styles.btnTextPrimary}>{busy ? "جاري التنزيل..." : inApp ? "تنزيل وتثبيت" : "تنزيل"}</Text>
            </Pressable>
          )}
          {failed && !!url && (
            <Pressable style={styles.btn} onPress={() => Linking.openURL(url)}>
              <Text style={styles.btnText}>تنزيل من المتصفح</Text>
            </Pressable>
          )}
          {!inApp && !url && urlIsMap && (() => {
            const map = info.url as { x64?: string; arm64?: string };
            return (
              <>
                {!!map.x64 && (
                  <Pressable style={styles.btn} onPress={() => Linking.openURL(map.x64!)}>
                    <Text style={styles.btnText}>تنزيل نسخة Intel (x64)</Text>
                  </Pressable>
                )}
                {!!map.arm64 && (
                  <Pressable style={styles.btn} onPress={() => Linking.openURL(map.arm64!)}>
                    <Text style={styles.btnText}>تنزيل نسخة Apple Silicon (arm64)</Text>
                  </Pressable>
                )}
              </>
            );
          })()}
          <Pressable style={styles.btn} onPress={dismiss}>
            <Text style={styles.btnText}>لاحقًا</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    // Viewport-fixed so the notice stays centered even when the Electron
    // document is wider than the window (zoom) - absolute would center on the document.
    position: "fixed",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    paddingHorizontal: 12,
    zIndex: 9999,
  } as any,
  card: {
    marginTop: 12,
    width: "100%",
    maxWidth: 520,
    backgroundColor: "#8B1A1A",
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 16,
    shadowColor: "#000",
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  title: { color: "#fff", fontSize: 15, fontWeight: "700", textAlign: "right" },
  notes: { color: "#FDE8E8", fontSize: 13, marginTop: 4, textAlign: "right" },
  row: { flexDirection: "row", justifyContent: "flex-end", marginTop: 10, gap: 8 } as any,
  btn: { paddingVertical: 6, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: "#F5C2C2" },
  btnPrimary: { backgroundColor: "#fff", borderColor: "#fff" },
  btnText: { color: "#fff", fontSize: 13, fontWeight: "600" },
  btnTextPrimary: { color: "#8B1A1A", fontSize: 13, fontWeight: "700" },
});
