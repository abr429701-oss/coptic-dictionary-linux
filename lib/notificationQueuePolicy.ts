/**
 * lib/notificationQueuePolicy.ts — Android's keep-queue-until-threshold
 * scheduling policy, ported for the Electron desktop bridge.
 *
 * Android source of truth (hooks/useDailyWord.ts):
 *  - Daily word queue:   keep pending if >= RESCHEDULE_THRESHOLD (7), unless forced.
 *  - Coptic month queue: keep pending if >= RESCHEDULE_THRESHOLD (7), unless forced.
 *  - Gregorian NY queue: keep pending if >= GREGORIAN_NEW_YEARS_TO_SCHEDULE (5), unless forced.
 *  - force = first run OR language changed OR notificationSchedule signature changed.
 *    (Entries changes do NOT force and do NOT rebuild a kept queue.)
 *  - Engagement (retention / learning reminder / update) is NOT covered here:
 *    Android re-anchors those from `now` on every launch with no threshold.
 *
 * "Pending" on Android is the OS-held queue queried via
 * getAllScheduledNotificationsAsync(). Here the renderer persists its last
 * synced queues in AsyncStorage and "pending" = persisted items with
 * fireAt > now. The main-process scheduler's syncSchedule diff reconciles any
 * divergence (kept items are re-sent verbatim, so a wiped main state is
 * repaired on the next sync).
 *
 * Pure module: no React, no AsyncStorage — the hook wires those in.
 */

import type { DesktopNotificationItem } from "./notificationScheduleBuilder";

export const RESCHEDULE_THRESHOLD = 7;
export const GREGORIAN_KEEP_COUNT = 5;

export interface PersistedQueues {
  /** JSON.stringify(notificationSchedule) at the time the queues were built. */
  signature: string;
  /** Language the queued bodies were built in. */
  lang: string;
  daily: DesktopNotificationItem[];
  coptic: DesktopNotificationItem[];
  gregorian: DesktopNotificationItem[];
}

export interface QueueDecision {
  /** true when first run, language change, or schedule-signature change. */
  force: boolean;
  daily: { items: DesktopNotificationItem[]; rebuilt: boolean };
  coptic: { items: DesktopNotificationItem[]; rebuilt: boolean };
  gregorian: { items: DesktopNotificationItem[]; rebuilt: boolean };
  /** Write this back verbatim after a successful sync. */
  persist: PersistedQueues;
}

function isValidItem(x: any): x is DesktopNotificationItem {
  return !!x
    && typeof x.id === "string" && x.id.length > 0
    && typeof x.type === "string"
    && typeof x.fireAt === "number" && Number.isFinite(x.fireAt)
    && typeof x.title === "string"
    && typeof x.body === "string";
}

function sanitizeQueue(x: any): DesktopNotificationItem[] {
  return Array.isArray(x) ? x.filter(isValidItem) : [];
}

/** Parse a persisted blob; null on any corruption (callers then rebuild). */
export function parsePersistedQueues(raw: string | null): PersistedQueues | null {
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj.signature !== "string" || typeof obj.lang !== "string") return null;
    return {
      signature: obj.signature,
      lang: obj.lang,
      daily: sanitizeQueue(obj.daily),
      coptic: sanitizeQueue(obj.coptic),
      gregorian: sanitizeQueue(obj.gregorian),
    };
  } catch {
    return null;
  }
}

export interface DecideQueuesInput {
  persisted: PersistedQueues | null;
  lang: string;
  /** JSON.stringify(notificationSchedule) — same signature Android uses. */
  signature: string;
  /** ms epoch of the scheduling moment. */
  now: number;
  /** Lazy builders — only invoked for queues that actually need rebuilding,
   *  so a kept daily queue never pays for a shuffle. */
  freshDaily: () => DesktopNotificationItem[];
  freshCoptic: () => DesktopNotificationItem[];
  freshGregorian: () => DesktopNotificationItem[];
}

export function decideQueues(input: DecideQueuesInput): QueueDecision {
  const { persisted, lang, signature, now } = input;
  const force = !persisted || persisted.lang !== lang || persisted.signature !== signature;

  const resolve = (
    kept: DesktopNotificationItem[] | undefined,
    keepCount: number,
    fresh: () => DesktopNotificationItem[]
  ): { items: DesktopNotificationItem[]; rebuilt: boolean } => {
    if (force) return { items: fresh(), rebuilt: true };
    const pending = (kept || []).filter((i) => i.fireAt > now);
    if (pending.length >= keepCount) return { items: pending, rebuilt: false };
    return { items: fresh(), rebuilt: true };
  };

  const daily = resolve(persisted?.daily, RESCHEDULE_THRESHOLD, input.freshDaily);
  const coptic = resolve(persisted?.coptic, RESCHEDULE_THRESHOLD, input.freshCoptic);
  const gregorian = resolve(persisted?.gregorian, GREGORIAN_KEEP_COUNT, input.freshGregorian);

  return {
    force,
    daily,
    coptic,
    gregorian,
    persist: {
      signature,
      lang,
      daily: daily.items,
      coptic: coptic.items,
      gregorian: gregorian.items,
    },
  };
}
