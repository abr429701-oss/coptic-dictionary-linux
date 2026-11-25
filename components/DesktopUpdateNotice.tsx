import React, { useEffect, useState } from "react";
import { Platform, View, Text, Pressable, Linking, StyleSheet } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";

// Per-platform update metadata lives in the public metadata-only repo coptic-khmi-updates.
const METADATA_BASE = "https://raw.githubusercontent.com/abr429701-oss/coptic-khmi-updates/main";
const DISMISS_KEY = "@coptic/desktop-update-notice-dismissed-v1";

type PlatformKey = "windows" | "linux" | "macos";
type UpdateMetadata = { version?: string; notes?: string; url?: string };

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

export function DesktopUpdateNotice() {
  const [info, setInfo] = useState<UpdateMetadata | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const key = detectDesktopPlatform();
    if (!key) return;
    let cancelled = false;
    (async () => {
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
        const current = Constants.expoConfig?.version || "0.0.0";
        if (!latest || !isNewerVersion(current, latest)) return;
        const dismissedVersion = await AsyncStorage.getItem(DISMISS_KEY);
        if (cancelled || dismissedVersion === latest) return;
        setInfo({ ...data, version: latest });
        setVisible(true);
      } catch {
        // Offline or blocked: stay silent (offline-first app, never nag about network).
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!visible || !info) return null;
  const url = String(info.url || "").trim();

  const dismiss = async () => {
    setVisible(false);
    try {
      await AsyncStorage.setItem(DISMISS_KEY, String(info.version));
    } catch {}
  };

  return (
    <View style={styles.overlay} pointerEvents="box-none">
      <View style={styles.card}>
        <Text style={styles.title}>متوفر إصدار جديد من التطبيق ({info.version})</Text>
        {!!info.notes && <Text style={styles.notes}>{info.notes}</Text>}
        <View style={styles.row}>
          {!!url && (
            <Pressable style={[styles.btn, styles.btnPrimary]} onPress={() => Linking.openURL(url)}>
              <Text style={styles.btnTextPrimary}>تنزيل</Text>
            </Pressable>
          )}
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
