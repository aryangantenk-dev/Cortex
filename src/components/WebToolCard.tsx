"use client";

import { useI18n } from "@/components/LocaleProvider";

import { useState } from "react";
import { ChevronDown, ExternalLink, Globe, Search } from "lucide-react";
import type { ToolExecution } from "@/lib/types";

interface SearchSourceItem {
  title: string;
  url: string;
  snippet?: string;
  hostname?: string;
}

type CompatWebExecution = ToolExecution & {
  error?: string;
  query?: string;
  url?: string;
  fetchedTitle?: string;
  searchResults?: SearchSourceItem[];
};

interface WebToolCardProps {
  execution: ToolExecution;
}

function isSafeHttpUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function getHostname(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return raw;
  }
}

export function WebToolCard({ execution }: WebToolCardProps) {
  const exec = execution as CompatWebExecution;
  const isSearch = exec.name === "web_search";
  const isRunning = exec.status === "running";
  const isError = exec.status === "error";
  const results = exec.searchResults ?? [];
  const errMsg = exec.error || (isError ? exec.output : undefined);
  const hasDetails =
    (isSearch && results.length > 0) ||
    (!isSearch && Boolean(exec.fetchedTitle || exec.output)) ||
    Boolean(isError && errMsg);

  const { t, fmt } = useI18n();
  const [expanded, setExpanded] = useState(false);

  const label = isSearch
    ? exec.query || t("webTool.webSearch")
    : exec.url
    ? getHostname(exec.url)
    : t("webTool.fetchPage");

  const statusText = isRunning
    ? isSearch
      ? t("webTool.searching")
      : t("webTool.reading")
    : isError
    ? t("webTool.failed")
    : isSearch
    ? t(results.length === 1 ? "webTool.sourceOne" : "webTool.sourceMany", {
        count: fmt.number(results.length),
      })
    : t("webTool.fetched");

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-zinc-200 bg-zinc-50 text-xs dark:border-zinc-800 dark:bg-[#0D0D0F]">
      <div
        role={hasDetails ? "button" : undefined}
        tabIndex={hasDetails ? 0 : undefined}
        onClick={hasDetails ? () => setExpanded((prev) => !prev) : undefined}
        onKeyDown={
          hasDetails
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setExpanded((prev) => !prev);
                }
              }
            : undefined
        }
        className={`flex items-center justify-between gap-2.5 px-3.5 py-2.5 ${
          hasDetails && expanded
            ? "border-b border-zinc-200 dark:border-zinc-800"
            : ""
        } ${hasDetails ? "cursor-pointer select-none" : ""}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {isSearch ? (
            <Search className="h-3.5 w-3.5 shrink-0 text-zinc-500" strokeWidth={1.7} />
          ) : (
            <Globe className="h-3.5 w-3.5 shrink-0 text-zinc-500" strokeWidth={1.7} />
          )}
          <span className="truncate font-mono text-[12px] text-zinc-800 dark:text-zinc-200">
            {label}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium ${
              isRunning
                ? "border-zinc-300/80 bg-zinc-100 text-zinc-600 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-300"
                : isError
                ? "border-red-300/60 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-400"
                : "border-emerald-300/60 bg-emerald-50 text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-400/90"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isRunning
                  ? "animate-pulse bg-zinc-400"
                  : isError
                  ? "bg-red-500/80"
                  : "bg-emerald-500/80"
              }`}
            />
            {statusText}
          </span>

          {hasDetails && (
            <ChevronDown
              className={`h-3.5 w-3.5 text-zinc-500 transition-transform duration-150 ${
                expanded ? "rotate-180" : ""
              }`}
              strokeWidth={1.75}
            />
          )}
        </div>
      </div>

      {hasDetails && expanded && (
        <div className="editorial-scroll max-h-[200px] overflow-y-auto px-3.5 py-2.5">
          {isError && errMsg ? (
            <p className="font-mono text-[11.5px] text-red-600 dark:text-red-400">
              {errMsg}
            </p>
          ) : isSearch ? (
            <ul className="space-y-2">
              {results.map((item, idx) => {
                const safe = isSafeHttpUrl(item.url);
                const host = item.hostname || getHostname(item.url);
                return (
                  <li key={`${item.url}-${idx}`} className="text-[12px] leading-snug">
                    {safe ? (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="group inline-flex items-center gap-1 font-medium text-zinc-800 hover:text-zinc-950 hover:underline dark:text-zinc-200 dark:hover:text-white"
                      >
                        <span className="line-clamp-1">{item.title || host}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-50 group-hover:opacity-100" />
                      </a>
                    ) : (
                      <span className="font-medium text-zinc-800 dark:text-zinc-200">
                        {item.title || host}
                      </span>
                    )}
                    <div className="font-mono text-[10.5px] text-zinc-500">{host}</div>
                    {item.snippet && (
                      <p className="mt-0.5 line-clamp-2 text-[11.5px] text-zinc-600 dark:text-zinc-400">
                        {item.snippet}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="space-y-1 text-[12px]">
              {exec.fetchedTitle && (
                <div className="font-medium text-zinc-800 dark:text-zinc-200">
                  {exec.fetchedTitle}
                </div>
              )}
              {isSafeHttpUrl(exec.url) && (
                <a
                  href={exec.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-500 hover:text-zinc-300 hover:underline"
                >
                  <span className="truncate">{exec.url}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              )}
              {exec.output && (
                <p className="line-clamp-4 pt-1 text-[11.5px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {exec.output}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
