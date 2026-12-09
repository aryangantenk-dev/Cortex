export const SUPPORTED_LOCALES = [
  "en",
  "id",
  "zh-CN",
  "pt",
  "ja",
  "ko",
  "es",
  "de",
  "fr",
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export type LocalePreference = "auto" | SupportedLocale;
export type LocaleSource = "manual" | "ip-header" | "ip-api" | "browser" | "default";

export const DEFAULT_LOCALE: SupportedLocale = "en";
export const LOCALE_STORAGE_KEY = "cortex_locale_pref_v1";
export const LOCALE_COOKIE_KEY = "cortex_locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

export interface LocaleMeta {
  code: SupportedLocale;
  nativeName: string;
  englishName: string;
  shortCode: string;
  defaultIntlLocale: string;
  defaultCurrency: string;
  sampleAmount: number;
  dir: "ltr";
}

export const LOCALE_METADATA: Record<SupportedLocale, LocaleMeta> = {
  en: {
    code: "en",
    nativeName: "English",
    englishName: "English",
    shortCode: "EN",
    defaultIntlLocale: "en-US",
    defaultCurrency: "USD",
    sampleAmount: 1250.5,
    dir: "ltr",
  },
  id: {
    code: "id",
    nativeName: "Bahasa Indonesia",
    englishName: "Indonesian",
    shortCode: "ID",
    defaultIntlLocale: "id-ID",
    defaultCurrency: "IDR",
    sampleAmount: 150000,
    dir: "ltr",
  },
  "zh-CN": {
    code: "zh-CN",
    nativeName: "简体中文",
    englishName: "Chinese (Simplified)",
    shortCode: "ZH",
    defaultIntlLocale: "zh-CN",
    defaultCurrency: "CNY",
    sampleAmount: 1280.5,
    dir: "ltr",
  },
  pt: {
    code: "pt",
    nativeName: "Português",
    englishName: "Portuguese",
    shortCode: "PT",
    defaultIntlLocale: "pt-BR",
    defaultCurrency: "BRL",
    sampleAmount: 1250.5,
    dir: "ltr",
  },
  ja: {
    code: "ja",
    nativeName: "日本語",
    englishName: "Japanese",
    shortCode: "JA",
    defaultIntlLocale: "ja-JP",
    defaultCurrency: "JPY",
    sampleAmount: 12500,
    dir: "ltr",
  },
  ko: {
    code: "ko",
    nativeName: "한국어",
    englishName: "Korean",
    shortCode: "KO",
    defaultIntlLocale: "ko-KR",
    defaultCurrency: "KRW",
    sampleAmount: 150000,
    dir: "ltr",
  },
  es: {
    code: "es",
    nativeName: "Español",
    englishName: "Spanish",
    shortCode: "ES",
    defaultIntlLocale: "es-ES",
    defaultCurrency: "EUR",
    sampleAmount: 1250.5,
    dir: "ltr",
  },
  de: {
    code: "de",
    nativeName: "Deutsch",
    englishName: "German",
    shortCode: "DE",
    defaultIntlLocale: "de-DE",
    defaultCurrency: "EUR",
    sampleAmount: 1250.5,
    dir: "ltr",
  },
  fr: {
    code: "fr",
    nativeName: "Français",
    englishName: "French",
    shortCode: "FR",
    defaultIntlLocale: "fr-FR",
    defaultCurrency: "EUR",
    sampleAmount: 1250.5,
    dir: "ltr",
  },
};

export const COUNTRY_TO_LOCALE: Readonly<Record<string, SupportedLocale>> = {
  // Indonesian
  ID: "id",

  // English
  US: "en",
  GB: "en",
  AU: "en",
  NZ: "en",
  IE: "en",
  CA: "en",
  SG: "en",
  PH: "en",
  IN: "en",
  ZA: "en",
  NG: "en",
  GH: "en",
  KE: "en",
  JM: "en",
  TT: "en",

  // Simplified Chinese
  CN: "zh-CN",
  HK: "zh-CN",
  MO: "zh-CN",
  TW: "zh-CN",

  // Portuguese
  PT: "pt",
  BR: "pt",
  AO: "pt",
  MZ: "pt",
  CV: "pt",
  GW: "pt",
  ST: "pt",
  TL: "pt",

  // Japanese
  JP: "ja",

  // Korean
  KR: "ko",

  // Spanish
  ES: "es",
  MX: "es",
  AR: "es",
  CO: "es",
  CL: "es",
  PE: "es",
  VE: "es",
  EC: "es",
  GT: "es",
  CU: "es",
  BO: "es",
  DO: "es",
  HN: "es",
  PY: "es",
  SV: "es",
  NI: "es",
  CR: "es",
  PA: "es",
  UY: "es",
  PR: "es",
  GQ: "es",

  // German
  DE: "de",
  AT: "de",
  CH: "de",
  LI: "de",

  // French
  FR: "fr",
  BE: "fr",
  LU: "fr",
  MC: "fr",
  SN: "fr",
  CI: "fr",
  CM: "fr",
  MG: "fr",
  ML: "fr",
  BF: "fr",
  NE: "fr",
  TD: "fr",
  GN: "fr",
  RW: "fr",
  BJ: "fr",
  TG: "fr",
  CG: "fr",
  CD: "fr",
  GA: "fr",
  DJ: "fr",
  HT: "fr",
};

interface RegionFormat {
  intlLocale: string;
  currency: string;
  sampleAmount?: number;
}

const COUNTRY_REGION_FORMAT: Readonly<Record<string, RegionFormat>> = {
  ID: { intlLocale: "id-ID", currency: "IDR", sampleAmount: 150000 },
  US: { intlLocale: "en-US", currency: "USD", sampleAmount: 1250.5 },
  GB: { intlLocale: "en-GB", currency: "GBP", sampleAmount: 1250.5 },
  AU: { intlLocale: "en-AU", currency: "AUD", sampleAmount: 1250.5 },
  NZ: { intlLocale: "en-NZ", currency: "NZD", sampleAmount: 1250.5 },
  CA: { intlLocale: "en-CA", currency: "CAD", sampleAmount: 1250.5 },
  IE: { intlLocale: "en-IE", currency: "EUR", sampleAmount: 1250.5 },
  SG: { intlLocale: "en-SG", currency: "SGD", sampleAmount: 1250.5 },
  PH: { intlLocale: "en-PH", currency: "PHP", sampleAmount: 12500 },
  IN: { intlLocale: "en-IN", currency: "INR", sampleAmount: 12500 },
  ZA: { intlLocale: "en-ZA", currency: "ZAR", sampleAmount: 1250.5 },
  CN: { intlLocale: "zh-CN", currency: "CNY", sampleAmount: 1280.5 },
  HK: { intlLocale: "zh-CN", currency: "HKD", sampleAmount: 1280.5 },
  TW: { intlLocale: "zh-CN", currency: "TWD", sampleAmount: 12800 },
  PT: { intlLocale: "pt-PT", currency: "EUR", sampleAmount: 1250.5 },
  BR: { intlLocale: "pt-BR", currency: "BRL", sampleAmount: 1250.5 },
  JP: { intlLocale: "ja-JP", currency: "JPY", sampleAmount: 12500 },
  KR: { intlLocale: "ko-KR", currency: "KRW", sampleAmount: 150000 },
  ES: { intlLocale: "es-ES", currency: "EUR", sampleAmount: 1250.5 },
  MX: { intlLocale: "es-MX", currency: "MXN", sampleAmount: 1250.5 },
  AR: { intlLocale: "es-AR", currency: "ARS", sampleAmount: 12500 },
  CO: { intlLocale: "es-CO", currency: "COP", sampleAmount: 150000 },
  CL: { intlLocale: "es-CL", currency: "CLP", sampleAmount: 15000 },
  PE: { intlLocale: "es-PE", currency: "PEN", sampleAmount: 1250.5 },
  DE: { intlLocale: "de-DE", currency: "EUR", sampleAmount: 1250.5 },
  AT: { intlLocale: "de-AT", currency: "EUR", sampleAmount: 1250.5 },
  CH: { intlLocale: "de-CH", currency: "CHF", sampleAmount: 1250.5 },
  FR: { intlLocale: "fr-FR", currency: "EUR", sampleAmount: 1250.5 },
  BE: { intlLocale: "fr-BE", currency: "EUR", sampleAmount: 1250.5 },
  LU: { intlLocale: "fr-LU", currency: "EUR", sampleAmount: 1250.5 },
  MY: { intlLocale: "en-MY", currency: "MYR", sampleAmount: 1250.5 },
};

const INVALID_COUNTRY_CODES = new Set(["XX", "ZZ", "T1", "A1", "A2", "O1", "UNKNOWN"]);

export const GEO_COUNTRY_HEADERS = [
  "x-vercel-ip-country",
  "cf-ipcountry",
  "cloudfront-viewer-country",
  "x-country-code",
  "x-geo-country",
] as const;

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return (
    typeof value === "string" &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

export function normalizeCountryCode(raw?: string | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(trimmed)) return null;
  if (INVALID_COUNTRY_CODES.has(trimmed)) return null;
  return trimmed;
}

export function extractCountryFromHeaders(
  headerGetter: { get(name: string): string | null }
): string | null {
  for (const name of GEO_COUNTRY_HEADERS) {
    const code = normalizeCountryCode(headerGetter.get(name));
    if (code) return code;
  }
  return null;
}

export function normalizeLocale(raw?: string | null): SupportedLocale | null {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/_/g, "-").toLowerCase();
  if (!cleaned) return null;

  if (cleaned === "zh" || cleaned.startsWith("zh-")) return "zh-CN";
  if (cleaned === "id" || cleaned.startsWith("id-") || cleaned === "in" || cleaned.startsWith("in-")) {
    return "id";
  }
  if (cleaned === "pt" || cleaned.startsWith("pt-")) return "pt";
  if (cleaned === "ja" || cleaned.startsWith("ja-") || cleaned === "jp" || cleaned.startsWith("jp-")) {
    return "ja";
  }
  if (cleaned === "ko" || cleaned.startsWith("ko-")) return "ko";
  if (cleaned === "es" || cleaned.startsWith("es-")) return "es";
  if (cleaned === "de" || cleaned.startsWith("de-")) return "de";
  if (cleaned === "fr" || cleaned.startsWith("fr-")) return "fr";
  if (cleaned === "en" || cleaned.startsWith("en-")) return "en";
  return null;
}

