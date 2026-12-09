"use client";

import { useI18n } from "@/components/LocaleProvider";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type TouchEvent as ReactTouchEvent,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Check,
  ChevronDown,
  Code2,
  Eye,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { EASE_OUT } from "@/lib/motion";
import { CURATED_MODELS, getModelDisplayLabel } from "@/lib/types";

type FilterCategory = "all" | "flagship" | "fast" | "reasoning";

interface CuratedLike {
  id: string;
  label: string;
  tag?: string;
  contextWindow?: string;
  supportsReasoning?: boolean;
  isFast?: boolean;
}

interface ModelEntry {
  id: string;
  label: string;
  shortLabel: string;
  tag: string;
  contextWindow: string;
  supportsReasoning: boolean;
  isFast: boolean;
  isFlagship: boolean;
  isVision: boolean;
  isCoding: boolean;
  group: "Flagship" | "Reasoning & Specialized" | "Fast" | "Other";
}

interface PopoverCoords {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
  origin: "top" | "bottom";
}

export interface ModelPickerProps {
  selectedModel: string;
  modelLabel?: string;
  availableModels: string[];
  onSelectModel: (modelId: string) => void;
  variant?: "pill" | "field";
  placement?: "top" | "bottom";
  disabled?: boolean;
  isRefreshing?: boolean;
  onRefreshModels?: () => void;
  onOpenSettings?: () => void;
  ariaLabel?: string;
}

const FILTER_OPTIONS: ReadonlyArray<{
  id: FilterCategory;
  labelKey:
    | "modelPicker.filterAll"
    | "modelPicker.filterFlagship"
    | "modelPicker.filterFast"
    | "modelPicker.filterReasoning";
}> = [
  { id: "all", labelKey: "modelPicker.filterAll" },
  { id: "flagship", labelKey: "modelPicker.filterFlagship" },
  { id: "fast", labelKey: "modelPicker.filterFast" },
  { id: "reasoning", labelKey: "modelPicker.filterReasoning" },
];

const GROUP_LABEL_KEYS: Record<
  ModelEntry["group"],
  | "modelPicker.groupFlagship"
  | "modelPicker.groupReasoning"
  | "modelPicker.groupFast"
  | "modelPicker.groupOther"
> = {
  Flagship: "modelPicker.groupFlagship",
  "Reasoning & Specialized": "modelPicker.groupReasoning",
  Fast: "modelPicker.groupFast",
  Other: "modelPicker.groupOther",
};

const GROUP_ORDER: ReadonlyArray<ModelEntry["group"]> = [
  "Flagship",
  "Reasoning & Specialized",
  "Fast",
  "Other",
];

function stripVendorPrefix(id: string): string {
  const slashIdx = id.lastIndexOf("/");
  const slug = slashIdx >= 0 ? id.slice(slashIdx + 1) : id;
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^\d+(\.\d+)?[bmkt]?$/i.test(part)) return part.toUpperCase();
      if (part.toLowerCase() === "vl" || part.toLowerCase() === "glm") {
        return part.toUpperCase();
      }
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

export function formatPillModelLabel(label: string): string {
  return label
    .replace(/\s+\d+(\.\d+)?[BMT]\b/g, "")
    .replace(/\s+E\d+B\b/gi, "")
    .replace(/\s+Preview$/i, "")
    .trim();
}

