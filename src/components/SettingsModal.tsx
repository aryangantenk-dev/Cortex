"use client";
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { signOut, useSession } from "next-auth/react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Globe,
  LogOut,
  RefreshCw,
  Trash2,
  User,
  type LucideIcon,
} from "lucide-react";
import { useI18n } from "@/components/LocaleProvider";
import {
  LOCALE_METADATA,
  SUPPORTED_LOCALES,
  resolveRegionFormat,
  type LocalePreference,
} from "@/lib/i18n";
import { EASE_ENTER, EASE_OUT } from "@/lib/motion";
import {
  compressAvatarFile,
  getAvatarInitial,
  isSafeAvatarUrl,
  type UserProfile,
} from "@/lib/user-profile";
import type { ReasoningEffort } from "@/lib/types";

export interface WorkspaceSettings {
  theme: "dark" | "light";
  model: string;
  reasoningEffort: ReasoningEffort;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
}

/** Extensible registry type for future Settings Hub screens (e.g. "tampilan" | "model" | "memori") */
export type SettingsSectionId = "profil" | "language";
export type SettingsView = "hub" | SettingsSectionId;

interface SettingsHubItem {
  id: SettingsSectionId;
  labelKey: "settings.profile" | "settings.language";
  icon: LucideIcon;
  getMeta?: (ctx: {
    profile: UserProfile;
    email?: string | null;
    languageMeta: string;
  }) => string | undefined;
}

const SETTINGS_HUB_ITEMS: ReadonlyArray<SettingsHubItem> = [
  {
    id: "profil",
    labelKey: "settings.profile",
    icon: User,
    getMeta: ({ profile, email }) =>
      profile.nickname.trim() || profile.fullName.trim() || email || undefined,
  },
  {
    id: "language",
    labelKey: "settings.language",
    icon: Globe,
    getMeta: ({ languageMeta }) => languageMeta,
  },
];

export interface SettingsModalProps {
  open: boolean;
  initialView?: SettingsView;
  onClose: () => void;
  settings: WorkspaceSettings;
  userProfile: UserProfile;
  onSaveProfile: (next: UserProfile) => void;
  onDeleteAccount: () => void;
  onNotify?: (message: string) => void;
  availableModels: string[];
  isRefreshingModels: boolean;
  onRefreshModels: () => void;
  onUpdateSettings: (patch: Partial<WorkspaceSettings>) => void;
  onClearConversations: () => void;
  conversationCount: number;
}