export function normalizeLocalePreference(raw?: string | null): LocalePreference {
  if (!raw || typeof raw !== "string") return "auto";
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "auto" || trimmed === "") return "auto";
  return normalizeLocale(raw) ?? "auto";
}

export function mapCountryToLocale(countryCode?: string | null): SupportedLocale | null {
  const normalized = normalizeCountryCode(countryCode);
  if (!normalized) return null;
  return COUNTRY_TO_LOCALE[normalized] ?? null;
}

export function parseAcceptLanguage(header?: string | null): SupportedLocale | null {
  if (!header || typeof header !== "string") return null;
  const entries = header
    .split(",")
    .map((part, index) => {
      const [tagPart, ...params] = part.trim().split(";");
      let q = 1;
      for (const p of params) {
        const trimmed = p.trim();
        if (trimmed.startsWith("q=")) {
          const parsed = Number.parseFloat(trimmed.slice(2));
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            q = parsed;
          }
        }
      }
      return { tag: (tagPart ?? "").trim(), q, index };
    })
    .filter((entry) => entry.tag.length > 0 && entry.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.index - b.index));

  for (const entry of entries) {
    const matched = normalizeLocale(entry.tag);
    if (matched) return matched;
  }
  return null;
}

export function resolveRegionFormat(
  locale: SupportedLocale,
  countryCode?: string | null
): { intlLocale: string; currency: string; sampleAmount: number } {
  const meta = LOCALE_METADATA[locale] ?? LOCALE_METADATA[DEFAULT_LOCALE];
  const normalizedCountry = normalizeCountryCode(countryCode);
  if (normalizedCountry) {
    const countryLocale = COUNTRY_TO_LOCALE[normalizedCountry];
    const regionFmt = COUNTRY_REGION_FORMAT[normalizedCountry];
    if (regionFmt && countryLocale === locale) {
      return {
        intlLocale: regionFmt.intlLocale,
        currency: regionFmt.currency,
        sampleAmount: regionFmt.sampleAmount ?? meta.sampleAmount,
      };
    }
    // French in Canada or Switzerland preserves language while using local currency
    if (locale === "fr" && normalizedCountry === "CA") {
      return { intlLocale: "fr-CA", currency: "CAD", sampleAmount: 1250.5 };
    }
    if (locale === "fr" && normalizedCountry === "CH") {
      return { intlLocale: "fr-CH", currency: "CHF", sampleAmount: 1250.5 };
    }
  }
  return {
    intlLocale: meta.defaultIntlLocale,
    currency: meta.defaultCurrency,
    sampleAmount: meta.sampleAmount,
  };
}

