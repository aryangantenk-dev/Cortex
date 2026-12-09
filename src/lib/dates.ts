import type { Conversation } from "./types";
import {
  DEFAULT_LOCALE,
  LOCALE_METADATA,
  formatFileSizeLocalized,
  formatNumber,
  formatRelativeTime,
  translate,
  type SupportedLocale,
} from "./i18n";

function getIntlLocale(locale: SupportedLocale, intlLocale?: string): string {
  return intlLocale || LOCALE_METADATA[locale]?.defaultIntlLocale || "en-US";
}

export function pluralize(
  count: number,
  singular: string,
  plural?: string,
  intlLocale = "en-US"
): string {
  const rules = new Intl.PluralRules(intlLocale);
  const rule = rules.select(count);
  const word = rule === "one" ? singular : (plural ?? `${singular}s`);
  return `${formatNumber(count, intlLocale)} ${word}`;
}

/**
 * Formats timestamps: relative within 7 days, crisp absolute date after a week,
 * dynamically formatted according to the active locale.
 */
export function formatConversationTimestamp(
  timestamp: number,
  now = Date.now(),
  locale: SupportedLocale = DEFAULT_LOCALE,
  intlLocale?: string
): string {
  return formatRelativeTime(
    timestamp,
    getIntlLocale(locale, intlLocale),
    translate(locale, "dates.justNow"),
    translate(locale, "dates.yesterday"),
    now
  );
}

export function formatDurationSeconds(
  ms: number,
  live = false,
  locale: SupportedLocale = DEFAULT_LOCALE,
  intlLocale?: string
): string {
  const tag = getIntlLocale(locale, intlLocale);
  const seconds = Math.max(0, ms / 1000);
  if (live) {
    try {
      return new Intl.NumberFormat(tag, {
        style: "unit",
        unit: "second",
        unitDisplay: "narrow",
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }).format(seconds);
    } catch {
      return `${seconds.toFixed(1)}s`;
    }
  }
  if (seconds < 10) {
    const val = Number(seconds.toFixed(1));
    if (val === 1) {
      return translate(locale, "dates.secondOne", {
        count: formatNumber(1, tag),
      });
    }
    return translate(locale, "dates.secondMany", {
      count: formatNumber(val, tag, {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      }),
    });
  }
  const rounded = Math.round(seconds);
  const key = rounded === 1 ? "dates.secondOne" : "dates.secondMany";
  return translate(locale, key, { count: formatNumber(rounded, tag) });
}

export function formatFileSize(bytes: number, intlLocale = "en-US"): string {
  return formatFileSizeLocalized(bytes, intlLocale);
}

export interface ConversationGroup {
  label: string;
  items: Conversation[];
}

export function groupConversations(
  conversations: Conversation[],
  now = Date.now(),
  locale: SupportedLocale = DEFAULT_LOCALE
): ConversationGroup[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 86_400_000;
  const weekMs = todayMs - 7 * 86_400_000;
  const monthMs = todayMs - 30 * 86_400_000;

  const pinned: Conversation[] = [];
  const today: Conversation[] = [];
  const yesterday: Conversation[] = [];
  const prev7: Conversation[] = [];
  const prev30: Conversation[] = [];
  const older: Conversation[] = [];

  const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);

  for (const conv of sorted) {
    if (conv.pinned) {
      pinned.push(conv);
      continue;
    }
    if (conv.updatedAt >= todayMs) {
      today.push(conv);
    } else if (conv.updatedAt >= yesterdayMs) {
      yesterday.push(conv);
    } else if (conv.updatedAt >= weekMs) {
      prev7.push(conv);
    } else if (conv.updatedAt >= monthMs) {
      prev30.push(conv);
    } else {
      older.push(conv);
    }
  }

  const groups: ConversationGroup[] = [];
  if (pinned.length > 0) {
    groups.push({ label: translate(locale, "sidebar.groupPinned"), items: pinned });
  }
  if (today.length > 0) {
    groups.push({ label: translate(locale, "sidebar.groupToday"), items: today });
  }
  if (yesterday.length > 0) {
    groups.push({ label: translate(locale, "sidebar.groupYesterday"), items: yesterday });
  }
  if (prev7.length > 0) {
    groups.push({ label: translate(locale, "sidebar.groupPrev7"), items: prev7 });
  }
  if (prev30.length > 0) {
    groups.push({ label: translate(locale, "sidebar.groupPrev30"), items: prev30 });
  }
  if (older.length > 0) {
    groups.push({ label: translate(locale, "sidebar.groupOlder"), items: older });
  }
  return groups;
}

export function getTimeOfDayGreeting(locale: SupportedLocale = DEFAULT_LOCALE): string {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return translate(locale, "dates.goodMorning");
  if (hour >= 12 && hour < 17) return translate(locale, "dates.goodAfternoon");
  if (hour >= 17 && hour < 22) return translate(locale, "dates.goodEvening");
  return translate(locale, "dates.lateNight");
}
