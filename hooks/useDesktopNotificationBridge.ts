/**
 * hooks/useDesktopNotificationBridge.ts — desktop (Electron) notification bridge.
 *
 * Renders only in the packaged Electron apps (coptic-dictionary-desktop /
 * -linux / -macos), detected by the window.khmiNotifications surface that
 * electron/preload.js exposes. On the PWA and on Android/iOS builds it is a
 * complete no-op.
 *
 *  1. SCHEDULE: after the splash, builds the same notification schedule the
 *     Android app builds and hands it to the main-process scheduler via
 *     syncSchedule. Queue policy matches Android exactly
 *     (hooks/useDailyWord.ts): daily-word and coptic-month queues are KEPT
 *     while >= 7 remain pending, gregorian-new-year while >= 5 remain; a
 *     queue is rebuilt only when it drops below threshold or on force
 *     (first run, language change, notificationSchedule change — the same
 *     signature Android computes). Entries changes alone do NOT rebuild a
 *     kept queue, exactly like Android. If the dictionary cache is
 *     unavailable, the pending daily queue is preserved (Android returns
 *     early before cancelling). Engagement notifications
 *     (retention / learning reminder / update reminder) re-anchor from `now`
 *     on every launch, exactly like Android's useEngagementNotifications.
 *     First-launch race: if the dictionary cache is written AFTER the initial
 *     post-splash sync, a 'khmi_entries_saved' DeviceEventEmitter event
 *     (emitted by the shared entries-cache writer in useOfflineStorage)
 *     re-triggers one sync; the queue policy then builds the daily queue
 *     (0 pending < threshold) while keeping coptic/gregorian queues.
 *
 *  2. CLICK ROUTING: OS-notification clicks arrive via onOpen and follow the
 *     same routing as Android's response listeners:
 *       daily_word        -> open the dictionary entry (like useDailyWord.handleResponse)
 *                            + logActivity("notif_click_daily")
 *       retention /
 *       learning_reminder -> logActivity("notif_click_engagement"),
 *                            learning_reminder also emits 'navigate_to_learn'
 *       update            -> logActivity("notif_click_update")
 *
 *  3. SHEET MESSAGES: registers the native bridge that
 *     useExpoPushNotifications.checkSheet calls when a NEW admin message
 *     arrives in KHMI_NOFICATION. The message is shown as an OS notification
 *     (showOnce) with the same localized title the Apps Script sender uses,
 *     deduped by the same msgId the in-app modal uses.
 */

