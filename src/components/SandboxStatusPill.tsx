"use client";

import type { SandboxStatus } from "@/lib/types";
import { useI18n } from "@/components/LocaleProvider";

interface SandboxStatusPillProps {
  status: SandboxStatus;
  error?: string | null;
  onBoot?: () => void;
  onRetry?: () => void;
}

export function SandboxStatusPill({
  status,
  error,
  onBoot,
  onRetry,
}: SandboxStatusPillProps) {
  const { t } = useI18n();
  const handleClick = onBoot ?? onRetry;
  const clickable = (status === "idle" || status === "error") && Boolean(handleClick);

  const label =
    status === "booting"
      ? t("sandbox.booting")
      : status === "error"
        ? t("sandbox.offline")
        : t("sandbox.ready");

  const dotClass =
    status === "booting"
      ? "animate-pulse bg-zinc-400"
      : status === "error"
        ? "bg-[#EF4444]"
        : "bg-[#10B981]";

  const title =
    status === "ready"
      ? t("sandbox.titleReady")
      : status === "booting"
        ? t("sandbox.titleBooting")
        : status === "error"
          ? error || t("sandbox.titleError")
          : t("sandbox.titleIdle");

  if (clickable) {
    return (
      <button
        type="button"
        onClick={handleClick}
        title={title}
        className="pressable inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--ink-muted)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
      >
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
        <span className="hidden min-[380px]:inline">{label}</span>
      </button>
    );
  }

  return (
    <div
      title={title}
      className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium whitespace-nowrap text-[var(--ink-secondary)]"
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} aria-hidden="true" />
      <span className="hidden min-[380px]:inline">{label}</span>
    </div>
  );
}
