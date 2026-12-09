"use client";

import { useI18n } from "@/components/LocaleProvider";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowLeft, ArrowUp, Check, Pencil, X } from "lucide-react";
import { EASE_ENTER } from "@/lib/motion";
import type {
  AskQuestionAnswer,
  PendingQuestionBatch,
} from "@/lib/ask-questions-tool";

export interface AskQuestionsCardProps {
  batch: PendingQuestionBatch | null;
  onComplete: (answers: AskQuestionAnswer[]) => void;
  onClose: () => void;
}

const SELECTION_FLASH_MS = 120;

export const AskQuestionsCard = memo(function AskQuestionsCard({
  batch,
  onComplete,
  onClose,
}: AskQuestionsCardProps) {
  const { t } = useI18n();
  const [stepIndex, setStepIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [answers, setAnswers] = useState<AskQuestionAnswer[]>([]);
  const [highlightedIdx, setHighlightedIdx] = useState<number | "custom" | null>(null);
  const [customDraft, setCustomDraft] = useState("");

  const advanceTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lockedRef = useRef(false);

  // Reset stepper whenever a new question batch arrives
  useEffect(() => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    lockedRef.current = false;
    setStepIndex(0);
    setDirection(1);
    setAnswers([]);
    setHighlightedIdx(null);
    setCustomDraft("");
  }, [batch?.batchId]);

  useEffect(() => {
    return () => {
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
      }
    };
  }, []);

  const total = batch?.questions.length ?? 0;
  const current = batch?.questions[stepIndex] ?? null;

  const commitAnswer = useCallback(
    (answerText: string, isCustom: boolean, flashKey: number | "custom") => {
      if (!batch || !current || lockedRef.current) return;
      const trimmed = answerText.trim();
      if (!trimmed) return;

      lockedRef.current = true;
      setHighlightedIdx(flashKey);

      const nextEntry: AskQuestionAnswer = {
        id: current.id,
        question: current.question,
        answer: trimmed,
        isCustom,
      };
      const updated = [...answers.slice(0, stepIndex), nextEntry];

      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null;
        setHighlightedIdx(null);
        setCustomDraft("");

        if (stepIndex + 1 >= batch.questions.length) {
          lockedRef.current = false;
          onComplete(updated);
        } else {
          setAnswers(updated);
          setDirection(1);
          setStepIndex(stepIndex + 1);
          lockedRef.current = false;
        }
      }, SELECTION_FLASH_MS);
    },
    [answers, batch, current, onComplete, stepIndex]
  );

  const handlePrev = useCallback(() => {
    if (stepIndex <= 0 || lockedRef.current) return;
    const prevAnswer = answers[stepIndex - 1];
    setDirection(-1);
    setStepIndex(stepIndex - 1);
    setHighlightedIdx(null);
    setCustomDraft(prevAnswer?.isCustom ? prevAnswer.answer : "");
  }, [answers, stepIndex]);

  // Keyboard shortcuts: 1-6 quick-pick (outside text inputs), Escape closes, Alt+ArrowLeft steps back
  useEffect(() => {
    if (!batch || !current) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        Boolean(target?.isContentEditable);
      if (isTyping) return;

      if (e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < current.options.length) {
          e.preventDefault();
          commitAnswer(current.options[idx], false, idx);
        }
      } else if (e.key === "ArrowLeft" && stepIndex > 0) {
        e.preventDefault();
        handlePrev();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [batch, commitAnswer, current, handlePrev, onClose, stepIndex]);

  const handleCustomSubmit = () => {
    if (!customDraft.trim()) return;
    commitAnswer(customDraft, true, "custom");
  };

  const prevSelected = answers[stepIndex];
  const allowCustom = current?.allowCustomInput !== false;
  const hasCustomText = customDraft.trim().length > 0;

  return (
    <AnimatePresence initial={false}>
      {batch && current && (
        <motion.div
          key={batch.batchId}
          initial={{ opacity: 0, y: 12, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 8, scale: 0.99 }}
          transition={{ duration: 0.22, ease: EASE_ENTER }}
          role="region"
          aria-label={t("questions.regionAria")}
          className="mb-2.5 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl will-change-transform dark:border-[#222226] dark:bg-[#121214]"
        >
          {/* Card Header */}
          <div className="flex items-start justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-[#222226]">
            <div className="flex min-w-0 items-start gap-2">
              {stepIndex > 0 && (
                <button
                  type="button"
                  onClick={handlePrev}
                  aria-label={t("questions.prevAria")}
                  className="mt-0.5 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-500 transition-transform duration-100 hover:bg-zinc-100 hover:text-zinc-900 active:scale-[0.985] dark:text-[#A1A1AA] dark:hover:bg-[#1A1A1E] dark:hover:text-[#FAFAFA]"
                >
                  <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
                </button>
              )}
              <h3 className="text-sm leading-snug font-medium tracking-tight text-zinc-900 dark:text-[#FAFAFA]">
                {current.question}
              </h3>
            </div>

            <div className="flex shrink-0 items-center gap-2 pt-0.5">
              <span className="text-xs text-zinc-500 tabular-nums dark:text-[#A1A1AA]">
                {stepIndex + 1} dari {total}
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label={t("questions.closeAria")}
                title={t("common.close")}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-transform duration-100 hover:bg-zinc-100 hover:text-zinc-900 active:scale-[0.985] dark:text-[#71717A] dark:hover:bg-[#1A1A1E] dark:hover:text-[#FAFAFA]"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Animated Step Body — GPU translateX + opacity only */}
          <div className="overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={`${batch.batchId}-${current.id}-${stepIndex}`}
                initial={{ opacity: 0, x: direction * 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: direction * -16 }}
                transition={{ duration: 0.2, ease: EASE_ENTER }}
                className="will-change-transform"
              >
                {/* Options List */}
                <div className="divide-y divide-zinc-200 dark:divide-[#222226]">
                  {current.options.map((option, idx) => {
                    const isFlashing = highlightedIdx === idx;
                    const wasPicked =
                      !isFlashing &&
                      prevSelected &&
                      !prevSelected.isCustom &&
                      prevSelected.answer === option;

                    return (
                      <button
                        key={`${current.id}-opt-${idx}`}
                        type="button"
                        onClick={() => commitAnswer(option, false, idx)}
                        className={`flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left transition-transform duration-100 active:scale-[0.985] ${
                          isFlashing
                            ? "bg-zinc-200/80 dark:bg-zinc-800/80"
                            : wasPicked
                              ? "bg-zinc-100 dark:bg-[#1A1A1E]"
                              : "hover:bg-zinc-50 dark:hover:bg-[#1A1A1E]"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-3">
                          <span
                            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-xs font-medium tabular-nums ${
                              isFlashing || wasPicked
                                ? "border-zinc-400 bg-zinc-900 text-zinc-50 dark:border-zinc-600 dark:bg-zinc-100 dark:text-zinc-950"
                                : "border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
                            }`}
                          >
                            {idx + 1}
                          </span>
                          <span className="text-[13.5px] leading-snug text-zinc-900 dark:text-[#FAFAFA]">
                            {option}
                          </span>
                        </span>

                        {(isFlashing || wasPicked) && (
                          <Check
                            className="h-3.5 w-3.5 shrink-0 text-zinc-900 dark:text-[#FAFAFA]"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Custom Input Row */}
                {allowCustom && (
                  <div
                    className={`flex items-center gap-3 border-t border-zinc-200 px-4 py-2.5 dark:border-[#222226] ${
                      highlightedIdx === "custom"
                        ? "bg-zinc-200/80 dark:bg-zinc-800/80"
                        : "bg-transparent"
                    }`}
                  >
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center text-zinc-400 dark:text-[#71717A]">
                      <Pencil className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                    </span>
                    <input
                      ref={inputRef}
                      type="text"
                      value={customDraft}
                      onChange={(e) => setCustomDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleCustomSubmit();
                        }
                      }}
                      placeholder={t("questions.customPlaceholder")}
                      aria-label={t("questions.customAria")}
                      className="min-w-0 flex-1 bg-transparent text-[13.5px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-[#FAFAFA] dark:placeholder:text-[#71717A]"
                    />
                    <button
                      type="button"
                      onClick={handleCustomSubmit}
                      disabled={!hasCustomText}
                      aria-label={t("questions.submitAria")}
                      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-zinc-900 text-zinc-50 transition-transform duration-150 active:scale-[0.985] dark:bg-[#FAFAFA] dark:text-[#0A0A0B] ${
                        hasCustomText
                          ? "cursor-pointer scale-100 opacity-100"
                          : "pointer-events-none scale-90 opacity-0"
                      }`}
                    >
                      <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.2} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
});
