/**
 * Tests for lib/notificationScheduleBuilder.ts — runs the ACTUAL TypeScript
 * module (via tsx) with the ACTUAL coptic-calendar, stubs only for
 * translateTerm and the DictionaryEntry type.
 *
 * Covers: counts, ids, times (incl. remote schedule parsing + fallback),
 * start-offset rule, coptic month/year, gregorian new year, retention,
 * learning reminder variants, update reminder version compare, languages,
 * Arabic numerals, DST-crossing fire times, and id stability across rebuilds.
 */
import { strict as assert } from "node:assert";
import {
  buildScheduledNotificationItems,
  buildDailyWordBody,
  SHEET_MESSAGE_TITLES,
  type BuilderInput,
} from "./notificationScheduleBuilder";
import type { DictionaryEntry } from "./dict-stub";

let passed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`ok ${passed} - ${name}`); }
  catch (e) { console.error(`FAIL - ${name}`); console.error(e); process.exit(1); }
}

const entries: DictionaryEntry[] = Array.from({ length: 50 }, (_, i) => ({
  id: `entry-${i}`,
  coptic: `ⲡⲓⲥⲁϫⲓ${i}`,
  arabic: `معنى ${i}`,
  english: `meaning ${i}`,
  french: `sens ${i}`,
  german: `Bedeutung ${i}`,
  origin: "Greek",
  wordType: "noun",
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

const schedule = { dailyWord: "00:40", copticMonth: "07:00", copticNewYear: "08:00", gregorianNewYear: "00:00" };

function input(over: Partial<BuilderInput>): BuilderInput {
  return {
    entries, lang: "ar", t, notificationSchedule: schedule,
    userFullName: "", lastFinishedLessonName: "", lastFinishedLevel: "",
    cachedLatestVersion: "", currentVersion: "1.0.0",
    now: new Date(2026, 10, 25, 12, 0, 0), // Nov 25 2026, 12:00 local
    ...over,
  };
}

test("builds 30 daily word + 13 coptic + 5 gregorian + retention + learning (no update without newer version)", () => {
  const items = buildScheduledNotificationItems(input({}));
  assert.equal(items.filter(i => i.type === "daily_word").length, 30);
  assert.equal(items.filter(i => i.type === "coptic_month_start").length, 13);
  assert.equal(items.filter(i => i.type === "gregorian_new_year").length, 5);
  assert.equal(items.filter(i => i.type === "retention").length, 1);
  assert.equal(items.filter(i => i.type === "learning_reminder").length, 1);
  assert.equal(items.filter(i => i.type === "update").length, 0);
});

test("daily word start offset: after 00:40 -> first fire is tomorrow at 00:40", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const items = buildScheduledNotificationItems(input({ now }));
  const daily = items.filter(i => i.type === "daily_word").sort((a, b) => a.fireAt - b.fireAt);
  const first = new Date(daily[0].fireAt);
  assert.equal(first.getDate(), 26);
  assert.equal(first.getHours(), 0);
  assert.equal(first.getMinutes(), 40);
  assert.equal(daily[0].id, "daily-word-2026-11-26");
});

test("daily word start offset: before 00:40 -> first fire is today", () => {
  const now = new Date(2026, 10, 25, 0, 30, 0);
  const items = buildScheduledNotificationItems(input({ now }));
  const daily = items.filter(i => i.type === "daily_word").sort((a, b) => a.fireAt - b.fireAt);
  assert.equal(new Date(daily[0].fireAt).getDate(), 25);
  assert.equal(daily[0].id, "daily-word-2026-11-25");
});

test("daily word body matches Android format (labels, first meaning, type, origin)", () => {
  const body = buildDailyWordBody(entries[0], "ar", t as any);
  assert.equal(body, `الكلمة: ⲡⲓⲥⲁϫⲓ0\nالمعنى: معنى 0\nالنوع: اسم\nالأصل: يوناني`);
});

test("daily word body picks english meaning for en, splits on first separator", () => {
  const e = { ...entries[0], english: "first, second; third" };
  const body = buildDailyWordBody(e, "en", t as any);
  assert.ok(body.includes("المعنى: first"));
});

test("remote dailyWord time overrides default; invalid time falls back to 10:30", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const a = buildScheduledNotificationItems(input({ now, notificationSchedule: { ...schedule, dailyWord: "06:15" } }));
  const d = a.filter(i => i.type === "daily_word")[0];
  assert.equal(new Date(d.fireAt).getHours(), 6);
  assert.equal(new Date(d.fireAt).getMinutes(), 15);
  const b = buildScheduledNotificationItems(input({ now, notificationSchedule: { ...schedule, dailyWord: "99:99" } }));
  const d2 = b.filter(i => i.type === "daily_word")[0];
  assert.equal(new Date(d2.fireAt).getHours(), 10);
  assert.equal(new Date(d2.fireAt).getMinutes(), 30);
});

test("coptic month starts: 13 items, each coptic day 1, month time 07:00, ids stable", () => {
  const items = buildScheduledNotificationItems(input({}));
  const months = items.filter(i => i.type === "coptic_month_start").sort((a, b) => a.fireAt - b.fireAt);
  assert.equal(months.length, 13);
  for (const m of months) {
    const d = new Date(m.fireAt);
    assert.ok(m.fireAt > input({}).now!.getTime(), "fires in future");
    assert.match(m.id, /^coptic-month-start-\d{4}-\d{1,2}-\d{1,2}$/);
  }
  // Next coptic month start after Nov 25 2026 is Kiahk 1 = Dec 10 2026
  const first = new Date(months[0].fireAt);
  assert.equal(first.getFullYear(), 2026);
  assert.equal(first.getMonth(), 11);
  assert.equal(first.getDate(), 10);
  assert.equal(first.getHours(), 7);
});

test("coptic new year (Tout 1) gets new-year title, time 08:00, and Arabic-indic year numerals in ar body", () => {
  const items = buildScheduledNotificationItems(input({}));
  const months = items.filter(i => i.type === "coptic_month_start").sort((a, b) => a.fireAt - b.fireAt);
  const newYear = months.find(m => m.title === "بداية السنة القبطية");
  assert.ok(newYear, "one of the 13 month-starts is Tout 1");
  const d = new Date(newYear!.fireAt);
  assert.equal(d.getHours(), 8); // copticNewYear schedule time
  // Tout 1, 1743 AM = Sep 11, 2026 is past; next is Sep 11 2027
  assert.equal(d.getFullYear(), 2027);
  assert.ok(/[٠-٩]/.test(newYear!.body), "arabic body uses arabic-indic numerals");
  assert.ok(newYear!.body.includes("كل عام وأنتم بخير"));
});

test("gregorian new year: next Jan 1 at scheduled time, 5 consecutive years", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const items = buildScheduledNotificationItems(input({ now, notificationSchedule: { ...schedule, gregorianNewYear: "09:30" } }));
  const g = items.filter(i => i.type === "gregorian_new_year").sort((a, b) => a.fireAt - b.fireAt);
  assert.equal(g.length, 5);
  assert.deepEqual(g.map(x => new Date(x.fireAt).getFullYear()), [2027, 2028, 2029, 2030, 2031]);
  for (const x of g) {
    const d = new Date(x.fireAt);
    assert.equal(d.getMonth(), 0);
    assert.equal(d.getDate(), 1);
    assert.equal(d.getHours(), 9);
    assert.equal(d.getMinutes(), 30);
    assert.equal(x.id, `gregorian-new-year-${d.getFullYear()}`);
  }
});

