"use client";

import { useI18n } from "@/components/LocaleProvider";

import { memo, useMemo, useState } from "react";
import {
  Check,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import type { Conversation } from "@/lib/types";
import { AuthControls } from "@/components/AuthControls";
import { BrandMark } from "@/components/BrandMark";

interface SidebarProps {
  open: boolean;
  onClose: () => void;
  conversations: Conversation[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
  onOpenProfile?: () => void;
  profileAvatarUrl?: string;
  profileDisplayName?: string;
  onOpenSignIn: () => void;
  guestChatCount: number;
  onImportGuestChats: () => void;
}

type DateBucketKey =
  | "sidebar.groupToday"
  | "sidebar.groupYesterday"
  | "sidebar.groupPrev7"
  | "sidebar.groupPrev30"
  | "sidebar.groupOlder";

interface DateBucket {
  key: DateBucketKey;
  items: Conversation[];
}

function groupByDate(list: Conversation[]): DateBucket[] {
  const now = new Date();
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const dayMs = 86_400_000;
  const startOfYesterday = startOfToday - dayMs;
  const startOf7d = startOfToday - 7 * dayMs;
  const startOf30d = startOfToday - 30 * dayMs;

  const map: Record<DateBucketKey, Conversation[]> = {
    "sidebar.groupToday": [],
    "sidebar.groupYesterday": [],
    "sidebar.groupPrev7": [],
    "sidebar.groupPrev30": [],
    "sidebar.groupOlder": [],
  };

  for (const conv of list) {
    const ts = conv.updatedAt || conv.createdAt || 0;
    if (ts >= startOfToday) map["sidebar.groupToday"].push(conv);
    else if (ts >= startOfYesterday) map["sidebar.groupYesterday"].push(conv);
    else if (ts >= startOf7d) map["sidebar.groupPrev7"].push(conv);
    else if (ts >= startOf30d) map["sidebar.groupPrev30"].push(conv);
    else map["sidebar.groupOlder"].push(conv);
  }

  return (Object.entries(map) as Array<[DateBucketKey, Conversation[]]>)
    .filter(([, items]) => items.length > 0)
    .map(([key, items]) => ({ key, items }));
}

export const Sidebar = memo(function Sidebar({
  open,
  onClose,
  conversations,
  activeId,
  onSelect,
  onNewChat,
  onRename,
  onDelete,
  onOpenSettings,
  onOpenProfile,
  profileAvatarUrl,
  profileDisplayName,
  onOpenSignIn,
  guestChatCount,
  onImportGuestChats,
}: SidebarProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...conversations].sort(
      (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
    );
    if (!q) return sorted;
    return sorted.filter(
      (c) =>
        (c.title || "").toLowerCase().includes(q) ||
        c.messages.some((m) => (m.content || "").toLowerCase().includes(q))
    );
  }, [conversations, query]);

  const buckets = useMemo(() => groupByDate(filtered), [filtered]);

  const commitRename = (id: string) => {
    const next = editDraft.trim();
    if (next) onRename(id, next);
    setEditingId(null);
    setEditDraft("");
  };

  return (
    <>
      {/* Backdrop overlay (solid alpha, no expensive backdrop-blur) */}
      <div
        onClick={onClose}
        aria-hidden="true"
        className={`fixed inset-0 z-40 bg-black/60 transition-opacity duration-150 ${
          open ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        }`}
      />

      {/* GPU-composited Slide-over Sidebar Drawer matching exact original design */}
      <aside
        role="dialog"
        aria-label={t("sidebar.historyAria")}
        aria-hidden={!open}
        className={`fixed inset-y-0 left-0 z-50 w-[280px] max-w-[85vw] transition-transform duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform ${
          open ? "translate-x-0" : "pointer-events-none -translate-x-full"
        }`}
      >
        <div className="flex h-full w-full flex-col border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)]">
          {/* Drawer Header */}
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border-hairline)] px-3.5">
            <div className="flex items-center gap-2 text-[var(--ink-primary)]">
              <BrandMark className="h-5 w-5" />
              <span className="text-[14.5px] font-medium tracking-[-0.02em]">
                Cortex
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("sidebar.closeSidebar")}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-4 w-4" strokeWidth={1.65} />
            </button>
          </div>

          {/* New Chat + Search */}
          <div className="space-y-2 p-3">
            <button
              type="button"
              onClick={() => {
                onNewChat();
                if (typeof window !== "undefined" && window.innerWidth < 1024) {
                  onClose();
                }
              }}
              className="pressable flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[13px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)]"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.9} aria-hidden="true" />
              <span>{t("sidebar.newThread")}</span>
            </button>

            {conversations.length > 0 && (
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-faint)]"
                  strokeWidth={1.7}
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("sidebar.searchPlaceholder")}
                  aria-label={t("sidebar.searchAria")}
                  className="h-8 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-page)] pr-7 pl-8 text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)] outline-none transition-colors focus:border-[var(--border-strong)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("sidebar.clearSearch")}
                    className="absolute top-1/2 right-1.5 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-[var(--ink-faint)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Thread List */}
          <div className="editorial-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {buckets.length === 0 ? (
              <div className="px-3 py-10 text-center text-[12px] text-[var(--ink-faint)]">
                {query ? t("sidebar.noMatches") : t("sidebar.noSaved")}
              </div>
            ) : (
              <div className="space-y-4">
                {buckets.map((bucket) => (
                  <div key={bucket.key}>
                    <div className="px-2.5 pb-1 text-[10.5px] font-medium tracking-[0.02em] text-[var(--ink-faint)] uppercase">
                      {t(bucket.key)}
                    </div>
                    <div className="space-y-0.5">
                      {bucket.items.map((conv) => {
                        const isActive = conv.id === activeId;
                        const isEditing = editingId === conv.id;

                        if (isEditing) {
                          return (
                            <div
                              key={conv.id}
                              className="flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
                            >
                              <input
                                type="text"
                                value={editDraft}
                                onChange={(e) => setEditDraft(e.target.value)}
                                autoFocus
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") commitRename(conv.id);
                                  else if (e.key === "Escape") {
                                    setEditingId(null);
                                    setEditDraft("");
                                  }
                                }}
                                onBlur={() => commitRename(conv.id)}
                                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none"
                              />
                              <button
                                type="button"
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  commitRename(conv.id);
                                }}
                                aria-label={t("sidebar.saveName")}
                                className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded text-[var(--ink-secondary)] hover:bg-[var(--bg-bubble)]"
                              >
                                <Check className="h-3 w-3" strokeWidth={2.2} />
                              </button>
                            </div>
                          );
                        }

                        return (
                          <div
                            key={conv.id}
                            className={`group flex items-center justify-between gap-1 rounded-lg px-2.5 py-1.5 transition-colors ${
                              isActive
                                ? "bg-[var(--bg-bubble)] text-[var(--ink-primary)]"
                                : "text-[var(--ink-muted)] hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                onSelect(conv.id);
                                if (
                                  typeof window !== "undefined" &&
                                  window.innerWidth < 1024
                                ) {
                                  onClose();
                                }
                              }}
                              className="min-w-0 flex-1 cursor-pointer truncate text-left text-[13px] font-medium"
                              title={!conv.title ? t("sidebar.untitled") : conv.title === "New thread" ? t("sidebar.newThread") : conv.title}
                            >
                              {!conv.title ? t("sidebar.untitled") : conv.title === "New thread" ? t("sidebar.newThread") : conv.title}
                            </button>

                            <div
                              className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
                                isActive
                                  ? "opacity-100"
                                  : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingId(conv.id);
                                  setEditDraft(conv.title || "");
                                }}
                                aria-label={t("sidebar.renameAria", { title: !conv.title ? t("sidebar.threadFallback") : conv.title === "New thread" ? t("sidebar.newThread") : conv.title })}
                                title={t("sidebar.rename")}
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--ink-faint)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink-primary)]"
                              >
                                <Pencil className="h-3 w-3" strokeWidth={1.65} />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDelete(conv.id);
                                }}
                                aria-label={t("sidebar.deleteAria", { title: !conv.title ? t("sidebar.threadFallback") : conv.title === "New thread" ? t("sidebar.newThread") : conv.title })}
                                title={t("sidebar.delete")}
                                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded text-[var(--ink-faint)] hover:bg-[var(--bg-subtle)] hover:text-red-400"
                              >
                                <Trash2 className="h-3 w-3" strokeWidth={1.65} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer Settings Button + Google OAuth Account */}
          <div className="shrink-0 space-y-2 border-t border-[var(--border-hairline)] p-2.5">
            <button
              type="button"
              onClick={() => {
                onOpenSettings();
                if (typeof window !== "undefined" && window.innerWidth < 1024) {
                  onClose();
                }
              }}
              className="pressable flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-surface)] hover:text-[var(--ink-primary)]"
            >
              <Settings2 className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
              <span>{t("sidebar.settings")}</span>
            </button>

            <AuthControls
              variant="sidebar"
              onOpenSignIn={onOpenSignIn}
              onOpenProfile={onOpenProfile}
              profileAvatarUrl={profileAvatarUrl}
              profileDisplayName={profileDisplayName}
              guestChatCount={guestChatCount}
              onImportGuestChats={onImportGuestChats}
            />
          </div>
        </div>
      </aside>
    </>
  );
});
