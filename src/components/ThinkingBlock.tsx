"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import { useI18n } from "@/components/LocaleProvider";
import { EASE_OUT } from "@/lib/motion";

export interface ThinkingBlockProps {
  content?: string;
  thinking?: string;
  isThinking?: boolean;
  durationMs?: number;
}

function formatSeconds(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  const secs = Math.max(1, Math.round(ms / 1000));
  return `${secs}s`;
}

export function ThinkingBlock({
  content,
  thinking,
  isThinking = false,
  durationMs,
}: ThinkingBlockProps) {
  const { t, fmt } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const [closedDuringThinking, setClosedDuringThinking] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const text = (content ?? thinking ?? "").trim();

  // While the model is thinking the block shows itself automatically, unless
  // the user collapsed it during this thinking pass. When thinking finishes it
  // collapses again — a user click during thinking always toggles as expected.
  const open = isThinking ? !closedDuringThinking : expanded;

  useEffect(() => {
    if (isThinking) {
      setClosedDuringThinking(false);
    } else {
      setExpanded(false);
    }
  }, [isThinking]);

  // Scroll-to-bottom while thinking so the newest reasoning line stays in
  // view as the text grows (arena.ai-style).
  useLayoutEffect(() => {
    if (!open || !isThinking) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, open, isThinking]);

  if (!text) return null;

  const durationLabel =
    typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0
      ? fmt.durationShort(durationMs)
      : formatSeconds(durationMs);

  return (
    <div className="mb-3">
      <button
        type="button"
        onClick={() => {
          if (!open) {
            setExpanded(true);
            setClosedDuringThinking(false);
          } else {
            setExpanded(false);
            setClosedDuringThinking(true);
          }
        }}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
      >
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            isThinking ? "cortex-thinking-dot bg-zinc-300" : "bg-zinc-500"
          }`}
          aria-hidden="true"
        />
        <span>
          {isThinking
            ? t("thinking.thinking")
            : durationLabel
            ? t("thinking.thoughtFor", { duration: durationLabel })
            : t("thinking.reasoning")}
        </span>
        <ChevronDown
          className={`h-3 w-3 text-[var(--ink-faint)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
          strokeWidth={1.75}
          aria-hidden="true"
        />
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
            className="will-change-transform"
          >
            <div
              ref={bodyRef}
              className="editorial-scroll mt-2 max-h-[240px] overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-code)] px-3.5 py-2.5 font-mono text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words text-[var(--ink-muted)]"
            >
              {text}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