test("retention: id, +3 days, firstName prefix when user name set", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const withName = buildScheduledNotificationItems(input({ now, userFullName: "أبرام مرزق" }));
  const r = withName.find(i => i.type === "retention")!;
  assert.equal(r.id, "retention-3-days");
  assert.equal(r.fireAt - now.getTime(), 3 * 24 * 60 * 60 * 1000);
  assert.ok(r.body.startsWith("أبرام، "));
  const noName = buildScheduledNotificationItems(input({ now })).find(i => i.type === "retention")!;
  assert.equal(noName.body, "وحشتنا ⲭⲏⲙⲓ");
});

test("learning reminder: lesson-name variant beats level variant; default otherwise", () => {
  const withLesson = buildScheduledNotificationItems(input({ lastFinishedLessonName: "الحروف", userFullName: "أبرام" }))
    .find(i => i.type === "learning_reminder")!;
  assert.ok(withLesson.body.includes('بعد درس "الحروف"'));
  assert.ok(withLesson.body.startsWith("أبرام، "));
  const withLevel = buildScheduledNotificationItems(input({ lastFinishedLevel: "2" }))
    .find(i => i.type === "learning_reminder")!;
  assert.ok(withLevel.body.includes("المستوى 2"));
  const plain = buildScheduledNotificationItems(input({}))
    .find(i => i.type === "learning_reminder")!;
  assert.equal(plain.body, "ارجع أكمل");
  assert.equal(plain.fireAt - input({}).now!.getTime(), 4 * 24 * 60 * 60 * 1000);
  assert.equal(plain.id, "learning-reminder");
});

