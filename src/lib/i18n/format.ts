import { DEFAULT_LOCALE, LOCALE_METADATA, type SupportedLocale } from "./config";

const ZERO_DECIMAL_CURRENCIES = new Set(["IDR", "JPY", "KRW", "CLP", "COP", "TWD", "VND"]);

function safeIntlLocale(intlLocale?: string, locale?: SupportedLocale): string {
  if (intlLocale && typeof intlLocale === "string" && intlLocale.trim().length > 0) {
    return intlLocale;
  }
  return LOCALE_METADATA[locale ?? DEFAULT_LOCALE]?.defaultIntlLocale ?? "en-US";
}

export function formatNumber(
  value: number,
  intlLocale: string,
  options?: Intl.NumberFormatOptions
): string {
  if (!Number.isFinite(value)) return String(value);
  try {
    return new Intl.NumberFormat(safeIntlLocale(intlLocale), options).format(value);
  } catch {
    return value.toLocaleString("en-US", options);
  }
}

export function formatCompactNumber(value: number, intlLocale: string): string {
  return formatNumber(value, intlLocale, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
}

export function formatPercent(
  value: number,
  intlLocale: string,
  maximumFractionDigits = 0
): string {
  if (!Number.isFinite(value)) return `${value}%`;
  try {
    return new Intl.NumberFormat(safeIntlLocale(intlLocale), {
      style: "percent",
      maximumFractionDigits,
    }).format(value);
  } catch {
    return `${Math.round(value * 100)}%`;
  }
}

export function formatCurrency(
  amount: number,
  intlLocale: string,
  currency: string,
  options?: Intl.NumberFormatOptions
): string {
  if (!Number.isFinite(amount)) return String(amount);
  const code = (currency || "USD").toUpperCase();
  const isZeroDec = ZERO_DECIMAL_CURRENCIES.has(code);
  const merged: Intl.NumberFormatOptions = {
    style: "currency",
    currency: code,
    ...(isZeroDec
      ? { minimumFractionDigits: 0, maximumFractionDigits: 0 }
      : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    ...options,
  };
  try {
    return new Intl.NumberFormat(safeIntlLocale(intlLocale), merged).format(amount);
  } catch {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(amount);
  }
}

export function formatDate(
  value: number | Date,
  intlLocale: string,
  options?: Intl.DateTimeFormatOptions
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const fmtOptions: Intl.DateTimeFormatOptions = options ?? {
    year: "numeric",
    month: "short",
    day: "numeric",
  };
  try {
    return new Intl.DateTimeFormat(safeIntlLocale(intlLocale), fmtOptions).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", fmtOptions).format(date);
  }
}

export function formatTime(
  value: number | Date,
  intlLocale: string,
  options?: Intl.DateTimeFormatOptions
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const fmtOptions: Intl.DateTimeFormatOptions = options ?? {
    hour: "2-digit",
    minute: "2-digit",
  };
  try {
    return new Intl.DateTimeFormat(safeIntlLocale(intlLocale), fmtOptions).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", fmtOptions).format(date);
  }
}

export function formatDateTime(
  value: number | Date,
  intlLocale: string,
  options?: Intl.DateTimeFormatOptions
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const fmtOptions: Intl.DateTimeFormatOptions = options ?? {
    dateStyle: "medium",
    timeStyle: "short",
  };
  try {
    return new Intl.DateTimeFormat(safeIntlLocale(intlLocale), fmtOptions).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  }
}

export function formatRelativeTime(
  timestamp: number,
  intlLocale: string,
  justNowLabel: string,
  yesterdayLabel?: string,
  now = Date.now()
): string {
  const diffMs = Math.max(0, now - timestamp);
  const diffMinutes = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  if (diffMinutes < 1) return justNowLabel;

  try {
    const rtf = new Intl.RelativeTimeFormat(safeIntlLocale(intlLocale), {
      numeric: "auto",
      style: "short",
    });
    if (diffMinutes < 60) return rtf.format(-diffMinutes, "minute");
    if (diffHours < 24) return rtf.format(-diffHours, "hour");
    if (diffDays === 1) {
      return yesterdayLabel ?? rtf.format(-1, "day");
    }
    if (diffDays < 7) return rtf.format(-diffDays, "day");
  } catch {
    if (diffMinutes < 60) return `${diffMinutes}m`;
    if (diffHours < 24) return `${diffHours}h`;
    if (diffDays === 1 && yesterdayLabel) return yesterdayLabel;
    if (diffDays < 7) return `${diffDays}d`;
  }

  const date = new Date(timestamp);
  const currentYear = new Date(now).getFullYear();
  return formatDate(date, intlLocale, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== currentYear ? { year: "numeric" } : {}),
  });
}