function buildModelEntries(availableModels: string[], selectedModel: string): ModelEntry[] {
  const curatedList = CURATED_MODELS as readonly CuratedLike[];
  const curatedMap = new Map<string, CuratedLike>();
  for (const item of curatedList) {
    curatedMap.set(item.id, item);
  }

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  const availableSet = new Set(availableModels);

  for (const item of curatedList) {
    if (availableSet.size === 0 || availableSet.has(item.id)) {
      orderedIds.push(item.id);
      seen.add(item.id);
    }
  }

  for (const id of availableModels) {
    if (!seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }

  if (selectedModel && !seen.has(selectedModel)) {
    orderedIds.unshift(selectedModel);
    seen.add(selectedModel);
  }

  return orderedIds.map((id) => {
    const meta = curatedMap.get(id);
    const rawLabel = meta?.label || getModelDisplayLabel(id) || stripVendorPrefix(id);
    const label = rawLabel.includes("/") ? stripVendorPrefix(rawLabel) : rawLabel;
    const tag = meta?.tag || "General";
    const lowerTag = tag.toLowerCase();
    const isFlagship = lowerTag.includes("flagship") || lowerTag.includes("preview");
    const isFast = Boolean(meta?.isFast) || lowerTag.includes("fast");
    const supportsReasoning =
      meta?.supportsReasoning !== undefined
        ? Boolean(meta.supportsReasoning)
        : lowerTag.includes("reasoning");
    const isVision = lowerTag.includes("vision") || /\bvl\b/i.test(label);
    const isCoding = lowerTag.includes("coding") || lowerTag.includes("code");

    let group: ModelEntry["group"] = "Other";
    if (meta) {
      if (isFlagship) {
        group = "Flagship";
      } else if (isFast) {
        group = "Fast";
      } else {
        group = "Reasoning & Specialized";
      }
    }

    return {
      id,
      label,
      shortLabel: formatPillModelLabel(label),
      tag,
      contextWindow: meta?.contextWindow || "",
      supportsReasoning,
      isFast,
      isFlagship,
      isVision,
      isCoding,
      group,
    };
  });
}

function ModelTagIcon({ entry }: { entry: ModelEntry }) {
  if (entry.isVision) {
    return <Eye className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.6} />;
  }
  if (entry.isCoding) {
    return <Code2 className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.6} />;
  }
  if (entry.isFast) {
    return <Zap className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.6} />;
  }
  if (entry.isFlagship) {
    return (
      <Sparkles className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" strokeWidth={1.6} />
    );
  }
  return null;
}

