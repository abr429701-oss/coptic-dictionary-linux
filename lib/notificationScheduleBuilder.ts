/**
 * lib/notificationScheduleBuilder.ts — PURE builders that reproduce the Android
 * notification payloads exactly, for the Electron main-process scheduler.
 *
 * Ported line-by-line from:
 *   hooks/useDailyWord.ts              (daily word, coptic month/year, gregorian new year)
 *   hooks/useEngagementNotifications.ts (retention, learning reminder, update reminder)
 *
 * Anything the Android code puts INTO a notification (titles, bodies, word
 * selection, dates, times) is computed here identically; only the delivery
 * mechanism differs (Electron main-process OS notifications instead of
 * expo-notifications, which is Android/iOS-only).
 *
 * No React, no expo imports: fully unit-testable.
 */

import { buildDateInfo, gregorianToCoptic } from "@/lib/coptic-calendar";
import { translateTerm, type Lang } from "@/contexts/LanguageContext";
import type { DictionaryEntry } from "@/hooks/useDictionary";

export interface DesktopNotificationItem {
  id: string;
  type:
    | "daily_word"
    | "coptic_month_start"
    | "gregorian_new_year"
    | "retention"
    | "learning_reminder"
    | "update";
  fireAt: number; // epoch ms
  title: string;
  body: string;
  entryId?: string;
}

// Same constants as Android (hooks/useDailyWord.ts)
const NOTIF_HOUR = 10;
const NOTIF_MINUTE = 30;
const DAYS_TO_SCHEDULE = 30;
const COPTIC_MONTHS_TO_SCHEDULE = 13;
const GREGORIAN_NEW_YEARS_TO_SCHEDULE = 5;

// Same localized titles as the Apps Script sender (scripts/AppsScript_Notifications.js NOTIF_TITLES)
export const SHEET_MESSAGE_TITLES: Record<string, string> = {
  ar: "إشعار جديد من ⲭⲏⲙⲓ",
  en: "New notification from ⲭⲏⲙⲓ",
  fr: "Nouvelle notification de ⲭⲏⲙⲓ",
  de: "Neue Benachrichtigung von ⲭⲏⲙⲓ",
};

const COPTIC_MONTH_NOTIFICATION_TITLE: Record<Lang, string> = {
  ar: "بداية شهر قبطي جديد",
  en: "A new Coptic month begins",
  fr: "Début d’un nouveau mois copte",
  de: "Beginn eines neuen koptischen Monats",
};
const COPTIC_NEW_YEAR_NOTIFICATION_TITLE: Record<Lang, string> = {
  ar: "بداية السنة القبطية",
  en: "Coptic New Year",
  fr: "Nouvel An copte",
  de: "Koptisches Neujahr",
};
const GREGORIAN_NEW_YEAR_NOTIFICATION_TITLE: Record<Lang, string> = {
  ar: "العام الميلادي الجديد",
  en: "Happy New Year",
  fr: "Bonne année",
  de: "Frohes neues Jahr",
};

// Minimal shape of the app's translation object that the Android builders read.
// Typed loosely on purpose: the real `t` from useLang() satisfies it.
export interface NotificationTranslations {
  notification: {
    dailyWord: string;
    labels: { word: string; meaning: string; type: string; origin: string };
    retention: { title: string; body: string };
    learningProgress: { reminderTitle: string; reminderBody: string };
    update: { notificationTitle: string; notificationBody: string };
  };
}

function toArabicNumerals(value: number): string {
  return String(value).replace(/[0-9]/g, (digit) => "٠١٢٣٤٥٦٧٨٩"[Number(digit)]);
}

function parseScheduleTime(value: string, fallbackHour: number, fallbackMinute: number): [number, number] {
  const match = /^(\d{2}):(\d{2})$/.exec(value || "");
  if (!match) return [fallbackHour, fallbackMinute];
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 23 && minute <= 59 ? [hour, minute] : [fallbackHour, fallbackMinute];
}

// Exact port of buildNotificationBody in useDailyWord.ts
export function buildDailyWordBody(entry: DictionaryEntry, lang: Lang, t: NotificationTranslations): string {
  let meaning = entry.arabic || "";
  if (lang === "en") meaning = entry.english || entry.arabic || "";
  else if (lang === "fr") meaning = entry.french || entry.arabic || "";
  else if (lang === "de") meaning = entry.german || entry.arabic || "";

  const firstMeaning = meaning.split(/[،,;\/\n]/)[0].trim();
  const origin = translateTerm(entry.origin, lang);
  const typeValue = entry.wordType || entry.gender;
  const translatedType = translateTerm(typeValue, lang);

  let body = `${t.notification.labels.word}: ${entry.coptic}\n`;
  body += `${t.notification.labels.meaning}: ${firstMeaning}`;
  if (translatedType) body += `\n${t.notification.labels.type}: ${translatedType}`;
  if (origin) body += `\n${t.notification.labels.origin}: ${origin}`;
  return body;
}

