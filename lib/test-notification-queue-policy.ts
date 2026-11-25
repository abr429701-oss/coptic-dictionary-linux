/**
 * Tests for lib/notificationQueuePolicy.ts — Android's keep-queue-until-
 * threshold policy (useDailyWord.ts: daily >=7, coptic >=7, gregorian >=5;
 * force on first run / lang change / schedule-signature change; entries
 * changes never force).
 *
 * Runs the REAL policy module plus the REAL builder (via tsx).
 */
import { strict as assert } from "node:assert";
import {
  decideQueues,
  parsePersistedQueues,
  RESCHEDULE_THRESHOLD,
  GREGORIAN_KEEP_COUNT,
  type PersistedQueues,
} from "./notificationQueuePolicy";
import {
  buildDailyWordItems,
  buildCopticMonthItems,
  buildGregorianNewYearItems,
  buildEngagementItems,
  type BuilderInput,
  type DesktopNotificationItem,
} from "./notificationScheduleBuilder";
import type { DictionaryEntry } from "./dict-stub";

let passed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAIL - ${name}`); console.error(e); process.exit(1); }
}

const DAY = 24 * 60 * 60 * 1000;
const schedule = { dailyWord: "00:40", copticMonth: "07:00", copticNewYear: "08:00", gregorianNewYear: "00:00" };
const signature = JSON.stringify(schedule);

const entries: DictionaryEntry[] = Array.from({ length: 50 }, (_, i) => ({
  id: `entry-${i}`, coptic: `ⲡⲓⲥⲁϫⲓ${i}`, arabic: `معنى ${i}`, english: `meaning ${i}`,
  origin: "Greek", wordType: "noun",
}));

const t = {
  notification: {
    dailyWord: "كلمة اليوم",
    labels: { word: "الكلمة", meaning: "المعنى", type: "النوع", origin: "الأصل" },
    retention: { title: "اشتقنا لك", body: "وحشتنا ⲭⲏⲙⲓ" },
    learningProgress: { reminderTitle: "أكمل دراستك", reminderBody: "ارجع أكمل" },
    update: { notificationTitle: "تحديث جديد", notificationBody: "حدث التطبيق" },
  },
};

function bInput(now: number, over: Partial<BuilderInput> = {}): BuilderInput {
  return {
    entries, lang: "ar", t, notificationSchedule: schedule,
    userFullName: "", lastFinishedLessonName: "", lastFinishedLevel: "",
    cachedLatestVersion: "", currentVersion: "1.0.0",
    now: new Date(now), ...over,
  };
}

function fakeItems(n: number, type: string, base: number, step = DAY): DesktopNotificationItem[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${type}-${i}`, type, fireAt: base + i * step, title: "t", body: "b",
  }));
}

function decide(persisted: PersistedQueues | null, now: number, over: Partial<Parameters<typeof decideQueues>[0]> = {}) {
  const bi = bInput(now);
  return decideQueues({
    persisted, lang: "ar", signature, now,
    freshDaily: () => buildDailyWordItems(bi),
    freshCoptic: () => buildCopticMonthItems(bi),
    freshGregorian: () => buildGregorianNewYearItems(bi),
    ...over,
  });
}

test("first launch (no persisted): force, all three queues rebuilt, persist payload complete", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const d = decide(null, now);
  assert.equal(d.force, true);
  assert.equal(d.daily.rebuilt, true);
  assert.equal(d.coptic.rebuilt, true);
  assert.equal(d.gregorian.rebuilt, true);
  assert.equal(d.daily.items.length, 30);
  assert.equal(d.coptic.items.length, 13);
  assert.equal(d.gregorian.items.length, 5);
  assert.equal(d.persist.signature, signature);
  assert.equal(d.persist.lang, "ar");
  assert.equal(d.persist.daily.length, 30);
});

test("relaunch same lang+schedule with full pending queue: daily kept VERBATIM (word stability), coptic+gregorian kept", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const first = decide(null, t0);
  const t1 = t0 + 3 * 60 * 60 * 1000; // relaunch 3h later
  const second = decide(first.persist, t1);
  assert.equal(second.force, false);
  assert.equal(second.daily.rebuilt, false);
  assert.equal(second.coptic.rebuilt, false);
  assert.equal(second.gregorian.rebuilt, false);
  // Bodies byte-identical -> the word chosen for each future day is stable
  assert.deepEqual(second.daily.items, first.persist.daily.filter(i => i.fireAt > t1));
  assert.ok(second.daily.items.length >= RESCHEDULE_THRESHOLD);
});