export function ModelPicker({
  selectedModel,
  modelLabel,
  availableModels,
  onSelectModel,
  variant = "pill",
  placement = "top",
  disabled = false,
  isRefreshing = false,
  onRefreshModels,
  onOpenSettings,
  ariaLabel,
}: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const { t, fmt } = useI18n();
  const resolvedAriaLabel = ariaLabel ?? t("modelPicker.selectModel");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterCategory>("all");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);
  const [dragOffset, setDragOffset] = useState(0);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const touchStartYRef = useRef<number | null>(null);

  useEffect(() => {
    setMounted(true);
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  const allEntries = useMemo(
    () => buildModelEntries(availableModels, selectedModel),
    [availableModels, selectedModel]
  );

  const activeEntry = useMemo(
    () => allEntries.find((m) => m.id === selectedModel) ?? allEntries[0],
    [allEntries, selectedModel]
  );

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allEntries.filter((entry) => {
      if (filter === "flagship" && !entry.isFlagship) return false;
      if (filter === "fast" && !entry.isFast) return false;
      if (filter === "reasoning" && !entry.supportsReasoning) return false;
      if (!q) return true;
      return (
        entry.label.toLowerCase().includes(q) ||
        entry.tag.toLowerCase().includes(q) ||
        entry.contextWindow.toLowerCase().includes(q)
      );
    });
  }, [allEntries, filter, search]);

  const showGroups = filter === "all" && search.trim().length === 0;

  const groupedSections = useMemo(() => {
    if (!showGroups) {
      return [{ label: null as string | null, items: filteredEntries }];
    }
    return GROUP_ORDER.map((groupName) => ({
      label: t(GROUP_LABEL_KEYS[groupName]),
      items: filteredEntries.filter((e) => e.group === groupName),
    })).filter((section) => section.items.length > 0);
  }, [filteredEntries, showGroups, t]);

  const flatRenderedOrder = useMemo(
    () => groupedSections.flatMap((s) => s.items),
    [groupedSections]
  );

  const closePicker = useCallback(() => {
    setOpen(false);
    setDragOffset(0);
    touchStartYRef.current = null;
  }, []);

  const updatePopoverPosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const gap = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const desiredWidth =
      variant === "field" ? Math.max(rect.width, 320) : 344;
    const width = Math.min(desiredWidth, vw - margin * 2);
    const rawLeft = variant === "field" ? rect.left : rect.left;
    const left = Math.max(margin, Math.min(rawLeft, vw - width - margin));

    const spaceAbove = rect.top - margin - gap;
    const spaceBelow = vh - rect.bottom - margin - gap;

    let useTop = placement === "top";
    if (useTop && spaceAbove < 280 && spaceBelow > spaceAbove) {
      useTop = false;
    } else if (!useTop && spaceBelow < 280 && spaceAbove > spaceBelow) {
      useTop = true;
    }

    if (useTop) {
      setCoords({
        left,
        width,
        bottom: vh - rect.top + gap,
        maxHeight: Math.min(440, Math.max(220, spaceAbove)),
        origin: "bottom",
      });
    } else {
      setCoords({
        left,
        width,
        top: rect.bottom + gap,
        maxHeight: Math.min(440, Math.max(220, spaceBelow)),
        origin: "top",
      });
    }
  }, [placement, variant]);

  // Reset search/filter & position when opening
  useEffect(() => {
    if (!open) return;
    setSearch("");
    setFilter("all");
    setDragOffset(0);

    if (!isMobile) {
      updatePopoverPosition();
    }

    const idx = allEntries.findIndex((e) => e.id === selectedModel);
    setHighlightedIndex(idx >= 0 ? idx : 0);

    const frame = requestAnimationFrame(() => {
      if (!isMobile) {
        searchInputRef.current?.focus({ preventScroll: true });
      }
      const activeRow = listRef.current?.querySelector<HTMLElement>(
        '[data-selected="true"]'
      );
      activeRow?.scrollIntoView({ block: "nearest" });
    });

    return () => cancelAnimationFrame(frame);
  }, [open, isMobile, updatePopoverPosition, allEntries, selectedModel]);

  // Keep highlighted index in bounds when filtering
  useEffect(() => {
    if (!open) return;
    setHighlightedIndex((prev) => {
      if (flatRenderedOrder.length === 0) return 0;
      const selIdx = flatRenderedOrder.findIndex((e) => e.id === selectedModel);
      if (prev >= flatRenderedOrder.length) return selIdx >= 0 ? selIdx : 0;
      return prev;
    });
  }, [flatRenderedOrder, open, selectedModel]);

  // Reposition desktop popover on resize / scroll
  useEffect(() => {
    if (!open || isMobile) return;
    const onReflow = () => updatePopoverPosition();
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    return () => {
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
  }, [open, isMobile, updatePopoverPosition]);

  // Outside pointer down dismiss on desktop + Escape key capture
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePicker();
        triggerRef.current?.focus();
      }
    };

    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (isMobile) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      closePicker();
    };

    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onPointerDown, true);
    };
  }, [open, isMobile, closePicker]);

  const handleSelect = useCallback(
    (modelId: string) => {
      onSelectModel(modelId);
      closePicker();
      if (!isMobile) {
        triggerRef.current?.focus();
      }
    },
    [onSelectModel, closePicker, isMobile]
  );

  const handleListKeyDown = useCallback(
    (e: ReactKeyboardEvent) => {
      if (flatRenderedOrder.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          const next = (prev + 1) % flatRenderedOrder.length;
          const el = listRef.current?.querySelector<HTMLElement>(
            `[data-index="${next}"]`
          );
          el?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightedIndex((prev) => {
          const next =
            (prev - 1 + flatRenderedOrder.length) % flatRenderedOrder.length;
          const el = listRef.current?.querySelector<HTMLElement>(
            `[data-index="${next}"]`
          );
          el?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "Enter") {
        e.preventDefault();
        const chosen = flatRenderedOrder[highlightedIndex];
        if (chosen) handleSelect(chosen.id);
      }
    },
    [flatRenderedOrder, highlightedIndex, handleSelect]
  );

  // Smooth pull-down gesture on mobile bottom sheet header
  const handleTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };

  const handleTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null) return;
    const delta = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (delta > 0) {
      setDragOffset(delta);
    }
  };

  const handleTouchEnd = () => {
    if (dragOffset > 72) {
      closePicker();
    } else {
      setDragOffset(0);
    }
    touchStartYRef.current = null;
  };

  const displayShort =
    activeEntry?.shortLabel ||
    (modelLabel ? formatPillModelLabel(modelLabel) : stripVendorPrefix(selectedModel));
  const displayFull =
    activeEntry?.label || modelLabel || stripVendorPrefix(selectedModel);

  let runningIndex = 0;

  const pickerBody = (
    <div
      onKeyDown={handleListKeyDown}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Mobile grab handle & sheet header */}
      {isMobile && (
        <div
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          className="shrink-0 touch-none select-none pt-2.5 pb-1"
        >
          <div className="mx-auto mb-2.5 h-1 w-9 rounded-full bg-zinc-400/50 dark:bg-zinc-700" />
          <div className="flex items-center justify-between px-4 pb-2">
            <div className="flex items-center gap-2">
              <span className="text-[14px] font-medium tracking-[-0.015em] text-[var(--ink-primary)]">
                {t("modelPicker.selectModel")}
              </span>
              <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-page)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--ink-muted)]">
                {allEntries.length}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {onRefreshModels && (
                <button
                  type="button"
                  onClick={onRefreshModels}
                  disabled={isRefreshing}
                  aria-label={t("modelPicker.refreshModels")}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-40"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
                    strokeWidth={1.7}
                  />
                </button>
              )}
              <button
                type="button"
                onClick={closePicker}
                aria-label={t("modelPicker.closeSelector")}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-4 w-4" strokeWidth={1.75} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Search & monochrome filter chips */}
      <div
        className={`shrink-0 border-b border-[var(--border-hairline)] ${
          isMobile ? "px-4 pb-3" : "p-2.5"
        }`}
      >
        <div className="relative flex items-center">
          <Search
            className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--ink-muted)]"
            strokeWidth={1.7}
            aria-hidden="true"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("modelPicker.filterPlaceholder")}
            aria-label={t("modelPicker.filterAria")}
            className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-page)] pr-7 pl-8 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--border-strong)] focus:outline-none"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              aria-label={t("modelPicker.clearSearch")}
              className="absolute right-1.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-3 w-3" strokeWidth={1.8} />
            </button>
          )}
        </div>

        <div className="mt-2 flex items-center gap-1 overflow-x-auto">
          {FILTER_OPTIONS.map((opt) => {
            const active = filter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`shrink-0 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-950"
                    : "border border-[var(--border-hairline)] bg-transparent text-[var(--ink-muted)] hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {t(opt.labelKey)}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable custom listbox */}
      <div
        ref={listRef}
        role="listbox"
        aria-label={t("modelPicker.availableModelsAria")}
        className={`editorial-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain ${
          isMobile ? "px-2.5 py-2" : "p-1.5"
        }`}
      >
        {flatRenderedOrder.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
            <p className="text-[12.5px] text-[var(--ink-muted)]">
              {t("modelPicker.noMatch")}
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setFilter("all");
              }}
              className="rounded-md border border-[var(--border-hairline)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
            >
              {t("modelPicker.resetFilter")}
            </button>
          </div>
        ) : (
          groupedSections.map((section, sIdx) => (
            <div key={section.label ?? "all"} className={sIdx > 0 ? "mt-2" : ""}>
              {section.label && (
                <div className="px-2.5 pt-1 pb-1 text-[10px] font-medium tracking-[0.07em] text-[var(--ink-muted)] uppercase">
                  {section.label}
                </div>
              )}
              <div className="flex flex-col gap-0.5">
                {section.items.map((entry) => {
                  const idx = runningIndex++;
                  const isSelected = entry.id === selectedModel;
                  const isHighlighted = !isMobile && idx === highlightedIndex;

                  return (
                    <button
                      key={entry.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-selected={isSelected ? "true" : "false"}
                      data-index={idx}
                      onMouseEnter={() => {
                        if (!isMobile) setHighlightedIndex(idx);
                      }}
                      onClick={() => handleSelect(entry.id)}
                      className={`group flex w-full items-center justify-between gap-3 rounded-xl border text-left transition-colors ${
                        isMobile ? "min-h-[52px] px-3 py-2.5" : "px-2.5 py-2"
                      } ${
                        isSelected
                          ? "border-[var(--border-strong)] bg-[var(--bg-bubble)]"
                          : isHighlighted
                          ? "border-transparent bg-[var(--bg-bubble)]/80"
                          : "border-transparent bg-transparent hover:bg-[var(--bg-bubble)]/60"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`truncate font-medium tracking-[-0.01em] ${
                              isMobile ? "text-[14px]" : "text-[13px]"
                            } ${
                              isSelected
                                ? "text-[var(--ink-primary)]"
                                : "text-[var(--ink-secondary)] group-hover:text-[var(--ink-primary)]"
                            }`}
                          >
                            {entry.label}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                          <ModelTagIcon entry={entry} />
                          <span className="truncate">{entry.tag}</span>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2.5">
                        {entry.contextWindow && (
                          <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-page)] px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-[var(--ink-muted)]">
                            {entry.contextWindow}
                          </span>
                        )}
                        <span
                          aria-hidden="true"
                          className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border transition-colors ${
                            isSelected
                              ? "border-zinc-900 bg-zinc-900 text-zinc-50 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950"
                              : "border-[var(--border-strong)] bg-transparent text-transparent"
                          }`}
                        >
                          <Check className="h-2.5 w-2.5" strokeWidth={3} />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Subtle footer action */}
      {(onOpenSettings || (onRefreshModels && !isMobile)) && (
        <div
          className={`flex shrink-0 items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--bg-page)]/50 px-3 py-2 ${
            isMobile ? "pb-[max(0.75rem,env(safe-area-inset-bottom))]" : ""
          }`}
        >
          <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">
            {t("modelPicker.modelsCount", { shown: fmt.number(filteredEntries.length), total: fmt.number(allEntries.length) })}
          </span>
          {onOpenSettings ? (
            <button
              type="button"
              onClick={() => {
                closePicker();
                onOpenSettings();
              }}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
            >
              <SlidersHorizontal className="h-3 w-3" strokeWidth={1.7} />
              {t("modelPicker.parameters")}
            </button>
          ) : onRefreshModels ? (
            <button
              type="button"
              onClick={onRefreshModels}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-40"
            >
              <RefreshCw
                className={`h-3 w-3 ${isRefreshing ? "animate-spin" : ""}`}
                strokeWidth={1.7}
              />
              {isRefreshing ? t("modelPicker.refreshing") : t("modelPicker.refreshList")}
            </button>
          ) : null}
        </div>
      )}

      {isMobile && !onOpenSettings && (
        <div className="h-[env(safe-area-inset-bottom)] shrink-0" />
      )}
    </div>
  );

  return (
    <>
      {variant === "pill" ? (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          aria-label={resolvedAriaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          title={displayFull}
          className={`pressable inline-flex h-10 min-w-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-50 ${
            open
              ? "border-[var(--border-strong)] bg-[var(--bg-bubble)] text-[var(--ink-primary)]"
              : "border-[var(--border-hairline)] bg-[var(--bg-page)]/60 text-[var(--ink-secondary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
          }`}
        >
          <span className="max-w-[138px] truncate tracking-[-0.01em] sm:max-w-[190px]">
            {displayShort}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)] transition-transform duration-150 ${
              open ? "rotate-180" : ""
            }`}
            strokeWidth={1.7}
            aria-hidden="true"
          />
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          onClick={() => setOpen((prev) => !prev)}
          aria-label={resolvedAriaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors disabled:opacity-50 ${
            open
              ? "border-[var(--border-strong)] bg-[var(--bg-bubble)]"
              : "border-[var(--border-hairline)] bg-[var(--bg-page)] hover:border-[var(--border-strong)]"
          }`}
        >
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-medium tracking-[-0.01em] text-[var(--ink-primary)]">
              {displayFull}
            </div>
            {activeEntry?.tag && (
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--ink-muted)]">
                <ModelTagIcon entry={activeEntry} />
                <span className="truncate">{activeEntry.tag}</span>
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {activeEntry?.contextWindow && (
              <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-[var(--ink-muted)]">
                {activeEntry.contextWindow}
              </span>
            )}
            <ChevronDown
              className={`h-4 w-4 text-[var(--ink-muted)] transition-transform duration-150 ${
                open ? "rotate-180" : ""
              }`}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </div>
        </button>
      )}

      {mounted &&
        createPortal(
          <AnimatePresence>
            {open &&
              (isMobile ? (
                <div
                  key="model-sheet-root"
                  className="fixed inset-0 z-[80] flex flex-col justify-end"
                >
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16, ease: EASE_OUT }}
                    onClick={closePicker}
                    aria-hidden="true"
                    className="absolute inset-0 bg-black/72"
                  />
                  <motion.div
                    ref={panelRef}
                    role="dialog"
                    aria-modal="true"
                    aria-label={t("modelPicker.selectorAria")}
                    initial={{ y: "100%" }}
                    animate={{ y: dragOffset }}
                    exit={{ y: "100%" }}
                    transition={
                      dragOffset > 0
                        ? { duration: 0 }
                        : { duration: 0.22, ease: EASE_OUT }
                    }
                    className="relative z-10 flex max-h-[82dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-x border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[0_-16px_48px_rgba(0,0,0,0.65)]"
                  >
                    {pickerBody}
                  </motion.div>
                </div>
              ) : (
                coords && (
                  <motion.div
                    key="model-popover"
                    ref={panelRef}
                    initial={{
                      opacity: 0,
                      y: coords.origin === "bottom" ? 6 : -6,
                      scale: 0.985,
                    }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{
                      opacity: 0,
                      y: coords.origin === "bottom" ? 4 : -4,
                      scale: 0.985,
                    }}
                    transition={{ duration: 0.14, ease: EASE_OUT }}
                    style={{
                      position: "fixed",
                      left: coords.left,
                      width: coords.width,
                      top: coords.top,
                      bottom: coords.bottom,
                      maxHeight: coords.maxHeight,
                      transformOrigin:
                        coords.origin === "bottom" ? "bottom left" : "top left",
                    }}
                    className="z-[80] flex flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-[0_18px_52px_rgba(0,0,0,0.58)]"
                  >
                    {pickerBody}
                  </motion.div>
                )
              ))}
          </AnimatePresence>,
          document.body
        )}
    </>
  );
}
