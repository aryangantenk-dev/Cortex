"use client";

import { useI18n } from "@/components/LocaleProvider";
/* eslint-disable @next/next/no-img-element */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { signIn, signOut, useSession } from "next-auth/react";
import { BrandMark } from "@/components/BrandMark";

function GoogleGIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  );
}

interface SignInModalProps {
  open: boolean;
  onClose: () => void;
}

export const SignInModal = React.memo(function SignInModal({
  open,
  onClose,
}: SignInModalProps) {
  const { t } = useI18n();
  const [mounted, setMounted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [providerState, setProviderState] = useState<
    "idle" | "checking" | "ready" | "unconfigured"
  >("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) {
      setSubmitting(false);
      setErrorMsg(null);
      return;
    }

    let cancelled = false;
    setProviderState("checking");
    fetch("/api/auth/providers", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : {}))
      .then((data: Record<string, unknown>) => {
        if (cancelled) return;
        setProviderState(data && "google" in data ? "ready" : "unconfigured");
      })
      .catch(() => {
        if (!cancelled) setProviderState("ready");
      });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const handleGoogleSignIn = useCallback(async () => {
    if (submitting) return;
    if (providerState === "unconfigured") {
      setErrorMsg(
        t("auth.oauthNotConfigured")
      );
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await signIn("google", { callbackUrl: window.location.pathname || "/", redirect: true });
    } catch {
      setSubmitting(false);
      setErrorMsg(t("auth.signInFailed"));
    }
  }, [submitting, providerState, t]);

  if (!mounted || !open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cortex-signin-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="relative w-full max-w-sm rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          aria-label={t("auth.closeDialogAria")}
          className="pressable absolute top-4 right-4 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-40"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>

        <div className="flex flex-col items-center text-center">
          <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-page)] text-[var(--ink-secondary)]">
            <BrandMark className="h-6 w-6" />
          </div>

          <h2
            id="cortex-signin-title"
            className="text-base font-medium tracking-[-0.02em] text-[var(--ink-primary)]"
          >
            {t("auth.signInTitle")}
          </h2>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--ink-muted)]">
            {t("auth.signInSubtitle")}
          </p>
        </div>

        <div className="mt-6 space-y-3">
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={submitting || providerState === "checking"}
            className="pressable flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-50 transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
          >
            {submitting ? (
              <>
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-400 border-t-current" />
                <span>{t("auth.redirectingGoogle")}</span>
              </>
            ) : (
              <>
                <GoogleGIcon className="h-4 w-4 shrink-0" />
                <span>{t("auth.continueGoogle")}</span>
              </>
            )}
          </button>

          {providerState === "unconfigured" && !errorMsg && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-page)] p-3 text-left text-[11px] leading-relaxed text-[var(--ink-muted)]">
              <p className="font-medium text-[var(--ink-secondary)]">{t("auth.setupRequired")}</p>
              <p className="mt-1">
                {t("auth.setupPrefix")} <code className="font-mono text-[10px]">AUTH_SECRET</code>,{" "}
                <code className="font-mono text-[10px]">AUTH_GOOGLE_ID</code>, {t("auth.setupAnd")}{" "}
                <code className="font-mono text-[10px]">AUTH_GOOGLE_SECRET</code>{" "}
                {t("auth.setupSuffix")}
              </p>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-page)] p-3 text-left text-[11px] leading-relaxed text-[var(--ink-secondary)]">
              {errorMsg}
            </div>
          )}
        </div>

        <p className="mt-5 text-center text-[11px] leading-relaxed text-[var(--ink-faint)]">
          Or{" "}
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer text-[var(--ink-secondary)] underline underline-offset-2 transition-colors hover:text-[var(--ink-primary)]"
          >
            {t("auth.continueAsGuest")}
          </button>
          . Signed-in history is stored per account.
        </p>
      </div>
    </div>,
    document.body
  );
});

interface AuthControlsProps {
  variant?: "header" | "sidebar";
  onOpenSignIn: () => void;
  onOpenProfile?: () => void;
  profileAvatarUrl?: string;
  profileDisplayName?: string;
  guestChatCount?: number;
  onImportGuestChats?: () => void;
}

function getInitials(name?: string | null, email?: string | null): string {
  const src = (name || email || "U").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return src.slice(0, 1).toUpperCase();
}