export interface LocaleSignals {
  preference?: string | null;
  countryCode?: string | null;
  countrySource?: "ip-header" | "ip-api";
  acceptLanguage?: string | null;
  navigatorLanguages?: readonly string[] | null;
}

export interface ResolvedLocaleState {
  preference: LocalePreference;
  locale: SupportedLocale;
  intlLocale: string;
  currency: string;
  countryCode: string | null;
  detectedLocale: SupportedLocale;
  detectedSource: Exclude<LocaleSource, "manual">;
  source: LocaleSource;
}

export function resolveLocaleFromSignals(signals: LocaleSignals): ResolvedLocaleState {
  const preference = normalizeLocalePreference(signals.preference);
  const countryCode = normalizeCountryCode(signals.countryCode);

  let detectedLocale: SupportedLocale = DEFAULT_LOCALE;
  let detectedSource: Exclude<LocaleSource, "manual"> = "default";

  const countryLocale = mapCountryToLocale(countryCode);
  if (countryLocale) {
    detectedLocale = countryLocale;
    detectedSource = signals.countrySource ?? "ip-header";
  } else {
    let browserLocale: SupportedLocale | null = null;
    if (signals.navigatorLanguages && signals.navigatorLanguages.length > 0) {
      for (const lang of signals.navigatorLanguages) {
        const matched = normalizeLocale(lang);
        if (matched) {
          browserLocale = matched;
          break;
        }
      }
    }
    if (!browserLocale && signals.acceptLanguage) {
      browserLocale = parseAcceptLanguage(signals.acceptLanguage);
    }
    if (browserLocale) {
      detectedLocale = browserLocale;
      detectedSource = "browser";
    }
  }

  const locale: SupportedLocale = preference === "auto" ? detectedLocale : preference;
  const source: LocaleSource = preference === "auto" ? detectedSource : "manual";
  const { intlLocale, currency } = resolveRegionFormat(locale, countryCode);

  return {
    preference,
    locale,
    intlLocale,
    currency,
    countryCode,
    detectedLocale,
    detectedSource,
    source,
  };
}

export function buildClientCookieString(preference: LocalePreference): string {
  const secure =
    typeof window !== "undefined" && window.location.protocol === "https:"
      ? "; Secure"
      : "";
  return `${LOCALE_COOKIE_KEY}=${encodeURIComponent(preference)}; Path=/; Max-Age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}
