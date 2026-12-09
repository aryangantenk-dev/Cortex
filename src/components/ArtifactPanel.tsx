"use client";

import { useI18n } from "@/components/LocaleProvider";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import hljs from "highlight.js/lib/common";
import {
  Check,
  ChevronDown,
  Code2,
  Copy,
  Download,
  Eye,
  Maximize2,
  Minimize2,
  RotateCw,
  X,
} from "lucide-react";
import {
  buildPreviewSrcDoc,
  formatLanguageLabel,
  slugifyFilename,
} from "@/lib/artifacts";
import { pluralize } from "@/lib/dates";
import { EASE_OUT, SPRING_SEGMENT, TRANSITION_PANEL } from "@/lib/motion";
import type { Artifact, ThemeMode } from "@/lib/types";

interface ArtifactPanelProps {
  artifact: Artifact | null;
  allArtifacts: Artifact[];
  theme: ThemeMode;
  onSelectArtifact: (artifact: Artifact) => void;
  onClose: () => void;
}

type ViewTab = "preview" | "code";

export function ArtifactPanel({
  artifact,
  allArtifacts,
  theme,
  onSelectArtifact,
  onClose,
}: ArtifactPanelProps) {
  const [tab, setTab] = useState<ViewTab>(artifact?.previewable ? "preview" : "code");
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [panelWidthPct, setPanelWidthPct] = useState(42);
  const isResizingRef = useRef(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const prevArtifactIdRef = useRef<string | null>(null);

  // Switch cleanly to preview when opening a previewable artifact
  useEffect(() => {
    if (!artifact) {
      prevArtifactIdRef.current = null;
      return;
    }
    if (artifact.id !== prevArtifactIdRef.current) {
      prevArtifactIdRef.current = artifact.id;
      setTab(artifact.previewable ? "preview" : "code");
      setSwitcherOpen(false);
    }
  }, [artifact]);

  // Close switcher on outside click
  useEffect(() => {
    if (!switcherOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    window.addEventListener("mousedown", handleClick);
    return () => window.removeEventListener("mousedown", handleClick);
  }, [switcherOpen]);

  // Desktop horizontal drag resize
  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    isResizingRef.current = true;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      if (!isResizingRef.current) return;
      const pct = ((window.innerWidth - ev.clientX) / window.innerWidth) * 100;
      setPanelWidthPct(Math.min(68, Math.max(30, pct)));
    };

    const onUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const highlightedLines = useMemo(() => {
    if (!artifact) return [];
    try {
      const lang = artifact.language.toLowerCase();
      const result =
        lang && hljs.getLanguage(lang)
          ? hljs.highlight(artifact.content, { language: lang, ignoreIllegals: true })
          : hljs.highlightAuto(artifact.content);
      return result.value.split(/\r?\n/);
    } catch {
      return artifact.content
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .split(/\r?\n/);
    }
  }, [artifact]);

  const previewSrcDoc = useMemo(() => {
    if (!artifact || !artifact.previewable) return "";
    return buildPreviewSrcDoc(artifact, theme);
  }, [artifact, theme]);

  const handleCopy = async () => {
    if (!artifact) return;
    try {
      await navigator.clipboard.writeText(artifact.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore
    }
  };

  const handleDownload = () => {
    if (!artifact) return;
    const filename = slugifyFilename(artifact.title, artifact.language);
    const mime =
      artifact.kind === "html"
        ? "text/html;charset=utf-8"
        : artifact.kind === "svg"
          ? "image/svg+xml;charset=utf-8"
          : "text/plain;charset=utf-8";
    const blob = new Blob([artifact.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const renderInner = (active: Artifact) => {
    const filename = slugifyFilename(active.title, active.language);

    return (
      <div className="flex h-full w-full flex-col border-l border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
        {/* Top Artifact Header */}
        <header className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/75 px-3.5">
          <div className="relative min-w-0 flex-1" ref={switcherRef}>
            {allArtifacts.length > 1 ? (
              <button
                type="button"
                onClick={() => setSwitcherOpen((o) => !o)}
                aria-expanded={switcherOpen}
                className="pressable-subtle flex max-w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
              >
                <span className="truncate font-editorial text-[16px] font-medium tracking-[-0.015em] text-[var(--ink-primary)]">
                  {active.title}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] transition-transform duration-150 ${
                    switcherOpen ? "rotate-180" : ""
                  }`}
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
              </button>
            ) : (
              <div className="flex min-w-0 items-center gap-2 px-1">
                <span className="truncate font-editorial text-[16px] font-medium tracking-[-0.015em] text-[var(--ink-primary)]">
                  {active.title}
                </span>
              </div>
            )}

            <AnimatePresence>
              {switcherOpen && allArtifacts.length > 1 && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.96, y: -4 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.96, y: -4 }}
                  transition={{ duration: 0.16, ease: EASE_OUT }}
                  style={{ transformOrigin: "top left" }}
                  className="editorial-scroll absolute top-full left-0 z-30 mt-1.5 max-h-64 w-72 overflow-y-auto rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1 shadow-[var(--shadow-popover)]"
                >
                  {allArtifacts.map((item) => {
                    const selected = item.id === active.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSelectArtifact(item);
                          setSwitcherOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                          selected
                            ? "bg-[var(--accent-soft)] text-[var(--ink-primary)]"
                            : "text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium">
                            {item.title}
                            {item.version > 1 ? ` · v${item.version}` : ""}
                          </div>
                          <div className="font-code text-[10.5px] text-[var(--ink-muted)]">
                            {formatLanguageLabel(item.language)} · {pluralize(item.lineCount, "line")}
                          </div>
                        </div>
                        {selected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" strokeWidth={2} />
                        )}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Code / Preview Segmented Toggle */}
          {active.previewable && (
            <div
              role="tablist"
              aria-label={t("artifact.viewModeAria")}
              className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5"
            >
              {(["preview", "code"] as const).map((mode) => {
                const isSelected = tab === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setTab(mode)}
                    className={`relative inline-flex items-center gap-1 rounded-[6px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      isSelected
                        ? "text-[var(--ink-primary)]"
                        : "text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="artifact-view-tab"
                        transition={SPRING_SEGMENT}
                        aria-hidden="true"
                        className="absolute inset-0 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] shadow-[var(--shadow-pill)]"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-1">
                      {mode === "preview" ? (
                        <Eye className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                      ) : (
                        <Code2 className="h-3 w-3" strokeWidth={1.8} aria-hidden="true" />
                      )}
                      <span>{mode === "preview" ? t("artifact.preview") : t("artifact.code")}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Close button */}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("artifact.closeAria")}
            title={t("artifact.closeTitle")}
            className="pressable inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </header>

        {/* Sub-bar with filename badge & actions */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-1.5">
          <div className="flex min-w-0 items-center gap-2 font-code text-[11px] text-[var(--ink-muted)]">
            <span className="truncate">{filename}</span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0 tabular-nums">{pluralize(active.lineCount, "line")}</span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {tab === "preview" && active.previewable && (
              <button
                type="button"
                onClick={() => setReloadKey((k) => k + 1)}
                aria-label={t("artifact.reloadPreview")}
                title={t("artifact.reloadPreview")}
                className="pressable inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
              >
                <RotateCw className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
              </button>
            )}

            <button
              type="button"
              onClick={handleCopy}
              aria-label={t("artifact.copySourceAria")}
              title={t("artifact.copyCodeTitle")}
              className="pressable inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={2} aria-hidden="true" />
                  <span className="text-[var(--success)]">{t("common.copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                  <span>{t("common.copy")}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleDownload}
              aria-label={t("artifact.downloadFileAria", { filename })}
              title={t("artifact.downloadFileAria", { filename })}
              className="pressable inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
              <span className="hidden sm:inline">{t("common.download")}</span>
            </button>

            <button
              type="button"
              onClick={() => setExpanded((e) => !e)}
              aria-label={expanded ? t("artifact.restoreWidthAria") : t("artifact.expandAria")}
              title={expanded ? t("artifact.restoreViewTitle") : t("common.expand")}
              className="pressable hidden h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)] md:inline-flex"
            >
              {expanded ? (
                <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Artifact Body: Live Preview or Syntax-Highlighted Code */}
        <div className="relative min-h-0 flex-1 overflow-hidden bg-[var(--bg-code)]">
          {tab === "preview" && active.previewable ? (
            <iframe
              key={`${active.id}-${reloadKey}-${theme}`}
              title={t("artifact.livePreviewTitle", { title: active.title })}
              sandbox="allow-scripts"
              srcDoc={previewSrcDoc}
              className="h-full w-full border-0 bg-[var(--bg-canvas)]"
            />
          ) : (
            <div className="editorial-scroll h-full overflow-auto p-4">
              <table className="w-full border-collapse font-code text-[12.5px] leading-[1.68]">
                <tbody>
                  {highlightedLines.map((lineHtml, idx) => (
                    <tr key={idx} className="hover:bg-[var(--bg-hover)]/45">
                      <td
                        aria-hidden="true"
                        className="w-10 shrink-0 select-none pr-4 text-right align-top tabular-nums text-[var(--ink-faint)]"
                      >
                        {idx + 1}
                      </td>
                      <td className="whitespace-pre text-[var(--ink-primary)]">
                        <span
                          className="hljs"
                          dangerouslySetInnerHTML={{ __html: lineHtml || " " }}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <AnimatePresence>
      {artifact && (
        <>
          {/* Fullscreen expanded modal or mobile/tablet sheet */}
          {expanded ? (
            <motion.div
              key="artifact-expanded"
              initial={{ opacity: 0, scale: 0.985 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.985 }}
              transition={{ duration: 0.22, ease: EASE_OUT }}
              className="fixed inset-3 z-50 overflow-hidden rounded-2xl border border-[var(--border-strong)] shadow-[var(--shadow-popover)]"
            >
              {renderInner(artifact)}
            </motion.div>
          ) : (
            <>
              {/* Desktop Split-View Pane */}
              <motion.section
                key="artifact-desktop"
                aria-label={t("artifact.panelAria")}
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: `${panelWidthPct}%`, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={TRANSITION_PANEL}
                className="relative hidden h-full shrink-0 overflow-hidden md:flex"
              >
                {/* Drag resize handle */}
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={t("artifact.resizeAria")}
                  onPointerDown={handleResizeStart}
                  className="group absolute top-0 bottom-0 left-0 z-20 w-1.5 -translate-x-0.5 cursor-col-resize"
                >
                  <div className="h-full w-full transition-colors group-hover:bg-[var(--accent)]/45" />
                </div>
                {renderInner(artifact)}
              </motion.section>

              {/* Mobile overlay drawer */}
              <div className="fixed inset-0 z-50 flex md:hidden">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.18, ease: EASE_OUT }}
                  onClick={onClose}
                  className="fixed inset-0 bg-[var(--bg-scrim)]"
                />
                <motion.section
                  aria-label={t("artifact.panelAria")}
                  initial={{ x: "100%" }}
                  animate={{ x: 0 }}
                  exit={{ x: "100%" }}
                  transition={{ duration: 0.28, ease: EASE_OUT }}
                  className="relative z-10 ml-auto h-full w-full max-w-[94vw] shadow-[var(--shadow-popover)]"
                >
                  {renderInner(artifact)}
                </motion.section>
              </div>
            </>
          )}
        </>
      )}
    </AnimatePresence>
  );
}
