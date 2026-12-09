import { DEFAULT_LOCALE, type SupportedLocale } from "./config";
import { en, type MessageKey, type Messages } from "./messages/en";
import { id } from "./messages/id";
import { zhCN } from "./messages/zh-CN";
import { pt } from "./messages/pt";
import { ja } from "./messages/ja";
import { ko } from "./messages/ko";
import { es } from "./messages/es";
import { de } from "./messages/de";
import { fr } from "./messages/fr";

export * from "./config";
export * from "./format";
export type { MessageKey, Messages };

export const MESSAGES: Record<SupportedLocale, Messages> = {
  en,
  id,
  "zh-CN": zhCN,
  pt,
  ja,
  ko,
  es,
  de,
  fr,
};

export type TranslationParams = Record<string, string | number | null | undefined>;

export function getMessages(locale: SupportedLocale): Messages {
  return MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
}

export function translate(
  locale: SupportedLocale,
  key: MessageKey,
  params?: TranslationParams
): string {
  const dict = MESSAGES[locale];
  const raw =
    dict && typeof dict[key] === "string" && dict[key].length > 0
      ? dict[key]
      : en[key] ?? key;

  if (!params) return raw;

  return raw.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token: string) => {
    const val = params[token];
    return val === undefined || val === null ? match : String(val);
  });
}

export type TranslateFn = (key: MessageKey, params?: TranslationParams) => string;

export function createTranslator(locale: SupportedLocale): TranslateFn {
  return (key, params) => translate(locale, key, params);
}