// Exact port of buildCopticMonthNotificationBody in useDailyWord.ts
export function buildCopticMonthNotificationBody(
  dateInfo: ReturnType<typeof buildDateInfo>,
  lang: Lang,
  isCopticNewYear: boolean
): string {
  const { dayName, copticMonth, copticYear, pharaonicYear } = dateInfo;
  if (lang === "ar") {
    if (isCopticNewYear) {
      return `اليوم ${dayName} بداية السنة القبطية، 1 ${copticMonth} لعام ${toArabicNumerals(pharaonicYear)} بالتاريخ المصري القديم ولعام ${copticYear} للشهداء. كل عام وأنتم بخير، مستخدمي ⲭⲏⲙⲓ الأعزاء. 🎉`;
    }
    return `اليوم ${dayName} بداية شهر ${copticMonth}، 1 ${copticMonth} لعام ${toArabicNumerals(pharaonicYear)} بالتاريخ المصري القديم ولعام ${copticYear} للشهداء. كل شهر وأنتم بخير، مستخدمي ⲭⲏⲙⲓ الأعزاء. 🌿`;
  }
  if (isCopticNewYear && lang === "fr") {
    return `Aujourd’hui, ${dayName}, commence l’année copte : le 1 ${copticMonth} de l’an ${pharaonicYear} selon le calendrier égyptien ancien et de l’an ${copticYear} des Martyrs. Bonne année copte, chers utilisateurs de ⲭⲏⲙⲓ ! 🎉`;
  }
  if (isCopticNewYear && lang === "de") {
    return `Heute, am ${dayName}, beginnt das koptische Jahr: der 1 ${copticMonth} im Jahr ${pharaonicYear} des altägyptischen Kalenders und im Jahr ${copticYear} der Märtyrer. Frohes koptisches Neujahr, liebe Nutzer von ⲭⲏⲙⲓ! 🎉`;
  }
  if (isCopticNewYear) {
    return `Today, ${dayName}, marks the beginning of the Coptic year: 1 ${copticMonth}, year ${pharaonicYear} in the Ancient Egyptian calendar and year ${copticYear} of the Martyrs. Happy Coptic New Year to our dear ⲭⲏⲙⲓ users. 🎉`;
  }
  if (lang === "fr") {
    return `Aujourd’hui, ${dayName}, commence le mois de ${copticMonth} : le 1 ${copticMonth} de l’an ${pharaonicYear} selon le calendrier égyptien ancien et de l’an ${copticYear} des Martyrs. Bon début de mois à vous, chers utilisateurs de ⲭⲏⲙⲓ. 🌿`;
  }
  if (lang === "de") {
    return `Heute, am ${dayName}, beginnt der Monat ${copticMonth}: der 1. ${copticMonth} im Jahr ${pharaonicYear} des altägyptischen Kalenders und im Jahr ${copticYear} der Märtyrer. Einen schönen Monatsbeginn, liebe Nutzer von ⲭⲏⲙⲓ. 🌿`;
  }
  return `Today, ${dayName}, begins the month of ${copticMonth}. 1 ${copticMonth}, year ${pharaonicYear} in the Ancient Egyptian calendar and year ${copticYear} of the Martyrs. Happy new month to our dear ⲭⲏⲙⲓ users. 🌿`;
}

// Exact port of getUpcomingCopticMonthStarts in useDailyWord.ts
function getUpcomingCopticMonthStarts(now: Date, lang: Lang, monthTime: string, newYearTime: string) {
  const starts: { date: Date; dateInfo: ReturnType<typeof buildDateInfo>; copticMonthNumber: number }[] = [];
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let offset = 0; offset <= 420 && starts.length < COPTIC_MONTHS_TO_SCHEDULE; offset += 1) {
    const candidate = new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset, 12, 0, 0, 0);
    const copticDate = gregorianToCoptic(candidate.getFullYear(), candidate.getMonth() + 1, candidate.getDate(), lang);
    const dateInfo = buildDateInfo(candidate, lang);
    if (dateInfo.copticDay !== 1) continue;
    const [hour, minute] = parseScheduleTime(copticDate.month === 1 ? newYearTime : monthTime, 7, 0);
    const date = new Date(candidate.getFullYear(), candidate.getMonth(), candidate.getDate(), hour, minute, 0, 0);
    if (date.getTime() > now.getTime()) starts.push({ date, dateInfo: buildDateInfo(date, lang), copticMonthNumber: copticDate.month });
  }
  return starts;
}