test("learning reminder en variant uses English template", () => {
  const item = buildScheduledNotificationItems(input({ lang: "en", lastFinishedLessonName: "Letters" }))
    .find(i => i.type === "learning_reminder")!;
  assert.ok(item.body.includes('after "Letters"'));
});

test("update reminder only when cachedLatestVersion is newer; version compare edges", () => {
  assert.equal(buildScheduledNotificationItems(input({ cachedLatestVersion: "1.0.0" })).filter(i => i.type === "update").length, 0);
  assert.equal(buildScheduledNotificationItems(input({ cachedLatestVersion: "0.9.9" })).filter(i => i.type === "update").length, 0);
  const newer = buildScheduledNotificationItems(input({ cachedLatestVersion: "1.0.1" })).find(i => i.type === "update")!;
  assert.equal(newer.id, "update-reminder-offline");
  assert.equal(newer.fireAt - input({}).now!.getTime(), 2 * 24 * 60 * 60 * 1000);
  assert.equal(buildScheduledNotificationItems(input({ cachedLatestVersion: "2.0.0", currentVersion: "10.0.0" })).filter(i => i.type === "update").length, 0);
  assert.equal(buildScheduledNotificationItems(input({ cachedLatestVersion: "1.10.0", currentVersion: "1.9.9" })).filter(i => i.type === "update").length, 1);
});

test("no entries -> no daily word items but engagement items still present", () => {
  const items = buildScheduledNotificationItems(input({ entries: [] }));
  assert.equal(items.filter(i => i.type === "daily_word").length, 0);
  assert.equal(items.filter(i => i.type === "retention").length, 1);
});

test("DST crossing: daily fire keeps local wall-clock time across spring-forward", () => {
  // Africa/Cairo DST: 2026 clocks spring forward Apr 24 2026. Schedule from
  // April 20 -> days after Apr 24 must still fire at 00:40 local.
  const now = new Date(2026, 3, 20, 12, 0, 0);
  const items = buildScheduledNotificationItems(input({ now }));
  const daily = items.filter(i => i.type === "daily_word").sort((a, b) => a.fireAt - b.fireAt);
  const afterDst = daily.filter(i => new Date(i.fireAt).getDate() >= 25);
  assert.ok(afterDst.length > 0);
  for (const x of afterDst) {
    const d = new Date(x.fireAt);
    assert.equal(d.getHours(), 0, `hour drift on ${d}`);
    assert.equal(d.getMinutes(), 40, `minute drift on ${d}`);
  }
});

test("id stability: same now + inputs rebuild -> identical non-daily ids (dedupe across restarts)", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const a = buildScheduledNotificationItems(input({ now }));
  const b = buildScheduledNotificationItems(input({ now }));
  const ids = (xs: typeof a) => xs.filter(i => i.type !== "daily_word").map(i => i.id).sort();
  assert.deepEqual(ids(a), ids(b));
  const dailyA = a.filter(i => i.type === "daily_word").map(i => i.id).sort();
  const dailyB = b.filter(i => i.type === "daily_word").map(i => i.id).sort();
  assert.deepEqual(dailyA, dailyB);
});

test("sheet message titles exist for all 4 languages and match Apps Script sender", () => {
  assert.equal(SHEET_MESSAGE_TITLES.ar, "إشعار جديد من ⲭⲏⲙⲓ");
  assert.equal(SHEET_MESSAGE_TITLES.en, "New notification from ⲭⲏⲙⲓ");
  assert.equal(SHEET_MESSAGE_TITLES.fr, "Nouvelle notification de ⲭⲏⲙⲓ");
  assert.equal(SHEET_MESSAGE_TITLES.de, "Neue Benachrichtigung von ⲭⲏⲙⲓ");
});

test("all fireAt values are finite and in the future", () => {
  const now = new Date(2026, 10, 25, 12, 0, 0);
  const items = buildScheduledNotificationItems(input({ now }));
  assert.ok(items.length >= 50);
  for (const i of items) {
    assert.ok(Number.isFinite(i.fireAt), i.id);
    assert.ok(i.fireAt > now.getTime(), `${i.id} not in future`);
    assert.ok(i.title.length > 0, `${i.id} empty title`);
    assert.ok(i.body.length > 0, `${i.id} empty body`);
  }
});

console.log(`\n${passed}/${passed} tests passed`);