export function SettingsModal({
  open,
  initialView = "hub",
  onClose,
  userProfile,
  onSaveProfile,
  onDeleteAccount,
  onNotify,
}: SettingsModalProps) {
  const { data: session } = useSession();
  const {
    locale,
    preference,
    countryCode,
    detectedLocale,
    detectedSource,
    isDetecting,
    setPreference,
    refreshDetection,
    t,
    fmt,
  } = useI18n();
  const [previewNow] = useState(() => new Date());
  const activeLocaleMeta = LOCALE_METADATA[locale];
  const detectedLocaleMeta = LOCALE_METADATA[detectedLocale];
  const languageHubMeta =
    preference === "auto"
      ? t("language.autoMeta", { language: activeLocaleMeta.nativeName })
      : activeLocaleMeta.nativeName;
  const detectedCountryLabel = countryCode
    ? `${fmt.countryName(countryCode) ?? countryCode} (${countryCode})`
    : t("language.detectedUnknown");
  const detectedSourceLabel =
    detectedSource === "ip-header" || detectedSource === "ip-api"
      ? t("language.sourceIp")
      : detectedSource === "browser"
        ? t("language.sourceBrowser")
        : t("language.sourceDefault");
  const regionPreview = resolveRegionFormat(locale, countryCode);
  const handleSelectLanguage = useCallback(
    (next: LocalePreference) => {
      setPreference(next);
      if (next === "auto") {
        onNotify?.(
          t("language.autoUpdatedToast", { language: detectedLocaleMeta.nativeName })
        );
      } else {
        onNotify?.(
          t("language.updatedToast", { language: LOCALE_METADATA[next].nativeName })
        );
      }
    },
    [setPreference, onNotify, t, detectedLocaleMeta.nativeName]
  );
  const handleRedetectLocale = useCallback(async () => {
    const next = await refreshDetection();
    const label = LOCALE_METADATA[next.detectedLocale].nativeName;
    if (preference === "auto") {
      onNotify?.(t("language.autoUpdatedToast", { language: label }));
    }
  }, [refreshDetection, preference, onNotify, t]);
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState<SettingsView>(initialView);
  const [slideDir, setSlideDir] = useState<1 | -1>(1);

  // Editable draft for Profil sub-screen
  const [fullName, setFullName] = useState(userProfile.fullName);
  const [nickname, setNickname] = useState(userProfile.nickname);
  const [avatarUrl, setAvatarUrl] = useState(userProfile.avatarUrl);
  const [customInstructions, setCustomInstructions] = useState(
    userProfile.customInstructions
  );
  const [imgFailed, setImgFailed] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Reset draft & view whenever modal opens
  useEffect(() => {
    if (!open) {
      setConfirmDeleteOpen(false);
      return;
    }
    setView(initialView);
    setSlideDir(1);
    setFullName(userProfile.fullName);
    setNickname(userProfile.nickname);
    setAvatarUrl(userProfile.avatarUrl);
    setCustomInstructions(userProfile.customInstructions);
    setImgFailed(false);
    setConfirmDeleteOpen(false);
  }, [
    open,
    initialView,
    userProfile.avatarUrl,
    userProfile.customInstructions,
    userProfile.fullName,
    userProfile.nickname,
  ]);

  const isDirty = useMemo(
    () =>
      fullName.trim() !== userProfile.fullName.trim() ||
      nickname.trim() !== userProfile.nickname.trim() ||
      avatarUrl !== userProfile.avatarUrl ||
      customInstructions.trim() !== userProfile.customInstructions.trim(),
    [
      avatarUrl,
      customInstructions,
      fullName,
      nickname,
      userProfile.avatarUrl,
      userProfile.customInstructions,
      userProfile.fullName,
      userProfile.nickname,
    ]
  );

  const handleSave = useCallback(() => {
    if (!isDirty) return;
    onSaveProfile({
      fullName: fullName.trim().slice(0, 80),
      nickname: nickname.trim().slice(0, 40),
      avatarUrl: isSafeAvatarUrl(avatarUrl) ? avatarUrl : "",
      customInstructions: customInstructions.trim().slice(0, 4000),
    });
  }, [avatarUrl, customInstructions, fullName, isDirty, nickname, onSaveProfile]);

  const goToSection = useCallback((section: SettingsSectionId) => {
    setSlideDir(1);
    setView(section);
  }, []);

  const goBackToHub = useCallback(() => {
    setConfirmDeleteOpen(false);
    setSlideDir(-1);
    setView("hub");
  }, []);

  // Keyboard navigation: Escape & Cmd/Ctrl+S
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && view === "profil") {
        e.preventDefault();
        handleSave();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (confirmDeleteOpen) {
          setConfirmDeleteOpen(false);
        } else if (view !== "hub") {
          goBackToHub();
        } else {
          onClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmDeleteOpen, goBackToHub, handleSave, onClose, open, view]);

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingPhoto(true);
    try {
      const dataUrl = await compressAvatarFile(file);
      setAvatarUrl(dataUrl);
      setImgFailed(false);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : t("settings.photoLoadFailed"));
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSignOut = async () => {
    if (signingOut) return;
    if (!session?.user) {
      onNotify?.(t("settings.guestModeNotice"));
      return;
    }
    setSigningOut(true);
    try {
      await signOut({ redirectTo: "/app" });
    } catch {
      setSigningOut(false);
      onNotify?.(t("settings.signOutFailed"));
    }
  };

  const handleConfirmDeleteAccount = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      onDeleteAccount();
      setConfirmDeleteOpen(false);
      onClose();
      if (session?.user) {
        await signOut({ redirectTo: "/app" });
      } else {
        onNotify?.(t("settings.allLocalDataDeleted"));
      }
    } catch {
      onNotify?.(t("settings.localDataDeleted"));
    } finally {
      setDeleting(false);
    }
  };

  const resolvedAvatarSrc =
    (avatarUrl && isSafeAvatarUrl(avatarUrl) ? avatarUrl : "") ||
    (session?.user?.image && isSafeAvatarUrl(session.user.image)
      ? session.user.image
      : "");
  const initial = getAvatarInitial(
    fullName || session?.user?.name || "",
    nickname,
    session?.user?.email
  );
  const hasCustomPhoto = Boolean(avatarUrl);

  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={view === "hub" ? t("settings.title") : view === "language" ? t("settings.language") : t("settings.profile")}
          className="fixed inset-0 z-[120] flex items-stretch justify-center sm:items-center sm:p-4"
        >
          {/* Solid scrim — zero backdrop-blur for 60fps mobile scrolling/transitions */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2, ease: EASE_ENTER }}
            onClick={onClose}
            className="fixed inset-0 bg-black/72"
            aria-hidden="true"
          />

          {/* Responsive sheet: full-height slide-over on mobile, centered max-w-md modal on desktop */}
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.985 }}
            transition={{ duration: 0.24, ease: EASE_OUT }}
            className="relative z-10 flex h-dvh w-full flex-col overflow-hidden bg-[#0A0A0B] text-[#FAFAFA] will-change-transform sm:h-auto sm:max-h-[88dvh] sm:max-w-md sm:rounded-2xl sm:border sm:border-[#222226] sm:shadow-2xl"
          >
            {/* Dynamic Top Bar */}
            <div className="grid h-14 shrink-0 grid-cols-[44px_1fr_44px] items-center border-b border-[#222226] px-2.5">
              <button
                type="button"
                onClick={view === "hub" ? onClose : goBackToHub}
                aria-label={view === "hub" ? t("settings.closeAria") : t("settings.backAria")}
                className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-[#A1A1AA] transition-transform duration-100 hover:bg-[#1A1A1E] hover:text-[#FAFAFA] active:scale-[0.985]"
              >
                <ArrowLeft className="h-[18px] w-[18px]" strokeWidth={1.75} aria-hidden="true" />
              </button>

              <h2 className="text-center text-[15px] font-medium tracking-tight text-[#FAFAFA]">
                {view === "hub" ? t("settings.title") : view === "language" ? t("settings.language") : t("settings.profile")}
              </h2>

              <div className="flex items-center justify-end">
                {view === "profil" && (
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={!isDirty}
                    aria-label={t("settings.saveProfileAria")}
                    title={isDirty ? t("settings.saveChanges") : t("settings.noChanges")}
                    className={`inline-flex h-9 w-9 items-center justify-center rounded-xl transition-transform duration-100 active:scale-[0.985] ${
                      isDirty
                        ? "cursor-pointer text-zinc-100 hover:bg-[#1A1A1E]"
                        : "cursor-default text-zinc-600"
                    }`}
                  >
                    <Check className="h-[18px] w-[18px]" strokeWidth={2} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            {/* Slide-transitioned Body */}
            <div className="editorial-scroll relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
              <AnimatePresence mode="wait" initial={false}>
                {view === "hub" ? (
                  <motion.div
                    key="settings-hub"
                    initial={{ opacity: 0, x: slideDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: slideDir * -24 }}
                    transition={{ duration: 0.24, ease: EASE_OUT }}
                    className="space-y-4 px-4 py-5 will-change-transform sm:min-h-[320px]"
                  >
                    <div className="overflow-hidden rounded-2xl border border-[#222226] bg-[#121214] divide-y divide-[#222226]">
                      {SETTINGS_HUB_ITEMS.map((item) => {
                        const Icon = item.icon;
                        const meta = item.getMeta?.({
                          profile: userProfile,
                          email: session?.user?.email,
                          languageMeta: languageHubMeta,
                        });
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => goToSection(item.id)}
                            className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3.5 text-left transition-transform duration-100 hover:bg-[#1A1A1E] active:scale-[0.985]"
                          >
                            <span className="flex min-w-0 items-center gap-3">
                              <Icon
                                className="h-[18px] w-[18px] shrink-0 text-[#A1A1AA]"
                                strokeWidth={1.65}
                                aria-hidden="true"
                              />
                              <span className="text-[14px] font-medium text-[#FAFAFA]">
                                {t(item.labelKey)}
                              </span>
                            </span>
                            <span className="flex min-w-0 items-center gap-1.5">
                              {meta && (
                                <span className="max-w-[160px] truncate text-xs text-[#71717A]">
                                  {meta}
                                </span>
                              )}
                              <ChevronRight
                                className="h-4 w-4 shrink-0 text-[#71717A]"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </motion.div>
                ) : view === "language" ? (
                  <motion.div
                    key="settings-language"
                    initial={{ opacity: 0, x: slideDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: slideDir * -24 }}
                    transition={{ duration: 0.24, ease: EASE_OUT }}
                    className="space-y-5 px-4 py-5 pb-[max(2rem,env(safe-area-inset-bottom))] will-change-transform"
                  >
                    {/* Auto-detect by location */}
                    <div>
                      <div className="overflow-hidden rounded-2xl border border-[#222226] bg-[#121214]">
                        <button
                          type="button"
                          onClick={() => handleSelectLanguage("auto")}
                          aria-pressed={preference === "auto"}
                          className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#1A1A1E]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 text-[14px] font-medium text-[#FAFAFA]">
                              <Globe
                                className="h-[16px] w-[16px] shrink-0 text-[#A1A1AA]"
                                strokeWidth={1.7}
                                aria-hidden="true"
                              />
                              <span className="truncate">{t("language.autoLabel")}</span>
                            </div>
                            <p className="mt-0.5 text-xs text-[#71717A]">
                              {t("language.autoDesc")}
                            </p>
                          </div>
                          {preference === "auto" && (
                            <Check
                              className="h-4 w-4 shrink-0 text-[#FAFAFA]"
                              strokeWidth={2.2}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                        <div className="flex items-center justify-between gap-2 border-t border-[#222226] bg-[#0E0E10] px-4 py-2 text-[11.5px] text-[#71717A]">
                          <span className="min-w-0 truncate">
                            {t("language.detectedLine", {
                              region: detectedCountryLabel,
                              source: detectedSourceLabel,
                            })}{" "}
                            ·{" "}
                            <span className="text-[#A1A1AA]">
                              {detectedLocaleMeta.nativeName}
                            </span>
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleRedetectLocale()}
                            disabled={isDetecting}
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-[#A1A1AA] transition-colors hover:bg-[#1A1A1E] hover:text-[#FAFAFA] disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${isDetecting ? "animate-spin" : ""}`}
                              strokeWidth={1.75}
                              aria-hidden="true"
                            />
                            <span>
                              {isDetecting ? t("language.redetecting") : t("language.redetect")}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Manual language override list */}
                    <div>
                      <div className="mb-2 px-1 text-xs font-medium text-zinc-400">
                        {t("language.sectionManual")}
                      </div>
                      <div className="divide-y divide-[#222226] overflow-hidden rounded-2xl border border-[#222226] bg-[#121214]">
                        {SUPPORTED_LOCALES.map((code) => {
                          const meta = LOCALE_METADATA[code];
                          const isSelected = preference === code;
                          const isAutoActive = preference === "auto" && locale === code;
                          return (
                            <button
                              key={code}
                              type="button"
                              onClick={() => handleSelectLanguage(code)}
                              aria-pressed={isSelected}
                              className="flex w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[#1A1A1E]"
                            >
                              <div className="min-w-0">
                                <div className="text-[13.5px] font-medium text-[#FAFAFA]">
                                  {meta.nativeName}
                                </div>
                                <div className="text-[11px] text-[#71717A]">
                                  {meta.englishName} · {meta.code}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                {isAutoActive && (
                                  <span className="rounded-full border border-[#2A2A30] bg-[#18181B] px-2 py-0.5 font-mono text-[10px] text-[#A1A1AA]">
                                    AUTO
                                  </span>
                                )}
                                {isSelected && (
                                  <Check
                                    className="h-4 w-4 text-[#FAFAFA]"
                                    strokeWidth={2.2}
                                    aria-hidden="true"
                                  />
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      <p className="mt-2 px-1 text-xs text-zinc-500">
                        {t("language.manualHint")}
                      </p>
                    </div>

                    {/* Dynamic regional formatting preview */}
                    <div>
                      <div className="mb-2 px-1 text-xs font-medium text-zinc-400">
                        {t("language.formatPreviewTitle")}
                      </div>
                      <div className="divide-y divide-[#222226] overflow-hidden rounded-2xl border border-[#222226] bg-[#121214] text-xs">
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <span className="text-[#A1A1AA]">{t("language.previewDate")}</span>
                          <span className="font-mono text-[#FAFAFA] tabular-nums">
                            {fmt.date(previewNow)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <span className="text-[#A1A1AA]">{t("language.previewNumber")}</span>
                          <span className="font-mono text-[#FAFAFA] tabular-nums">
                            {fmt.number(12345.67)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between px-4 py-2.5">
                          <span className="text-[#A1A1AA]">{t("language.previewCurrency")}</span>
                          <span className="font-mono text-[#FAFAFA] tabular-nums">
                            {fmt.currency(regionPreview.sampleAmount)}
                          </span>
                        </div>
                      </div>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="settings-profil"
                    initial={{ opacity: 0, x: slideDir * 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: slideDir * -24 }}
                    transition={{ duration: 0.24, ease: EASE_OUT }}
                    className="px-4 py-6 pb-[max(2rem,env(safe-area-inset-bottom))] will-change-transform"
                  >
                    {/* Avatar Block */}
                    <div className="mb-6 flex flex-col items-center">
                      {resolvedAvatarSrc && !imgFailed ? (
                        <img
                          src={resolvedAvatarSrc}
                          alt={nickname || fullName || t("settings.profile")}
                          width={72}
                          height={72}
                          referrerPolicy="no-referrer"
                          onError={() => setImgFailed(true)}
                          className="h-[72px] w-[72px] rounded-full border border-zinc-700 object-cover"
                        />
                      ) : (
                        <div
                          aria-hidden="true"
                          className="flex h-[72px] w-[72px] items-center justify-center rounded-full border border-zinc-700 bg-zinc-800 text-2xl font-medium text-zinc-100 select-none"
                        >
                          {initial}
                        </div>
                      )}

                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/gif"
                        onChange={handlePhotoChange}
                        className="hidden"
                      />

                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={uploadingPhoto}
                          className="cursor-pointer rounded-full border border-[#222226] bg-[#121214] px-3.5 py-1.5 text-xs font-medium text-[#FAFAFA] transition-transform duration-100 hover:bg-[#1A1A1E] active:scale-[0.985] disabled:opacity-50"
                        >
                          {uploadingPhoto ? t("settings.processing") : t("settings.editPhoto")}
                        </button>
                        {hasCustomPhoto && (
                          <button
                            type="button"
                            onClick={() => {
                              setAvatarUrl("");
                              setImgFailed(false);
                            }}
                            className="cursor-pointer rounded-full px-2.5 py-1.5 text-xs text-[#71717A] transition-colors hover:text-[#FAFAFA]"
                          >
                            {t("common.reset")}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Identity Group Card */}
                    <div>
                      <div className="overflow-hidden rounded-2xl border border-[#222226] bg-[#121214] divide-y divide-[#222226]">
                        <label className="flex items-center justify-between gap-3 px-4 py-3.5">
                          <span className="shrink-0 text-[13.5px] text-[#A1A1AA]">
                            {t("settings.fullName")}
                          </span>
                          <input
                            type="text"
                            value={fullName}
                            onChange={(e) => setFullName(e.target.value)}
                            maxLength={80}
                            placeholder={t("settings.fullNamePlaceholder")}
                            autoComplete="name"
                            className="min-w-0 flex-1 bg-transparent text-right text-[14px] text-[#FAFAFA] placeholder:text-[#71717A] focus:outline-none"
                          />
                        </label>
                        <label className="flex items-center justify-between gap-3 px-4 py-3.5">
                          <span className="shrink-0 text-[13.5px] text-[#A1A1AA]">
                            {t("settings.nickname")}
                          </span>
                          <input
                            type="text"
                            value={nickname}
                            onChange={(e) => setNickname(e.target.value)}
                            maxLength={40}
                            placeholder={t("settings.nicknamePlaceholder")}
                            autoComplete="nickname"
                            className="min-w-0 flex-1 bg-transparent text-right text-[14px] text-[#FAFAFA] placeholder:text-[#71717A] focus:outline-none"
                          />
                        </label>
                      </div>
                      <p className="mt-2 px-1 text-xs text-zinc-500">
                        {t("settings.nicknameHint")}
                      </p>
                    </div>

                    {/* Global Custom Instructions Section */}
                    <div className="mt-6">
                      <label
                        htmlFor="cortex-profile-instructions"
                        className="mb-2 block px-1 text-xs font-medium text-zinc-400"
                      >
                        {t("settings.instructions")}
                      </label>
                      <div className="rounded-2xl border border-[#222226] bg-[#121214] p-3.5 transition-colors focus-within:border-zinc-700">
                        <textarea
                          id="cortex-profile-instructions"
                          rows={4}
                          value={customInstructions}
                          onChange={(e) => setCustomInstructions(e.target.value)}
                          maxLength={4000}
                          placeholder={t("settings.instructionsPlaceholder")}
                          className="editorial-scroll w-full resize-none bg-transparent text-sm leading-relaxed text-[#FAFAFA] placeholder:text-[#71717A] focus:outline-none"
                        />
                      </div>
                      <p className="mt-2 px-1 text-xs text-zinc-500">
                        {t("settings.instructionsHint")}
                      </p>
                    </div>

                    {/* Account Action Cards (12px spacing) */}
                    <div className="mt-6 space-y-3">
                      <button
                        type="button"
                        onClick={handleSignOut}
                        disabled={signingOut}
                        className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-[#222226] bg-[#121214] px-4 py-3.5 text-left text-[14px] font-medium text-[#FAFAFA] transition-transform duration-100 hover:bg-[#1A1A1E] active:scale-[0.985] disabled:opacity-50"
                      >
                        <LogOut
                          className="h-[18px] w-[18px] shrink-0 text-[#A1A1AA]"
                          strokeWidth={1.65}
                          aria-hidden="true"
                        />
                        <span>{signingOut ? t("settings.signingOut") : t("settings.signOut")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setConfirmDeleteOpen(true)}
                        className="flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-[#222226] bg-[#121214] px-4 py-3.5 text-left text-[14px] font-medium text-red-400/90 transition-transform duration-100 hover:bg-[#1A1A1E] active:scale-[0.985]"
                      >
                        <Trash2
                          className="h-[18px] w-[18px] shrink-0 text-[#EF4444]/90"
                          strokeWidth={1.65}
                          aria-hidden="true"
                        />
                        <span>{t("settings.deleteAccount")}</span>
                      </button>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Minimalist Delete Account Confirmation Dialog */}
            <AnimatePresence>
              {confirmDeleteOpen && (
                <div
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby="delete-account-title"
                  className="absolute inset-0 z-20 flex items-center justify-center p-5"
                >
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.16, ease: EASE_ENTER }}
                    onClick={() => !deleting && setConfirmDeleteOpen(false)}
                    className="absolute inset-0 bg-black/75"
                  />
                  <motion.div
                    initial={{ opacity: 0, scale: 0.96, y: 6 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96, y: 6 }}
                    transition={{ duration: 0.2, ease: EASE_ENTER }}
                    className="relative z-10 w-full max-w-[320px] rounded-2xl border border-[#222226] bg-[#121214] p-5 shadow-2xl will-change-transform"
                  >
                    <h3
                      id="delete-account-title"
                      className="text-[15px] font-medium tracking-tight text-[#FAFAFA]"
                    >
                      {t("settings.deleteDialogTitle")}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#A1A1AA]">
                      {t("settings.deleteDialogBody")}
                    </p>
                    <div className="mt-4 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={() => setConfirmDeleteOpen(false)}
                        className="cursor-pointer rounded-xl border border-[#222226] bg-[#0A0A0B] py-2 text-xs font-medium text-[#FAFAFA] transition-transform duration-100 hover:bg-[#1A1A1E] active:scale-[0.985] disabled:opacity-50"
                      >
                        {t("common.cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={handleConfirmDeleteAccount}
                        className="cursor-pointer rounded-xl border border-[#EF4444]/35 bg-[#EF4444]/15 py-2 text-xs font-medium text-red-400 transition-transform duration-100 hover:bg-[#EF4444]/25 active:scale-[0.985] disabled:opacity-50"
                      >
                        {deleting ? t("settings.deleting") : t("settings.deleteConfirm")}
                      </button>
                    </div>
                  </motion.div>
                </div>
              )}
            </AnimatePresence>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
