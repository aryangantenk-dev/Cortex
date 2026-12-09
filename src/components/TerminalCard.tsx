"use client";

import { useI18n } from "@/components/LocaleProvider";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Copy, FileCode2 } from "lucide-react";
import type { ToolExecution } from "@/lib/types";
import { applyCarriageReturns, stripAnsi } from "@/lib/webcontainer";

type CompatExecution = ToolExecution & {
  error?: string;
  lineCount?: number;
  lines?: number;
};

interface TerminalCardProps {
  execution: ToolExecution;
}

function formatDuration(ms?: number): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function TerminalCard({ execution }: TerminalCardProps) {
  const exec = execution as CompatExecution;
  const isWriteFile = exec.name === "write_file";
  const isRunning = exec.status === "running";
  const isError =
    exec.status === "error" ||
    (typeof exec.exitCode === "number" && exec.exitCode !== 0);

  const errorText = exec.error;
  const lineCount = exec.lineCount ?? exec.lines;

  const cleanedOutput = useMemo(() => {
    const raw = exec.output || errorText || "";
    return applyCarriageReturns(stripAnsi(raw));
  }, [exec.output, errorText]);

  const hasBody = !isWriteFile && (cleanedOutput.trim().length > 0 || isRunning);
  const [expanded, setExpanded] = useState(true);
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const outputRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (isRunning && expanded && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;
    }
  }, [cleanedOutput, isRunning, expanded]);

  const headerLabel = isWriteFile
    ? exec.path || "file"
    : exec.command || "command";

  const durationLabel = formatDuration(exec.durationMs);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const payload = isWriteFile
      ? exec.path || ""
      : `$ ${exec.command || ""}${cleanedOutput ? `\n${cleanedOutput}` : ""}`;
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 font-mono text-xs dark:border-zinc-800 dark:bg-[#0D0D0F]">
      {/* Header Row */}
      <div
        role={hasBody ? "button" : undefined}
        tabIndex={hasBody ? 0 : undefined}
        onClick={hasBody ? () => setExpanded((prev) => !prev) : undefined}
        onKeyDown={
          hasBody
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setExpanded((prev) => !prev);
                }
              }
            : undefined
        }
        className={`flex items-center justify-between gap-2.5 px-3.5 py-2.5 ${
          hasBody && expanded
            ? "border-b border-zinc-200 dark:border-zinc-800"
            : ""
        } ${hasBody ? "cursor-pointer select-none" : ""}`}
      >
        {/* Left: $ <command> or filename */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isWriteFile ? (
            <FileCode2
              className="h-3.5 w-3.5 shrink-0 text-zinc-500"
              strokeWidth={1.7}
              aria-hidden="true"
            />
          ) : (
            <span className="shrink-0 select-none text-zinc-500">$</span>
          )}
          <span
            className="truncate text-[12px] text-zinc-800 dark:text-zinc-200"
            title={headerLabel}
          >
            {headerLabel}
          </span>
          {isWriteFile && typeof lineCount === "number" && lineCount > 0 && (
            <span className="hidden shrink-0 text-[11px] text-zinc-500 sm:inline">
              {lineCount} lines
            </span>
          )}
        </div>

        {/* Right: Status badge + duration + copy + chevron */}
        <div className="flex shrink-0 items-center gap-2">
          {durationLabel && !isRunning && (
            <span className="hidden text-[10.5px] tabular-nums text-zinc-500 sm:inline">
              {durationLabel}
            </span>
          )}

          {isRunning ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-300/80 bg-zinc-100 px-2 py-0.5 text-[10.5px] font-medium text-zinc-600 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-300">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-zinc-400" />
              {t("terminal.running")}
            </span>
          ) : isError ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-red-300/60 bg-red-50 px-2 py-0.5 text-[10.5px] font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-400">
              <span className="h-1.5 w-1.5 rounded-full bg-red-500/80" />
              {t("terminal.exitCode", { code: typeof exec.exitCode === "number" ? exec.exitCode : 1 })}
            </span>
          ) : isWriteFile ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/60 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-400/90">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80" />
              {t("terminal.saved")}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/60 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-400/90">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80" />
              {t("terminal.exitCode", { code: exec.exitCode ?? 0 })}
            </span>
          )}

          <button
            type="button"
            onClick={handleCopy}
            aria-label={t("terminal.copyOutput")}
            title={t("common.copy")}
            className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-500" strokeWidth={2.2} />
            ) : (
              <Copy className="h-3 w-3" strokeWidth={1.7} />
            )}
          </button>

          {hasBody && (
            <ChevronDown
              className={`h-3.5 w-3.5 text-zinc-500 transition-transform duration-150 ${
                expanded ? "rotate-180" : ""
              }`}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          )}
        </div>
      </div>

      {/* Scrollable Output Area */}
      {hasBody && expanded && (
        <pre
          ref={outputRef}
          className="editorial-scroll max-h-[200px] overflow-x-auto overflow-y-auto px-3.5 py-2.5 text-[11.5px] leading-[1.6] whitespace-pre-wrap break-words text-zinc-700 dark:text-zinc-300"
        >
          {cleanedOutput || (
            <span className="text-zinc-500">Waiting for output...</span>
          )}
        </pre>
      )}

      {/* Error line for failed write_file */}
      {isWriteFile && isError && (errorText || cleanedOutput) && (
        <div className="border-t border-zinc-200 px-3.5 py-2 text-[11.5px] text-red-600 dark:border-zinc-800 dark:text-red-400">
          {errorText || cleanedOutput}
        </div>
      )}
    </div>
  );
}