export const AuthControls = React.memo(function AuthControls({
  variant = "header",
  onOpenSignIn,
  onOpenProfile,
  profileAvatarUrl,
  profileDisplayName,
  guestChatCount = 0,
  onImportGuestChats,
}: AuthControlsProps) {
  const { data: session, status } = useSession();
  const { t } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const user = session?.user;
  const userImage = profileAvatarUrl?.trim() || user?.image;

  useEffect(() => {
    setImgFailed(false);
  }, [userImage]);

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointer = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointer);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("pointerdown", handlePointer);
      window.removeEventListener("keydown", handleKey);
    };
  }, [menuOpen]);

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    setMenuOpen(false);
    try {
      await signOut({ callbackUrl: "/app", redirect: true });
    } catch {
      setSigningOut(false);
    }
  }, [signingOut]);

  if (status === "loading") {
    return variant === "sidebar" ? (
      <div className="h-9 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)]/70" />
    ) : (
      <div className="h-7 w-[60px] rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)]/70" />
    );
  }

  if (!user) {
    if (variant === "sidebar") {
      return (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-page)] px-2.5 py-2">
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-[var(--ink-secondary)]">
              {t("auth.guest")}
            </p>
            <p className="truncate text-[10px] text-[var(--ink-faint)]">
              {t("auth.localSession")}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenSignIn}
            className="pressable shrink-0 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)]"
          >
            {t("auth.signIn")}
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        onClick={onOpenSignIn}
        className="pressable inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[11.5px] font-medium whitespace-nowrap text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
      >
        {t("auth.signIn")}
      </button>
    );
  }

  const displayName =
    profileDisplayName?.trim() || user.name || user.email?.split("@")[0] || "Account";
  const initials = getInitials(profileDisplayName?.trim() || user.name, user.email);

  const avatar =
    userImage && !imgFailed ? (
      <img
        src={userImage}
        alt={displayName}
        width={24}
        height={24}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="h-6 w-6 shrink-0 rounded-full object-cover ring-1 ring-[var(--border-hairline)]"
      />
    ) : (
      <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-bubble)] text-[10px] font-semibold text-[var(--ink-primary)]">
        {initials}
      </span>
    );

  return (
    <div ref={rootRef} className={`relative ${variant === "sidebar" ? "w-full" : ""}`}>
      <button
        type="button"
        onClick={() => setMenuOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={
          variant === "sidebar"
            ? "pressable flex w-full cursor-pointer items-center gap-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-bubble)]"
            : "pressable inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-0.5 pr-2 pl-1 text-xs text-[var(--ink-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)]"
        }
      >
        {avatar}
        <span
          className={
            variant === "sidebar"
              ? "min-w-0 flex-1 truncate text-xs font-medium text-[var(--ink-primary)]"
              : "hidden max-w-[110px] truncate text-[12px] font-medium text-[var(--ink-primary)] md:inline"
          }
        >
          {displayName}
        </span>
        <svg
          className={`h-3 w-3 shrink-0 text-[var(--ink-faint)] transition-transform ${
            menuOpen ? "rotate-180" : ""
          }`}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {menuOpen && (
        <div
          role="menu"
          className={`absolute z-[90] w-60 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5 shadow-2xl ${
            variant === "sidebar"
              ? "bottom-full left-0 mb-2 w-full min-w-[220px]"
              : "top-full right-0 mt-2"
          }`}
        >
          <div className="border-b border-[var(--border-hairline)] px-2.5 py-2">
            <p className="truncate text-xs font-medium text-[var(--ink-primary)]">
              {displayName}
            </p>
            {user.email && (
              <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                {user.email}
              </p>
            )}
          </div>

          <div className="mt-1 space-y-0.5">
            {onOpenProfile && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenProfile();
                }}
                className="pressable flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <svg
                  className="h-3.5 w-3.5 text-[var(--ink-muted)]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="8" r="4" />
                  <path d="M20 21a8 8 0 0 0-16 0" />
                </svg>
                <span>{t("auth.profile")}</span>
              </button>
            )}
            {guestChatCount > 0 && onImportGuestChats && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onImportGuestChats();
                }}
                className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <span>{t("auth.importGuestChats")}</span>
                <span className="rounded bg-[var(--bg-page)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)]">
                  {guestChatCount}
                </span>
              </button>
            )}

            <button
              type="button"
              role="menuitem"
              onClick={handleSignOut}
              disabled={signingOut}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-50"
            >
              <svg
                className="h-3.5 w-3.5 text-[var(--ink-muted)]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
              <span>{signingOut ? t("auth.signingOut") : t("auth.signOut")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