export function formatDurationShort(ms: number, intlLocale: string): string {
  const secs = Math.max(1, Math.round(ms / 1000));
  try {
    return new Intl.NumberFormat(safeIntlLocale(intlLocale), {
      style: "unit",
      unit: "second",
      unitDisplay: "narrow",
      maximumFractionDigits: 0,
    }).format(secs);
  } catch {
    return `${secs}s`;
  }
}

export function formatSecondsUnit(seconds: number, intlLocale: string): string {
  try {
    return new Intl.NumberFormat(safeIntlLocale(intlLocale), {
      style: "unit",
      unit: "second",
      unitDisplay: "narrow",
      maximumFractionDigits: 0,
    }).format(seconds);
  } catch {
    return `${seconds}s`;
  }
}

export function formatFileSizeLocalized(bytes: number, intlLocale: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) {
    return `${formatNumber(Math.round(bytes), intlLocale)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${formatNumber(bytes / 1024, intlLocale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    })} KB`;
  }
  return `${formatNumber(bytes / (1024 * 1024), intlLocale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} MB`;
}

export function formatCountryName(
  countryCode: string | null | undefined,
  intlLocale: string
): string | null {
  if (!countryCode) return null;
  try {
    const display = new Intl.DisplayNames([safeIntlLocale(intlLocale)], {
      type: "region",
    });
    return display.of(countryCode.toUpperCase()) ?? countryCode.toUpperCase();
  } catch {
    return countryCode.toUpperCase();
  }
}

export interface LocaleFormatters {
  number: (value: number, options?: Intl.NumberFormatOptions) => string;
  compactNumber: (value: number) => string;
  percent: (value: number, maximumFractionDigits?: number) => string;
  currency: (
    amount: number,
    currencyOverride?: string,
    options?: Intl.NumberFormatOptions
  ) => string;
  date: (value: number | Date, options?: Intl.DateTimeFormatOptions) => string;
  time: (value: number | Date, options?: Intl.DateTimeFormatOptions) => string;
  dateTime: (value: number | Date, options?: Intl.DateTimeFormatOptions) => string;
  relativeTime: (timestamp: number, now?: number) => string;
  durationShort: (ms: number) => string;
  secondsUnit: (seconds: number) => string;
  fileSize: (bytes: number) => string;
  countryName: (countryCode: string | null | undefined) => string | null;
}

export function createLocaleFormatters(
  intlLocale: string,
  defaultCurrency: string,
  justNowLabel: string,
  yesterdayLabel: string
): LocaleFormatters {
  return {
    number: (value, options) => formatNumber(value, intlLocale, options),
    compactNumber: (value) => formatCompactNumber(value, intlLocale),
    percent: (value, digits) => formatPercent(value, intlLocale, digits),
    currency: (amount, currencyOverride, options) =>
      formatCurrency(amount, intlLocale, currencyOverride ?? defaultCurrency, options),
    date: (value, options) => formatDate(value, intlLocale, options),
    time: (value, options) => formatTime(value, intlLocale, options),
    dateTime: (value, options) => formatDateTime(value, intlLocale, options),
    relativeTime: (timestamp, now) =>
      formatRelativeTime(timestamp, intlLocale, justNowLabel, yesterdayLabel, now),
    durationShort: (ms) => formatDurationShort(ms, intlLocale),
    secondsUnit: (seconds) => formatSecondsUnit(seconds, intlLocale),
    fileSize: (bytes) => formatFileSizeLocalized(bytes, intlLocale),
    countryName: (code) => formatCountryName(code, intlLocale),
  };
}