// Exact port of getUpcomingGregorianNewYearDates in useDailyWord.ts
function getUpcomingGregorianNewYearDates(now: Date, scheduleTime: string) {
  const dates: Date[] = [];
  const [hour, minute] = parseScheduleTime(scheduleTime, 0, 0);
  for (let year = now.getFullYear(); dates.length < GREGORIAN_NEW_YEARS_TO_SCHEDULE; year += 1) {
    const date = new Date(year, 0, 1, hour, minute, 0, 0);
    if (date.getTime() < now.getTime()) continue;
    dates.push(date);
  }
  return dates;
}

// Exact port of buildGregorianNewYearNotificationBody in useDailyWord.ts
function buildGregorianNewYearNotificationBody(year: number, lang: Lang): string {
  if (lang === "ar") {
    return `بداية العام الميلادي الجديد، 1 يناير ${year}. كل عام وأنتم بخير، مستخدمي ⲭⲏⲙⲓ الأعزاء. 🎆`;
  }
  if (lang === "fr") {
    return `Début de la nouvelle année grégorienne, le 1er janvier ${year}. Bonne année à nos chers utilisateurs de ⲭⲏⲙⲓ. 🎆`;
  }
  if (lang === "de") {
    return `Beginn des neuen gregorianischen Jahres, 1. Januar ${year}. Frohes neues Jahr, liebe Nutzer von ⲭⲏⲙⲓ. 🎆`;
  }
  return `The new Gregorian year begins on January 1, ${year}. Happy New Year to our dear ⲭⲏⲙⲓ users. 🎆`;
}

// Same version comparison as useEngagementNotifications.ts
function isNewerVersion(currentVersion: string, latestVersion: string): boolean {
  const c = currentVersion.split(".").map(Number);
  const l = latestVersion.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((l[i] || 0) > (c[i] || 0)) return true;
    if ((l[i] || 0) < (c[i] || 0)) return false;
  }
  return false;
}

export interface BuilderInput {
  entries: DictionaryEntry[];            // local dictionary cache (same source as Android)
  lang: Lang;
  t: NotificationTranslations;
  notificationSchedule: {
    dailyWord: string;
    copticMonth: string;
    copticNewYear: string;
    gregorianNewYear: string;
  };
  userFullName: string;                  // @user_name (may be "")
  lastFinishedLessonName: string;        // @coptic/last_finished_lesson_name (may be "")
  lastFinishedLevel: string;             // @coptic/last_finished_level (may be "")
  cachedLatestVersion: string;           // @khmi/cached_latest_version (may be "")
  currentVersion: string;
  now?: Date;                            // injectable for tests
}

/**
 * Build the complete schedule exactly as Android would have scheduled it on
 * this app open (daily words + coptic month/year + gregorian new year +
 * retention + learning reminder + update reminder).
 */
export function buildDailyWordItems(input: BuilderInput): DesktopNotificationItem[] {
  const now = input.now || new Date();
  const { lang, t } = input;
  const items: DesktopNotificationItem[] = [];
  // ---- Daily word (30 days) — same selection and start-offset as Android ----
  if (input.entries.length > 0) {
    const [dailyHour, dailyMinute] = parseScheduleTime(input.notificationSchedule.dailyWord, NOTIF_HOUR, NOTIF_MINUTE);
    const todayTarget = new Date(now.getFullYear(), now.getMonth(), now.getDate(), dailyHour, dailyMinute, 0, 0);
    const startOffset = now < todayTarget ? 0 : 1;
    const shuffled = [...input.entries].sort(() => 0.5 - Math.random());
    for (let i = 0; i < DAYS_TO_SCHEDULE; i++) {
      const entry = shuffled[i % shuffled.length];
      const dayOffset = startOffset + i;
      const fireDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, dailyHour, dailyMinute, 0, 0);
      items.push({
        id: `daily-word-${fireDate.getFullYear()}-${fireDate.getMonth() + 1}-${fireDate.getDate()}`,
        type: "daily_word",
        fireAt: fireDate.getTime(),
        title: t.notification.dailyWord,
        body: buildDailyWordBody(entry, lang, t),
        entryId: entry.id,
      });
    }
  }

  return items;
}

