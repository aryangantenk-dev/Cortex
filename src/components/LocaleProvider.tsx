"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_COOKIE_KEY,
  LOCALE_STORAGE_KEY,
  buildClientCookieString,
  createLocaleFormatters,
  normalizeCountryCode,
  normalizeLocalePreference,
  resolveLocaleFromSignals,
  translate,
  type LocaleFormatters,
  type LocalePreference,
  type LocaleSource,
  type MessageKey,
  type ResolvedLocaleState,
  type SupportedLocale,
  type TranslateFn,
  type TranslationParams,
} from "@/lib/i18n";

export interface I18nContextValue extends ResolvedLocaleState {
  isDetecting: boolean;
  setPreference: (next: LocalePreference) => void;
  refreshDetection: () => Promise<ResolvedLocaleState>;
  t: TranslateFn;
  fmt: LocaleFormatters;
}

const DEFAULT_STATE: ResolvedLocaleState = resolveLocaleFromSignals({
  preference: "auto",
  countryCode: null,
});

function readStoredPreference(): LocalePreference | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw !== null) return normalizeLocalePreference(raw);
  } catch {
    // Ignore storage errors (private browsing / sandbox)
  }
  try {
    const cookies = document.cookie ? document.cookie.split(";") : [];
    for (const part of cookies) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      if (name === LOCALE_COOKIE_KEY) {
        return normalizeLocalePreference(decodeURIComponent(part.slice(idx + 1).trim()));
      }
    }
  } catch {
    // Ignore cookie errors
  }
  return null;
}

function persistClientPreference(preference: LocalePreference): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, preference);
  } catch {
    // Ignore storage quota errors
  }
  try {
    document.cookie = buildClientCookieString(preference);
  } catch {
    // Ignore cookie errors
  }
}

function getNavigatorLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  const list: string[] = [];
  if (Array.isArray(navigator.languages)) {
    for (const lang of navigator.languages) {
      if (typeof lang === "string" && lang.trim().length > 0) list.push(lang);
    }
  }
  if (typeof navigator.language === "string" && navigator.language.trim().length > 0) {
    if (!list.includes(navigator.language)) list.push(navigator.language);
  }
  return list;
}

const I18nContext = createContext<I18nContextValue>({
  ...DEFAULT_STATE,
  isDetecting: false,
  setPreference: () => undefined,
  refreshDetection: async () => DEFAULT_STATE,
  t: (key: MessageKey, params?: TranslationParams) =>
    translate(DEFAULT_LOCALE, key, params),
  fmt: createLocaleFormatters(
    DEFAULT_STATE.intlLocale,
    DEFAULT_STATE.currency,
    translate(DEFAULT_LOCALE, "dates.justNow"),
    translate(DEFAULT_LOCALE, "dates.yesterday")
  ),
});

interface LocaleProviderProps {
  initialState: ResolvedLocaleState;
  children: ReactNode;
}

export function LocaleProvider({ initialState, children }: LocaleProviderProps) {
  const [preference, setPreferenceState] = useState<LocalePreference>(
    initialState.preference
  );
  const [countryCode, setCountryCode] = useState<string | null>(
    initialState.countryCode
  );
  const [countrySource, setCountrySource] = useState<"ip-header" | "ip-api">(
    initialState.detectedSource === "ip-api" ? "ip-api" : "ip-header"
  );
  const [navLanguages, setNavLanguages] = useState<readonly string[] | null>(null);
  const [isDetecting, setIsDetecting] = useState(false);

  const resolved = useMemo<ResolvedLocaleState>(() => {
    if (navLanguages === null && preference === initialState.preference && countryCode === initialState.countryCode) {
      return initialState;
    }
    return resolveLocaleFromSignals({
      preference,
      countryCode,
      countrySource,
      navigatorLanguages: navLanguages,
    });
  }, [preference, countryCode, countrySource, navLanguages, initialState]);

  const refreshDetection = useCallback(async (): Promise<ResolvedLocaleState> => {
    const langs = getNavigatorLanguages();
    setNavLanguages(langs);
    setIsDetecting(true);
    try {
      const res = await fetch("/api/locale", {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) {
        const data = (await res.json()) as {
          countryCode?: string | null;
          detectedSource?: LocaleSource;
        };
        const nextCountry = normalizeCountryCode(data.countryCode ?? null);
        const nextSource: "ip-header" | "ip-api" =
          data.detectedSource === "ip-api" ? "ip-api" : "ip-header";
        setCountryCode(nextCountry);
        setCountrySource(nextSource);
        return resolveLocaleFromSignals({
          preference,
          countryCode: nextCountry,
          countrySource: nextSource,
          navigatorLanguages: langs,
        });
      }
    } catch {
      // Network offline or blocked — fall back cleanly to navigator.languages / default
    } finally {
      setIsDetecting(false);
    }
    return resolveLocaleFromSignals({
      preference,
      countryCode,
      countrySource,
      navigatorLanguages: langs,
    });
  }, [preference, countryCode, countrySource]);

  // On mount: reconcile localStorage preference and browser/IP fallback when SSR had no IP country
  useEffect(() => {
    const langs = getNavigatorLanguages();
    setNavLanguages(langs);

    const stored = readStoredPreference();
    if (stored && stored !== initialState.preference) {
      setPreferenceState(stored);
      persistClientPreference(stored);
    }

    if (!initialState.countryCode) {
      void (async () => {
        try {
          const res = await fetch("/api/locale", {
            method: "GET",
            cache: "no-store",
            credentials: "same-origin",
          });
          if (!res.ok) return;
          const data = (await res.json()) as {
            countryCode?: string | null;
            detectedSource?: LocaleSource;
          };
          const detectedCountry = normalizeCountryCode(data.countryCode ?? null);
          if (detectedCountry) {
            setCountryCode(detectedCountry);
            setCountrySource(data.detectedSource === "ip-api" ? "ip-api" : "ip-header");
          }
        } catch {
          // Silently rely on navigator.language / default
        }
      })();
    }
  }, [initialState.countryCode, initialState.preference]);

  // Cross-tab preference sync
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LOCALE_STORAGE_KEY) return;
      const next = normalizeLocalePreference(e.newValue);
      setPreferenceState(next);
      try {
        document.cookie = buildClientCookieString(next);
      } catch {
        // Ignore
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // Keep <html lang="..."> and <title> aligned with active locale
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.lang = resolved.locale;
    document.title = translate(resolved.locale, "meta.title");
  }, [resolved.locale]);

  const setPreference = useCallback((next: LocalePreference) => {
    const normalized = normalizeLocalePreference(next);
    setPreferenceState(normalized);
    persistClientPreference(normalized);
    void fetch("/api/locale", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preference: normalized }),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
  }, []);

  const t = useCallback<TranslateFn>(
    (key, params) => translate(resolved.locale, key, params),
    [resolved.locale]
  );

  const fmt = useMemo<LocaleFormatters>(
    () =>
      createLocaleFormatters(
        resolved.intlLocale,
        resolved.currency,
        translate(resolved.locale, "dates.justNow"),
        translate(resolved.locale, "dates.yesterday")
      ),
    [resolved.intlLocale, resolved.currency, resolved.locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      ...resolved,
      isDetecting,
      setPreference,
      refreshDetection,
      t,
      fmt,
    }),
    [resolved, isDetecting, setPreference, refreshDetection, t, fmt]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export function isManualLocale(pref: LocalePreference): pref is SupportedLocale {
  return pref !== "auto";
}
