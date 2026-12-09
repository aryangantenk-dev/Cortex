"use client";

import { Clock, Cpu, FileEdit, Gauge } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { useI18n } from "@/components/LocaleProvider";

interface WelcomeScreenProps {
  onSelectPrompt: (prompt: string) => void;
}

const STARTER_CARDS = [
  {
    id: "clock",
    titleKey: "welcome.cardClockTitle",
    subtitleKey: "welcome.cardClockSubtitle",
    promptKey: "welcome.cardClockPrompt",
    icon: Clock,
  },
  {
    id: "reasoning",
    titleKey: "welcome.cardReasoningTitle",
    subtitleKey: "welcome.cardReasoningSubtitle",
    promptKey: "welcome.cardReasoningPrompt",
    icon: Cpu,
  },
  {
    id: "ratelimiter",
    titleKey: "welcome.cardRateLimiterTitle",
    subtitleKey: "welcome.cardRateLimiterSubtitle",
    promptKey: "welcome.cardRateLimiterPrompt",
    icon: Gauge,
  },
  {
    id: "editorial",
    titleKey: "welcome.cardEditorialTitle",
    subtitleKey: "welcome.cardEditorialSubtitle",
    promptKey: "welcome.cardEditorialPrompt",
    icon: FileEdit,
  },
] as const;

export function WelcomeScreen({ onSelectPrompt }: WelcomeScreenProps) {
  const { t } = useI18n();
  return (
    <div className="mx-auto flex w-full max-w-[640px] flex-1 flex-col items-center justify-center px-4 py-10">
      <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-secondary)]">
        <BrandMark className="h-6 w-6" />
      </div>

      <h1 className="text-center text-[24px] font-medium tracking-[-0.025em] text-[var(--ink-primary)] sm:text-[28px]">
        {t("welcome.headline")}
      </h1>

      <p className="mt-2 max-w-[420px] text-center text-[13.5px] leading-relaxed text-[var(--ink-faint)]">
        {t("welcome.subtitle")}
      </p>

      <div className="mt-8 grid w-full grid-cols-2 gap-2.5 sm:gap-3">
        {STARTER_CARDS.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.id}
              type="button"
              onClick={() => onSelectPrompt(t(card.promptKey))}
              className="pressable group flex flex-col items-start justify-between gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 text-left transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)] sm:p-4"
            >
              <Icon
                className="h-4 w-4 text-[var(--ink-faint)] transition-colors group-hover:text-[var(--ink-secondary)]"
                strokeWidth={1.6}
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="text-[13.5px] font-medium tracking-[-0.01em] text-[var(--ink-primary)]">
                  {t(card.titleKey)}
                </div>
                <div className="mt-0.5 text-[12px] leading-snug text-[var(--ink-faint)]">
                  {t(card.subtitleKey)}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