export function buildCopticMonthItems(input: BuilderInput): DesktopNotificationItem[] {
  const now = input.now || new Date();
  const { lang } = input;
  const items: DesktopNotificationItem[] = [];
  // ---- Coptic month starts + Coptic New Year (13 months) ----
  const monthStarts = getUpcomingCopticMonthStarts(now, lang, input.notificationSchedule.copticMonth, input.notificationSchedule.copticNewYear);
  for (const { date, dateInfo, copticMonthNumber } of monthStarts) {
    const isCopticNewYear = copticMonthNumber === 1;
    items.push({
      id: `coptic-month-start-${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`,
      type: "coptic_month_start",
      fireAt: date.getTime(),
      title: isCopticNewYear ? COPTIC_NEW_YEAR_NOTIFICATION_TITLE[lang] : COPTIC_MONTH_NOTIFICATION_TITLE[lang],
      body: buildCopticMonthNotificationBody(dateInfo, lang, isCopticNewYear),
    });
  }

  return items;
}

export function buildGregorianNewYearItems(input: BuilderInput): DesktopNotificationItem[] {
  const now = input.now || new Date();
  const { lang } = input;
  const items: DesktopNotificationItem[] = [];
  // ---- Gregorian New Year (5 years) ----
  for (const date of getUpcomingGregorianNewYearDates(now, input.notificationSchedule.gregorianNewYear)) {
    const year = date.getFullYear();
    items.push({
      id: `gregorian-new-year-${year}`,
      type: "gregorian_new_year",
      fireAt: date.getTime(),
      title: GREGORIAN_NEW_YEAR_NOTIFICATION_TITLE[lang],
      body: buildGregorianNewYearNotificationBody(year, lang),
    });
  }

  return items;
}

export function buildEngagementItems(input: BuilderInput): DesktopNotificationItem[] {
  const now = input.now || new Date();
  const { lang, t } = input;
  const items: DesktopNotificationItem[] = [];
  const firstName = input.userFullName.trim().split(/\s+/)[0] || "";
  // ---- Engagement: retention (3 days) — same text logic as Android ----
  const retentionBody = firstName ? `${firstName}، ${t.notification.retention.body}` : t.notification.retention.body;
  items.push({
    id: "retention-3-days",
    type: "retention",
    fireAt: now.getTime() + 3 * 24 * 60 * 60 * 1000,
    title: t.notification.retention.title,
    body: retentionBody,
  });

  // ---- Engagement: learning reminder (4 days) — same text logic as Android ----
  let resumeBody = t.notification.learningProgress.reminderBody;
  if (input.lastFinishedLessonName) {
    resumeBody = lang === "ar"
      ? `ننتظرك لتكمل تفوقك بعد درس "${input.lastFinishedLessonName}".. هيا لنستكمل باقي الدروس! ⲭⲏⲙⲓ`
      : `We wait for you to continue your excellence after "${input.lastFinishedLessonName}".. Let's finish the rest! ⲭⲏⲙⲓ`;
  } else if (input.lastFinishedLevel) {
    const levelText = lang === "ar" ? `المستوى ${input.lastFinishedLevel}` : `Level ${input.lastFinishedLevel}`;
    resumeBody = lang === "ar"
      ? `لقد مر وقت.. اشتقنا لتقدمك في ${levelText}. عد لإكمال الدروس!`
      : `It's been a while.. We miss your progress in ${levelText}. Come back to finish!`;
  }
  const finalResumeBody = firstName ? `${firstName}، ${resumeBody}` : resumeBody;
  items.push({
    id: "learning-reminder",
    type: "learning_reminder",
    fireAt: now.getTime() + 4 * 24 * 60 * 60 * 1000,
    title: t.notification.learningProgress.reminderTitle,
    body: finalResumeBody,
  });

  // ---- Engagement: update reminder (2 days) — same condition as Android ----
  if (input.cachedLatestVersion && isNewerVersion(input.currentVersion, input.cachedLatestVersion)) {
    items.push({
      id: "update-reminder-offline",
      type: "update",
      fireAt: now.getTime() + 2 * 24 * 60 * 60 * 1000,
      title: t.notification.update.notificationTitle,
      body: t.notification.update.notificationBody,
    });
  }

  return items;
}

/**
 * Build the complete schedule exactly as Android would have scheduled it on
 * this app open (daily words + coptic month/year + gregorian new year +
 * retention + learning reminder + update reminder). Composition of the four
 * section builders above; use the section builders directly when applying
 * Android's keep-queue-until-threshold policy (see notificationQueuePolicy.ts).
 */
export function buildScheduledNotificationItems(input: BuilderInput): DesktopNotificationItem[] {
  return [
    ...buildDailyWordItems(input),
    ...buildCopticMonthItems(input),
    ...buildGregorianNewYearItems(input),
    ...buildEngagementItems(input),
  ];
}