import { useEffect, useRef } from "react";
import { DeviceEventEmitter, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { useLang } from "@/contexts/LanguageContext";
import { useSplash } from "@/contexts/SplashContext";
import { useAppConfig } from "@/contexts/AppConfigContext";
import { logActivity } from "@/hooks/useUserTracking";
import { setNativeSheetNotificationBridge } from "@/hooks/useExpoPushNotifications";
import {
  buildDailyWordItems,
  buildCopticMonthItems,
  buildGregorianNewYearItems,
  buildEngagementItems,
  SHEET_MESSAGE_TITLES,
  type BuilderInput,
  type DesktopNotificationItem,
} from "@/lib/notificationScheduleBuilder";
import {
  decideQueues,
  parsePersistedQueues,
  type PersistedQueues,
} from "@/lib/notificationQueuePolicy";
import type { DictionaryEntry } from "@/hooks/useDictionary";

const DAILY_WORD_ENTRIES_KEY = "@coptic/entries_v7";
const QUEUE_STORAGE_KEY = "@khmi/desktop_notif_queue_v1";

interface KhmiNotificationsBridge {
  syncSchedule(items: DesktopNotificationItem[]): Promise<{ accepted: number; rejected: number }>;
  showOnce(msg: { id: string; title: string; body: string }): Promise<{ shown: boolean; reason?: string }>;
  onOpen(cb: (payload: { id: string; type: string; entryId?: string }) => void): () => void;
}

function getBridge(): KhmiNotificationsBridge | null {
  if (Platform.OS !== "web" || typeof window === "undefined") return null;
  const b = (window as any).khmiNotifications;
  return b && typeof b.syncSchedule === "function" ? (b as KhmiNotificationsBridge) : null;
}

async function loadEntries(): Promise<DictionaryEntry[] | null> {
  try {
    const json = await AsyncStorage.getItem(DAILY_WORD_ENTRIES_KEY);
    return json ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

export function useDesktopNotificationBridge(onSelectEntry?: (entry: DictionaryEntry) => void) {
  const bridge = getBridge(); // null everywhere except packaged Electron
  const { lang, t } = useLang();
  const { splashDone } = useSplash();
  const { remoteSettings } = useAppConfig();
  const notificationSchedule = remoteSettings.notificationSchedule;
  const scheduleSignature = JSON.stringify(notificationSchedule);
  const lastSignatureRef = useRef<string | null>(null);
  const isSyncingRef = useRef(false);
  const onSelectEntryRef = useRef(onSelectEntry);
  onSelectEntryRef.current = onSelectEntry;

  // ─── 1 + 2. Schedule sync + click routing ──────────────────────────────────
  useEffect(() => {
    if (!bridge || !splashDone) return;

    // Click routing — same behavior as Android response listeners.
    const unsubscribe = bridge.onOpen((payload) => {
      if (payload.type === "daily_word") {
        logActivity("notif_click_daily", undefined, `Clicked Daily Word: ${payload.entryId || "unknown"}`);
        if (payload.entryId && onSelectEntryRef.current) {
          void loadEntries().then((entries) => {
            const entry = entries?.find((e) => e.id === payload.entryId);
            if (entry) onSelectEntryRef.current?.(entry);
          });
        }
      } else if (
        payload.type === "retention" ||
        payload.type === "learning_reminder"
      ) {
        logActivity("notif_click_engagement", undefined, `Type: ${payload.type}`);
        if (payload.type === "learning_reminder") {
          DeviceEventEmitter.emit("navigate_to_learn", { type: "learning_reminder" });
        }
      } else if (payload.type === "update") {
        logActivity("notif_click_update", undefined, "Desktop update reminder clicked");
      }
    });

    const sync = async () => {
      if (isSyncingRef.current) return;
      const sessionKey = `${lang}|${scheduleSignature}`;
      if (sessionKey === lastSignatureRef.current) return;

      isSyncingRef.current = true;
      try {
        const [entries, userFullName, lastLesson, lastLevel, cachedLatest, persistedRaw] = await Promise.all([
          loadEntries(),
          AsyncStorage.getItem("@user_name"),
          AsyncStorage.getItem("@coptic/last_finished_lesson_name"),
          AsyncStorage.getItem("@coptic/last_finished_level"),
          AsyncStorage.getItem("@khmi/cached_latest_version"),
          AsyncStorage.getItem(QUEUE_STORAGE_KEY),
        ]);

        const now = Date.now();
        const builderInput: BuilderInput = {
          entries: entries || [],
          lang,
          t,
          notificationSchedule,
          userFullName: userFullName || "",
          lastFinishedLessonName: lastLesson || "",
          lastFinishedLevel: lastLevel || "",
          cachedLatestVersion: cachedLatest || "",
          currentVersion: Constants.expoConfig?.version || "1.0.0",
          now: new Date(now),
        };

        const persisted: PersistedQueues | null = parsePersistedQueues(persistedRaw);
        const pendingDaily = (persisted?.daily || []).filter((i) => i.fireAt > now);

        const decision = decideQueues({
          persisted,
          lang,
          signature: scheduleSignature,
          now,
          // Android returns early (keeping old notifications) when the local
          // dictionary cache is unavailable — mirror that by falling back to
          // the pending queue instead of wiping it.
          freshDaily: () => (entries?.length ? buildDailyWordItems(builderInput) : pendingDaily),
          freshCoptic: () => buildCopticMonthItems(builderInput),
          freshGregorian: () => buildGregorianNewYearItems(builderInput),
        });

        // Engagement re-anchors from `now` on EVERY launch, like Android.
        const engagement = buildEngagementItems(builderInput);

        const items = [
          ...decision.daily.items,
          ...decision.coptic.items,
          ...decision.gregorian.items,
          ...engagement,
        ];

        const result = await bridge.syncSchedule(items);

        // Persist only after a successful sync so a failure rebuilds next launch.
        await AsyncStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(decision.persist));
        lastSignatureRef.current = sessionKey;
        console.log(
          `[DesktopNotifications] schedule synced: ${result.accepted} accepted, ${result.rejected} rejected ` +
          `(daily ${decision.daily.rebuilt ? "rebuilt" : "kept"}, coptic ${decision.coptic.rebuilt ? "rebuilt" : "kept"}, gregorian ${decision.gregorian.rebuilt ? "rebuilt" : "kept"})`
        );
      } catch (e) {
        console.warn("[DesktopNotifications] schedule sync failed", e);
      } finally {
        isSyncingRef.current = false;
      }
    };

    void sync();

    // First-launch race fix (cross-platform): the shared entries-cache writer
    // emits 'khmi_entries_saved' after AsyncStorage.setItem completes. Allow
    // one mid-session resync; the queue policy rebuilds the daily queue
    // (0 pending < threshold) and keeps coptic/gregorian. Multiple emits are
    // safe: kept queues make the resync a no-op.
    const entriesSub = DeviceEventEmitter.addListener("khmi_entries_saved", () => {
      lastSignatureRef.current = null;
      void sync();
    });

    return () => {
      unsubscribe();
      entriesSub.remove();
    };
  }, [bridge, splashDone, lang, t, scheduleSignature]);

  // ─── 3. Sheet admin-message bridge ─────────────────────────────────────────
  useEffect(() => {
    if (!bridge) return;
    const title = SHEET_MESSAGE_TITLES[lang] || SHEET_MESSAGE_TITLES.en;
    setNativeSheetNotificationBridge((msgId, body) => {
      void bridge.showOnce({ id: msgId, title, body });
    });
    return () => setNativeSheetNotificationBridge(null);
  }, [bridge, lang]);
}