test("daily word stability across MANY relaunches: same day-item bodies until queue drains", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  let persisted = decide(null, t0).persist;
  const probeId = persisted.daily.find(i => i.id.includes("-2026-12-10"))!.id; // Dec 10 stays pending through day 5
  const probeBodyLaunch1 = persisted.daily.find(i => i.id === probeId)!.body;
  for (let day = 1; day <= 5; day++) {
    const d = decide(persisted, t0 + day * DAY);
    assert.equal(d.daily.rebuilt, false, `day ${day} should keep`);
    persisted = d.persist;
  }
  const probeBodyLater = persisted.daily.find(i => i.id === probeId)!.body;
  assert.equal(probeBodyLater, probeBodyLaunch1);
});

test("queue drains below 7 pending -> rebuild with fresh items anchored to current date", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  let persisted = decide(null, t0).persist;
  const tLater = t0 + 25 * DAY; // 25 days later: 30 - 25 = 5 pending < 7
  const d = decide(persisted, tLater);
  assert.equal(d.daily.rebuilt, true);
  assert.equal(d.daily.items.length, 30);
  const first = new Date(d.daily.items.map(i => i.fireAt).sort((a, b) => a - b)[0]);
  assert.ok(Math.abs(first.getTime() - (tLater + DAY - 12 * 3600 * 1000)) < DAY); // ~tomorrow 00:40
  assert.equal(first.getHours(), 0);
  assert.equal(first.getMinutes(), 40);
});

test("expired queue (all fireAt in past) -> rebuild", () => {
  const now = Date.now();
  const persisted: PersistedQueues = {
    signature, lang: "ar",
    daily: fakeItems(30, "daily_word", now - 40 * DAY),
    coptic: fakeItems(13, "coptic_month_start", now - 400 * DAY, 30 * DAY),
    gregorian: fakeItems(5, "gregorian_new_year", now - 5 * 365 * DAY, 365 * DAY),
  };
  const d = decide(persisted, now);
  assert.equal(d.daily.rebuilt, true);
  assert.equal(d.coptic.rebuilt, true);
  assert.equal(d.gregorian.rebuilt, true);
  for (const i of d.daily.items) assert.ok(i.fireAt > now);
});

test("language change forces rebuild of all queues even with full pending", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const first = decide(null, t0);
  const d = decide({ ...first.persist, lang: "ar" }, t0 + 3600_000, { lang: "en" });
  assert.equal(d.force, true);
  assert.equal(d.daily.rebuilt, true);
  assert.equal(d.coptic.rebuilt, true);
  assert.equal(d.gregorian.rebuilt, true);
  assert.equal(d.persist.lang, "en");
});

test("schedule-signature change forces rebuild even with full pending", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const first = decide(null, t0);
  const newSchedule = { ...schedule, dailyWord: "06:00" };
  const newSig = JSON.stringify(newSchedule);
  const bi = bInput(t0 + 3600_000, { notificationSchedule: newSchedule });
  const d = decide(first.persist, t0 + 3600_000, {
    signature: newSig,
    freshDaily: () => buildDailyWordItems(bi),
    freshCoptic: () => buildCopticMonthItems(bi),
    freshGregorian: () => buildGregorianNewYearItems(bi),
  });
  assert.equal(d.force, true);
  assert.equal(d.daily.rebuilt, true);
  const firstDaily = new Date(d.daily.items.map(i => i.fireAt).sort((a, b) => a - b)[0]);
  assert.equal(firstDaily.getHours(), 6); // new time applied
  assert.equal(d.persist.signature, newSig);
});

test("entries change alone does NOT rebuild a kept queue (Android parity)", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const first = decide(null, t0);
  const moreEntries = [...entries, { id: "entry-new", coptic: "ϫⲱⲙ", arabic: "كتاب" } as DictionaryEntry];
  const d = decide(first.persist, t0 + 3600_000, {
    freshDaily: () => buildDailyWordItems(bInput(t0 + 3600_000, { entries: moreEntries })),
  });
  assert.equal(d.daily.rebuilt, false);
  assert.deepEqual(d.daily.items, first.persist.daily);
});

test("threshold boundaries: exactly 7 pending daily kept; 6 rebuilt. Coptic 8 kept / 6 rebuilt. Gregorian 5 kept / 4 rebuilt", () => {
  const now = Date.now();
  const mk = (dN: number, cN: number, gN: number): PersistedQueues => ({
    signature, lang: "ar",
    daily: fakeItems(dN, "daily_word", now + DAY, DAY),
    coptic: fakeItems(cN, "coptic_month_start", now + DAY, 30 * DAY),
    gregorian: fakeItems(gN, "gregorian_new_year", now + DAY, 365 * DAY),
  });
  const kept = decide(mk(7, 8, 5), now);
  assert.equal(kept.daily.rebuilt, false);
  assert.equal(kept.coptic.rebuilt, false);
  assert.equal(kept.gregorian.rebuilt, false);
  const rebuilt = decide(mk(6, 6, 4), now);
  assert.equal(rebuilt.daily.rebuilt, true);
  assert.equal(rebuilt.coptic.rebuilt, true);
  assert.equal(rebuilt.gregorian.rebuilt, true);
});

test("corrupted persisted payloads rebuild instead of crashing", () => {
  const now = Date.now();
  assert.equal(parsePersistedQueues(null), null);
  assert.equal(parsePersistedQueues("not json"), null);
  assert.equal(parsePersistedQueues('{"signature":1}'), null);
  assert.equal(parsePersistedQueues('{"signature":"s","lang":"ar","daily":"nope"}')!.daily.length, 0);
  const mixed = parsePersistedQueues(JSON.stringify({
    signature: "s", lang: "ar",
    daily: [fakeItems(1, "daily_word", now + DAY)[0], { id: 5 }, null, { id: "x" }],
  }))!;
  assert.equal(mixed.daily.length, 1);
  const d = decide(parsePersistedQueues("{broken"), now);
  assert.equal(d.force, true);
  assert.equal(d.daily.rebuilt, true);
});

test("kept items preserve entryId and exact body bytes", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const first = decide(null, t0);
  const second = decide(first.persist, t0 + 2 * 3600_000);
  for (const item of second.daily.items) {
    const orig = first.persist.daily.find(i => i.id === item.id)!;
    assert.equal(item.body, orig.body);
    assert.equal(item.entryId, orig.entryId);
  }
});

test("persist payload round-trips through JSON and keeps queue stable on next relaunch", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const first = decide(null, t0);
  const restored = parsePersistedQueues(JSON.stringify(first.persist));
  assert.ok(restored);
  const second = decide(restored, t0 + DAY);
  assert.equal(second.force, false);
  assert.equal(second.daily.rebuilt, false);
});

test("lazy builders: kept queues never invoke their fresh builder (no wasted shuffle)", () => {
  const now = Date.now();
  let called = 0;
  const persisted: PersistedQueues = {
    signature, lang: "ar",
    daily: fakeItems(30, "daily_word", now + DAY),
    coptic: fakeItems(13, "coptic_month_start", now + DAY, 30 * DAY),
    gregorian: fakeItems(5, "gregorian_new_year", now + DAY, 365 * DAY),
  };
  decideQueues({
    persisted, lang: "ar", signature, now,
    freshDaily: () => { called++; return []; },
    freshCoptic: () => { called++; return []; },
    freshGregorian: () => { called++; return []; },
  });
  assert.equal(called, 0);
});

test("engagement stays OUT of the policy: rebuilt fresh every launch (re-anchored), never persisted", () => {
  const t0 = new Date(2026, 10, 25, 12, 0, 0).getTime();
  const e1 = buildEngagementItems(bInput(t0));
  const e2 = buildEngagementItems(bInput(t0 + 2 * DAY));
  const r1 = e1.find(i => i.type === "retention")!;
  const r2 = e2.find(i => i.type === "retention")!;
  assert.equal(r2.fireAt - r1.fireAt, 2 * DAY); // re-anchored to latest launch
  assert.equal(r1.id, r2.id); // same stable id -> main-process diff updates fireAt
});

console.log(`\n${passed}/${passed} tests passed`);
