"use client";

import { useI18n } from "@/components/LocaleProvider";
/* eslint-disable @next/next/no-img-element */

import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileText,
  ImageIcon,
  Loader2,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Share2,
  Square,
  Volume2,
  Wand2,
  X,
} from "lucide-react";
import {
  IMAGE_RATIOS,
  IMAGE_SIZES,
  buildImageDownloadUrl,
  getAspectRatioCssValue,
  isSafeLocalImageUrl,
  type GeneratedImageItem,
  type ImageRatio,
  type ImageSize,
} from "@/lib/image-tools";
import type {
  Artifact,
  Attachment,
  ChatMessage as ChatMessageType,
  ToolExecution,
} from "@/lib/types";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { TerminalCard } from "@/components/TerminalCard";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { WebToolCard } from "@/components/WebToolCard";

const MemoMarkdownRenderer = memo(MarkdownRenderer);

/**
 * Progressive text reveal for streaming. While `active`, the rendered string
 * catches up to `target` each animation frame with an exponential curve, so
 * typing reads smoothly even when the network delivers content in lumpy
 * chunks. When inactive (or the target resets/shrinks) it snaps to full text.
 */
function useSmoothReveal(target: string, active: boolean): string {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  const targetRef = useRef(target);
  const activeRef = useRef(active);
  const rafRef = useRef<number | null>(null);

  targetRef.current = target;
  activeRef.current = active;

  useEffect(() => {
    const tick = () => {
      rafRef.current = null;
      const tgt = targetRef.current;
      const cur = shownRef.current;
      if (!activeRef.current || tgt.length < cur.length) {
        if (cur !== tgt) {
          shownRef.current = tgt;
          setShown(tgt);
        }
        return;
      }
      if (cur.length < tgt.length) {
        const gap = tgt.length - cur.length;
        const next = tgt.slice(0, cur.length + Math.max(2, Math.ceil(gap * 0.16)));
        shownRef.current = next;
        setShown(next);
        rafRef.current = requestAnimationFrame(tick);
      }
      // Caught up: stop until the effect re-runs on the next target/active change.
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [target, active]);

  return shown;
}

type ExtendedAttachment = Attachment & {
  dataUrl?: string;
  url?: string;
  kind?: "image" | "text";
};

export type CompatMessage = ChatMessageType & {
  reasoning?: string;
  thinking?: string;
  thinkingDurationMs?: number;
  reasoningDurationMs?: number;
  thinkingMs?: number;
  isThinking?: boolean;
  isGeneratingImage?: boolean;
  imageGenMeta?: {
    size: string;
    ratio: string;
    prompt?: string;
    referenceCount?: number;
    model?: string;
  };
  generatedImages?: GeneratedImageItem[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    credits?: number;
  };
};

interface ChatMessageProps {
  message: ChatMessageType;
  isStreaming?: boolean;
  isSpeaking?: boolean;
  isSpeechLoading?: boolean;
  onSpeak?: (messageId: string, text: string) => void;
  onRetry?: (messageId: string) => void;
  onAskAsText?: (messageId: string) => void;
  onEditGeneratedImage?: (img: GeneratedImageItem) => void;
  onRegenerateImageWithOptions?: (
    messageId: string,
    opts: { size?: ImageSize; ratio?: ImageRatio; imageId?: string }
  ) => void;
  onEditUserMessage?: (messageId: string, newContent: string) => void;
  onOpenArtifact?: (artifact: Artifact) => void;
  onPreviewImage?: (src: string, name: string) => void;
  onNotify?: (message: string) => void;
}

function isWebTool(exec: ToolExecution): boolean {
  return exec.name === "web_search" || exec.name === "fetch_website";
}

function getReasoningText(msg: CompatMessage): string {
  const r = typeof msg.reasoning === "string" ? msg.reasoning : "";
  const t = typeof msg.thinking === "string" ? msg.thinking : "";
  return (r || t).trim();
}

function getThinkingDurationMs(msg: CompatMessage): number | undefined {
  return msg.thinkingDurationMs ?? msg.reasoningDurationMs ?? msg.thinkingMs;
}

function getCreditUsage(msg: CompatMessage): number | undefined {
  const u = msg.usage;
  if (!u) return undefined;
  if (typeof u.credits === "number" && Number.isFinite(u.credits)) return Math.max(0, u.credits);
  const totalTokens = u.total_tokens ?? u.totalTokens ?? u.completion_tokens ?? u.completionTokens;
  if (typeof totalTokens !== "number" || totalTokens <= 0) return undefined;
  return Math.round(totalTokens / 3) / 1_000;
}

function makeDownloadFilename(prompt: string): string {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return `cortex-${slug || "image"}.png`;
}

function isLandscapeRatio(ratio?: string): boolean {
  return ratio === "16:9" || ratio === "4:3" || ratio === "3:2" || ratio === "21:9";
}

function triggerSameOriginDownload(url: string, filename: string) {
  const href = buildImageDownloadUrl(url, filename);
  if (!href) return;
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

/** Shares raw image file bytes via Web Share API, falling back to PNG copy or same-origin download. Never shares external URLs. */
async function shareImageFile(
  item: GeneratedImageItem,
  onNotify?: (message: string) => void
): Promise<boolean> {
  if (!isSafeLocalImageUrl(item.url)) return false;
  const filename = makeDownloadFilename(item.prompt);

  try {
    const res = await fetch(item.url);
    if (!res.ok) throw new Error("fetch_failed");
    const blob = await res.blob();
    const mime = blob.type && blob.type.startsWith("image/") ? blob.type : "image/png";
    const file = new File([blob], filename, { type: mime });

    if (
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [file] })
    ) {
      await navigator.share({ files: [file], title: "Image" });
      return true;
    }

    if (
      mime === "image/png" &&
      typeof ClipboardItem !== "undefined" &&
      typeof navigator.clipboard?.write === "function"
    ) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        onNotify?.("Image copied to clipboard.");
        return true;
      } catch {
        // Fall through to download
      }
    }

    triggerSameOriginDownload(item.url, filename);
    onNotify?.("Saving image…");
    return true;
  } catch (err) {
    if ((err as { name?: string })?.name === "AbortError") {
      return false;
    }
    triggerSameOriginDownload(item.url, filename);
    onNotify?.("Saving image…");
    return false;
  }
}

interface GeneratedImageCardProps {
  item: GeneratedImageItem;
  messageId: string;
  isStreaming: boolean;
  isMulti: boolean;
  onPreview?: (src: string, name: string) => void;
  onEdit?: (img: GeneratedImageItem) => void;
  onRegenerateOptions?: (
    messageId: string,
    opts: { size?: ImageSize; ratio?: ImageRatio; imageId?: string }
  ) => void;
  onNotify?: (message: string) => void;
}

const GeneratedImageCard = memo(function GeneratedImageCard({
  item,
  messageId,
  isStreaming,
  isMulti,
  onPreview,
  onEdit,
  onRegenerateOptions,
  onNotify,
}: GeneratedImageCardProps) {
  const hasSafeUrl = isSafeLocalImageUrl(item.url);
  const [failed, setFailed] = useState(!hasSafeUrl);
  const [loaded, setLoaded] = useState(false);
  const { t } = useI18n();
  const [sharing, setSharing] = useState(false);

  const displaySrc = hasSafeUrl ? item.url : "";
  const filename = makeDownloadFilename(item.prompt);
  const downloadHref = hasSafeUrl ? buildImageDownloadUrl(item.url, filename) : "";
  const landscape = isLandscapeRatio(item.ratio);

  const handleShareClick = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation();
      if (sharing || !hasSafeUrl) return;
      setSharing(true);
      try {
        await shareImageFile(item, onNotify);
      } finally {
        setSharing(false);
      }
    },
    [hasSafeUrl, item, onNotify, sharing]
  );

  if (failed || !hasSafeUrl) {
    return (
      <div
        style={{ aspectRatio: getAspectRatioCssValue(item.ratio) }}
        className="flex max-h-[300px] min-h-[180px] w-full max-w-[520px] flex-col items-center justify-center gap-2.5 rounded-[24px] bg-[var(--bg-surface)] px-6 py-10 text-center text-[13px] text-[var(--ink-muted)] ring-1 ring-inset ring-black/[0.06] sm:rounded-[28px] dark:ring-white/[0.08]"
      >
        <ImageIcon className="h-5 w-5 opacity-55" strokeWidth={1.5} />
        <p className="text-[13px] text-[var(--ink-muted)]">{t("message.imageUnavailable")}</p>
        {onRegenerateOptions && !isStreaming && (
          <button
            type="button"
            onClick={() =>
              onRegenerateOptions(messageId, {
                ratio: item.ratio,
                size: item.size,
                imageId: item.id,
              })
            }
            className="pressable inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-page)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)]"
          >
            <RotateCcw className="h-3 w-3" strokeWidth={1.7} />
            <span>{t("message.regenerate")}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      style={
        !loaded
          ? { aspectRatio: getAspectRatioCssValue(item.ratio) }
          : undefined
      }
      className={`group/img relative overflow-hidden rounded-[24px] bg-[var(--bg-surface)] sm:rounded-[28px] ${
        landscape || !loaded
          ? "w-full max-w-full"
          : "inline-block w-fit max-w-full"
      } ${!loaded ? "max-h-[420px] min-h-[200px]" : ""}`}
    >
      {!loaded && (
        <div
          aria-hidden="true"
          className="h-full w-full animate-pulse bg-[var(--bg-surface)]"
        />
      )}

      <button
        type="button"
        onClick={() => onPreview?.(displaySrc, item.prompt || "Generated image")}
        aria-label="View full image"
        className={`block cursor-zoom-in text-left focus:outline-none ${
          landscape ? "w-full" : "max-w-full"
        }`}
      >
        <img
          src={displaySrc}
          alt={item.prompt || "Generated image"}
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`block transition-opacity duration-300 ${
            loaded
              ? landscape
                ? "h-auto max-h-[520px] w-full object-cover opacity-100"
                : "h-auto max-h-[520px] w-auto max-w-full opacity-100"
              : "pointer-events-none absolute inset-0 h-full w-full opacity-0"
          }`}
        />
      </button>

      {/* Subtle hairline inset ring so dark or white edges stay crisp against any theme */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[24px] ring-1 ring-inset ring-black/[0.06] sm:rounded-[28px] dark:ring-white/[0.08]"
      />

      {/* Floating minimal circular corner action — matches clean frameless layout */}
      {loaded && (
        <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5">
          {isMulti && onEdit && !isStreaming && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(item);
              }}
              aria-label={t("message.editImage")}
              title={t("message.editImage")}
              className="pressable inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/88 text-zinc-900 opacity-0 shadow-[0_2px_10px_rgba(0,0,0,0.12)] backdrop-blur-md transition-all group-hover/img:opacity-100 hover:bg-white focus:opacity-100 dark:bg-zinc-900/75 dark:text-zinc-100 dark:ring-1 dark:ring-white/12 dark:hover:bg-zinc-900/95"
            >
              <Wand2 className="h-[15px] w-[15px]" strokeWidth={1.75} />
            </button>
          )}
          {isMulti && downloadHref && (
            <a
              href={downloadHref}
              download={filename}
              onClick={(e) => e.stopPropagation()}
              aria-label={t("message.downloadImage")}
              title={t("common.download")}
              className="pressable inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/88 text-zinc-900 opacity-0 shadow-[0_2px_10px_rgba(0,0,0,0.12)] backdrop-blur-md transition-all group-hover/img:opacity-100 hover:bg-white focus:opacity-100 dark:bg-zinc-900/75 dark:text-zinc-100 dark:ring-1 dark:ring-white/12 dark:hover:bg-zinc-900/95"
            >
              <Download className="h-[15px] w-[15px]" strokeWidth={1.75} />
            </a>
          )}
          <button
            type="button"
            onClick={(e) => void handleShareClick(e)}
            disabled={sharing}
            aria-label={t("message.shareImage")}
            title={t("message.shareImage")}
            className="pressable inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-white/88 text-zinc-900 shadow-[0_2px_10px_rgba(0,0,0,0.12)] backdrop-blur-md transition-colors hover:bg-white disabled:opacity-60 dark:bg-zinc-900/75 dark:text-zinc-100 dark:ring-1 dark:ring-white/12 dark:hover:bg-zinc-900/95"
          >
            {sharing ? (
              <Loader2 className="h-[15px] w-[15px] animate-spin" strokeWidth={1.85} />
            ) : (
              <Share2 className="h-[15px] w-[15px]" strokeWidth={1.8} />
            )}
          </button>
        </div>
      )}
    </div>
  );
});

function ChatMessageInner({
  message,
  isStreaming = false,
  isSpeaking = false,
  isSpeechLoading = false,
  onSpeak,
  onRetry,
  onAskAsText,
  onEditGeneratedImage,
  onRegenerateImageWithOptions,
  onEditUserMessage,
  onOpenArtifact,
  onPreviewImage,
  onNotify,
}: ChatMessageProps) {
  const { t, fmt } = useI18n();
  const [copied, setCopied] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(message.content);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const compat = message as CompatMessage;

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // Smooth reveal must be wired before the user-role early return so the hook
  // order stays identical for every message.
  const streamingRevealActive = Boolean(
    isStreaming &&
      !compat.isGeneratingImage &&
      !(message.toolExecutions ?? []).some((t) => t.status === "running")
  );
  const revealedContent = useSmoothReveal(
    message.content || "",
    streamingRevealActive
  );

  const handleCopy = async () => {
    try {
      if (message.content) {
        await navigator.clipboard.writeText(message.content);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
        return;
      }

      const firstImg = compat.generatedImages?.[0];
      if (!firstImg) return;

      // Never copy external URLs; copy PNG bytes when supported, else prompt text
      if (
        isSafeLocalImageUrl(firstImg.url) &&
        typeof ClipboardItem !== "undefined" &&
        typeof navigator.clipboard?.write === "function"
      ) {
        try {
          const res = await fetch(firstImg.url);
          if (res.ok) {
            const blob = await res.blob();
            if (blob.type === "image/png") {
              await navigator.clipboard.write([
                new ClipboardItem({ "image/png": blob }),
              ]);
              setCopied(true);
              setTimeout(() => setCopied(false), 1600);
              return;
            }
          }
        } catch {
          // Fall back to copying prompt text
        }
      }

      const fallbackPrompt = (firstImg.revisedPrompt || firstImg.prompt || "").trim();
      if (!fallbackPrompt) return;
      await navigator.clipboard.writeText(fallbackPrompt);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      onNotify?.(t("message.couldNotCopy"));
    }
  };

  /* -------------------- User Message -------------------- */
  if (message.role === "user") {
    const atts = (message.attachments ?? []) as ExtendedAttachment[];
    return (
      <div className="cortex-msg-enter group flex w-full flex-col items-end">
        <div className="flex w-full max-w-[85%] flex-col items-end sm:max-w-[78%]">
          {atts.length > 0 && (
            <div className="mb-1.5 flex flex-wrap justify-end gap-1.5">
              {atts.map((att) => {
                const rawSrc = att.dataUrl || att.url;
                const imgSrc = rawSrc && isSafeLocalImageUrl(rawSrc) ? rawSrc : "";
                return att.kind === "image" && imgSrc ? (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => onPreviewImage?.(imgSrc, att.name)}
                    className="cursor-pointer overflow-hidden rounded-2xl border border-zinc-200 bg-zinc-100 transition-opacity hover:opacity-90 dark:border-zinc-800 dark:bg-[#121214]"
                  >
                    <img
                      src={imgSrc}
                      alt={att.name}
                      className="max-h-40 max-w-[200px] object-cover"
                    />
                  </button>
                ) : (
                  <span
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-100 px-2.5 py-1 text-[11.5px] font-medium text-zinc-700 dark:border-zinc-800 dark:bg-[#121214] dark:text-zinc-300"
                  >
                    <FileText className="h-3 w-3 text-zinc-500" strokeWidth={1.7} />
                    <span className="max-w-[180px] truncate">{att.name}</span>
                  </span>
                );
              })}
            </div>
          )}

          {editing ? (
            <div className="w-full rounded-2xl border border-zinc-300 bg-white p-3 dark:border-zinc-700 dark:bg-[#161618]">
              <textarea
                value={editValue}
                onChange={(e) => setEditValue(e.target.value)}
                rows={Math.min(10, Math.max(2, editValue.split("\n").length))}
                autoFocus
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setEditing(false);
                    setEditValue(message.content);
                  } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    const next = editValue.trim();
                    if (next) {
                      setEditing(false);
                      onEditUserMessage?.(message.id, next);
                    }
                  }
                }}
                className="editorial-scroll w-full resize-none bg-transparent text-[14.5px] leading-[1.6] text-[var(--ink-primary)] outline-none"
              />
              <div className="mt-2 flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditing(false);
                    setEditValue(message.content);
                  }}
                  className="cursor-pointer rounded-lg border border-[var(--border-hairline)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const next = editValue.trim();
                    if (next) {
                      setEditing(false);
                      onEditUserMessage?.(message.id, next);
                    }
                  }}
                  className="cursor-pointer rounded-lg bg-zinc-900 px-3 py-1 text-[12px] font-medium text-zinc-50 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                >
                  {t("message.saveAndSend")}
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-zinc-200 bg-zinc-100 px-4 py-2.5 text-[14.5px] leading-[1.6] whitespace-pre-wrap break-words text-zinc-900 dark:border-zinc-800 dark:bg-[#161618] dark:text-zinc-100">
              {message.content}
            </div>
          )}

          {!editing && (
            <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
              {onEditUserMessage && (
                <button
                  type="button"
                  onClick={() => {
                    setEditValue(message.content);
                    setEditing(true);
                  }}
                  aria-label={t("message.editMessage")}
                  title={t("message.editMessage")}
                  className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-faint)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
                >
                  <Pencil className="h-3 w-3" strokeWidth={1.7} />
                </button>
              )}
              <button
                type="button"
                onClick={handleCopy}
                aria-label={t("message.copyMessage")}
                title={t("common.copy")}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-faint)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-500" strokeWidth={2.2} />
                ) : (
                  <Copy className="h-3 w-3" strokeWidth={1.7} />
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* -------------------- Assistant Response -------------------- */
  const toolExecutions = (message.toolExecutions ?? []).filter(
    (t) => t.name !== "generate_image" && t.name !== "generate_video" && t.name !== "ask_user_questions"
  );
  const generatedImages = compat.generatedImages ?? [];
  const hasGeneratedImages = generatedImages.length > 0;
  const primaryImage = generatedImages[0];
  const primaryImageSafe = Boolean(primaryImage && isSafeLocalImageUrl(primaryImage.url));

  const hasGeneratedMedia = hasGeneratedImages;

  const primaryPrompt = primaryImage
    ? (primaryImage.revisedPrompt || primaryImage.prompt || "").trim()
    : "";
  const primaryFilename = primaryImage ? makeDownloadFilename(primaryImage.prompt) : "";
  const primaryDownloadHref =
    primaryImage && primaryImageSafe
      ? buildImageDownloadUrl(primaryImage.url, primaryFilename)
      : "";

  const reasoningText = getReasoningText(compat);
  const hasThinking = reasoningText.length > 0;
  const isActivelyThinking = Boolean(
    isStreaming &&
      (compat.isThinking ||
        (!message.content &&
          toolExecutions.length === 0 &&
          !hasGeneratedMedia &&
          !compat.isGeneratingImage &&
          hasThinking))
  );
  const hasRunningTool = (message.toolExecutions ?? []).some(
    (t) => t.status === "running"
  );
  const showImageGeneratingCard = Boolean(isStreaming && compat.isGeneratingImage);
  const showTypingPlaceholder =
    isStreaming &&
    !showImageGeneratingCard &&
    !message.content &&
    !hasThinking &&
    toolExecutions.length === 0 &&
    !hasGeneratedMedia;
  const showThinkingSpinner =
    isStreaming &&
    !showImageGeneratingCard &&
    !hasRunningTool &&
    (isActivelyThinking || showTypingPlaceholder);
  const creditUsage = getCreditUsage(compat);

  return (
    <article className="cortex-msg-enter group w-full min-w-0">
      {hasThinking && (
        <ThinkingBlock
          content={reasoningText}
          isThinking={isActivelyThinking}
          durationMs={getThinkingDurationMs(compat)}
        />
      )}

      {toolExecutions.length > 0 && (
        <div className="space-y-2.5">
          {toolExecutions.map((exec) => (
            <div key={exec.id}>
              {exec.beforeText && exec.beforeText.trim().length > 0 && (
                <div className="mb-2">
                  <MemoMarkdownRenderer
                    content={exec.beforeText}
                    isStreaming={false}
                    onOpenArtifact={onOpenArtifact}
                    onNotify={onNotify}
                  />
                </div>
              )}
              {isWebTool(exec) ? (
                <WebToolCard execution={exec} />
              ) : (
                <TerminalCard execution={exec} />
              )}
            </div>
          ))}
        </div>
      )}

      {/* Assistant intro text renders cleanly ABOVE the generated image */}
      {message.content && (
        <div className={toolExecutions.length > 0 ? "mt-3" : ""}>
          <MemoMarkdownRenderer
            content={revealedContent}
            isStreaming={isStreaming && !hasRunningTool && !showImageGeneratingCard}
            onOpenArtifact={onOpenArtifact}
            onNotify={onNotify}
          />
        </div>
      )}

      {/* White orbiting ball while the AI is thinking / about to answer */}
      {showThinkingSpinner && (
        <div
          role="status"
          aria-live="polite"
          className="mt-2 flex items-center"
        >
          <span className="cortex-orbit-spinner" aria-hidden="true" />
          <span className="sr-only">{t("thinking.thinking")}</span>
        </div>
      )}

      {/* Clean frameless rounded image result(s) */}
      {hasGeneratedImages && (
        <div
          className={`flex flex-col items-start gap-3 ${
            message.content || toolExecutions.length > 0 ? "mt-3.5" : ""
          }`}
        >
          {generatedImages.map((img) => (
            <GeneratedImageCard
              key={img.id}
              item={img}
              messageId={message.id}
              isStreaming={isStreaming}
              isMulti={generatedImages.length > 1}
              onPreview={onPreviewImage}
              onEdit={onEditGeneratedImage}
              onRegenerateOptions={onRegenerateImageWithOptions}
              onNotify={onNotify}
            />
          ))}
        </div>
      )}

      {/* Minimal rounded generating shimmer placeholder */}
      {showImageGeneratingCard && (
        <div
          aria-live="polite"
          style={{ aspectRatio: getAspectRatioCssValue(compat.imageGenMeta?.ratio) }}
          className={`relative flex max-h-[360px] min-h-[200px] w-full items-center justify-center overflow-hidden rounded-[24px] bg-[var(--bg-surface)] px-6 py-10 text-center ring-1 ring-inset ring-black/[0.05] sm:rounded-[28px] dark:ring-white/[0.07] ${
            hasGeneratedImages || message.content || toolExecutions.length > 0
              ? "mt-3.5"
              : ""
          }`}
        >
          <div
            aria-hidden="true"
            className="absolute inset-0 animate-pulse bg-gradient-to-br from-black/[0.02] via-transparent to-black/[0.04] dark:from-white/[0.03] dark:via-transparent dark:to-white/[0.05]"
          />
          <span className="relative text-[13px] font-medium text-[var(--ink-muted)]">
            {compat.imageGenMeta?.referenceCount
              ? compat.imageGenMeta.referenceCount > 1
                ? t("message.composingImages", { count: fmt.number(compat.imageGenMeta.referenceCount) })
                : t("message.editingImage")
              : t("message.creatingImage")}
          </span>
        </div>
      )}

      {message.error && (
        <div className="mt-3 flex items-start gap-2 rounded-2xl border border-red-900/40 bg-red-950/25 px-3.5 py-2.5 text-[13px] text-red-400 dark:text-red-300">
          <AlertCircle
            className="mt-0.5 h-4 w-4 shrink-0 text-red-400"
            strokeWidth={1.75}
          />
          <span className="min-w-0 flex-1 break-words">{message.error}</span>
        </div>
      )}

      {/* Clean minimal icon-only action bar beneath message / image */}
      {!isStreaming &&
        (message.content ||
          message.error ||
          toolExecutions.length > 0 ||
          hasGeneratedMedia) && (
          <div
            className={`mt-2.5 flex items-center gap-1 transition-opacity duration-150 ${
              hasGeneratedMedia
                ? "opacity-85 hover:opacity-100"
                : "opacity-75 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100"
            }`}
          >
            {onRetry && hasGeneratedMedia && (
              <button
                type="button"
                onClick={() => onRetry(message.id)}
                aria-label={t("message.regenerate")}
                title={t("message.regenerate")}
                className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <RotateCcw className="h-[16px] w-[16px]" strokeWidth={1.65} />
              </button>
            )}

            {hasGeneratedMedia && primaryDownloadHref && (
              <a
                href={primaryDownloadHref}
                download={primaryFilename}
                aria-label={t("message.downloadImage")}
                title={t("common.download")}
                className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <Download className="h-[16px] w-[16px]" strokeWidth={1.65} />
              </a>
            )}

            {(message.content || hasGeneratedMedia) && (
              <button
                type="button"
                onClick={handleCopy}
                aria-label={
                  message.content
                    ? t("message.copyResponse") : t("message.copyImage")
                }
                title={
                  message.content
                    ? t("common.copy") : t("message.copyImage")
                }
                className={`inline-flex cursor-pointer items-center justify-center gap-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] ${
                  hasGeneratedMedia
                    ? "h-8 min-w-8 rounded-full px-2 text-[var(--ink-muted)]"
                    : "h-7 rounded-md px-1.5 text-[var(--ink-faint)]"
                }`}
              >
                {copied ? (
                  <>
                    <Check
                      className="h-3.5 w-3.5 text-emerald-500"
                      strokeWidth={2.2}
                    />
                    <span className="text-emerald-500">{t("common.copied")}</span>
                  </>
                ) : (
                  <Copy
                    className={hasGeneratedMedia ? "h-[15px] w-[15px]" : "h-3.5 w-3.5"}
                    strokeWidth={1.65}
                  />
                )}
              </button>
            )}

            {/* Overflow ••• menu keeps Edit, Ratio, Size & Prompt accessible without cluttering the image */}
            {hasGeneratedImages && primaryImage && (
              <div ref={menuRef} className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((prev) => !prev)}
                  aria-label={t("message.moreImageOptions")}
                  aria-expanded={menuOpen}
                  title={t("common.moreOptions")}
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
                >
                  <MoreHorizontal className="h-[17px] w-[17px]" strokeWidth={1.7} />
                </button>

                {menuOpen && (
                  <div
                    role="menu"
                    className="absolute bottom-full left-0 z-40 mb-2 w-60 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-1.5 text-[12.5px] text-[var(--ink-primary)] shadow-2xl"
                  >
                    {onEditGeneratedImage && primaryImageSafe && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onEditGeneratedImage(primaryImage);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-bubble)]"
                      >
                        <Wand2 className="h-3.5 w-3.5 text-[var(--ink-muted)]" strokeWidth={1.7} />
                        <span>{t("message.editImage")}</span>
                      </button>
                    )}

                    {primaryPrompt && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          setShowPrompt((prev) => !prev);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-bubble)]"
                      >
                        <FileText
                          className="h-3.5 w-3.5 text-[var(--ink-muted)]"
                          strokeWidth={1.7}
                        />
                        <span>{showPrompt ? t("message.hidePrompt") : t("message.viewPrompt")}</span>
                      </button>
                    )}

                    {primaryImage.autoRouted && onAskAsText && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenuOpen(false);
                          onAskAsText(message.id);
                        }}
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-bubble)]"
                      >
                        <RotateCcw
                          className="h-3.5 w-3.5 text-[var(--ink-muted)]"
                          strokeWidth={1.7}
                        />
                        <span>{t("message.replyAsText")}</span>
                      </button>
                    )}

                    {onRegenerateImageWithOptions && (
                      <>
                        <div className="my-1.5 border-t border-[var(--border-hairline)]" />
                        <div className="px-2.5 py-1">
                          <div className="mb-1.5 text-[10.5px] font-medium text-[var(--ink-faint)]">
                            {t("message.aspectRatio")}
                          </div>
                          <div className="grid grid-cols-4 gap-1">
                            {IMAGE_RATIOS.map((r) => {
                              const active = r === primaryImage.ratio;
                              return (
                                <button
                                  key={r}
                                  type="button"
                                  onClick={() => {
                                    setMenuOpen(false);
                                    if (!active) {
                                      onRegenerateImageWithOptions(message.id, {
                                        ratio: r,
                                        size: primaryImage.size,
                                        imageId: primaryImage.id,
                                      });
                                    }
                                  }}
                                  className={`cursor-pointer rounded-lg py-1 font-mono text-[10.5px] transition-colors ${
                                    active
                                      ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-page)]"
                                      : "bg-[var(--bg-page)] text-[var(--ink-secondary)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
                                  }`}
                                >
                                  {r}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <div className="px-2.5 pt-1 pb-1.5">
                          <div className="mb-1.5 text-[10.5px] font-medium text-[var(--ink-faint)]">
                            {t("message.resolution")}
                          </div>
                          <div className="grid grid-cols-4 gap-1">
                            {IMAGE_SIZES.map((s) => {
                              const active = s === primaryImage.size;
                              return (
                                <button
                                  key={s}
                                  type="button"
                                  onClick={() => {
                                    setMenuOpen(false);
                                    if (!active) {
                                      onRegenerateImageWithOptions(message.id, {
                                        ratio: primaryImage.ratio,
                                        size: s,
                                        imageId: primaryImage.id,
                                      });
                                    }
                                  }}
                                  className={`cursor-pointer rounded-lg py-1 font-mono text-[10.5px] transition-colors ${
                                    active
                                      ? "bg-[var(--ink-primary)] font-medium text-[var(--bg-page)]"
                                      : "bg-[var(--bg-page)] text-[var(--ink-secondary)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
                                  }`}
                                >
                                  {s}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {message.content && onSpeak && (
              <button
                type="button"
                onClick={() => onSpeak(message.id, message.content)}
                aria-label={isSpeaking ? t("message.stopReadAloudAria") : t("message.readAloudAria")}
                title={isSpeaking ? t("message.stopListening") : t("message.listen")}
                className={`inline-flex cursor-pointer items-center justify-center gap-1 text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] ${
                  hasGeneratedMedia
                    ? "ml-auto h-8 w-8 rounded-full"
                    : "h-7 rounded-md px-1.5"
                } ${
                  isSpeaking || isSpeechLoading
                    ? "text-[var(--ink-primary)]"
                    : hasGeneratedMedia
                      ? "text-[var(--ink-muted)]"
                      : "text-[var(--ink-faint)]"
                }`}
              >
                {isSpeechLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.8} />
                ) : isSpeaking ? (
                  <Square className="h-3 w-3 fill-current" />
                ) : (
                  <Volume2
                    className={hasGeneratedMedia ? "h-[17px] w-[17px]" : "h-3.5 w-3.5"}
                    strokeWidth={1.65}
                  />
                )}
              </button>
            )}

            {onRetry && !hasGeneratedMedia && (
              <button
                type="button"
                onClick={() => onRetry(message.id)}
                aria-label={t("message.regenerateResponse")}
                title={t("common.retry")}
                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-[var(--ink-faint)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.65} />
              </button>
            )}

            {typeof creditUsage === "number" && creditUsage > 0 && (
              <span className="ml-1 font-mono text-[10.5px] tabular-nums text-[var(--ink-faint)]">
                {fmt.number(creditUsage, { minimumFractionDigits: 3, maximumFractionDigits: 3 })} {t("message.creditsSuffix")}
              </span>
            )}
          </div>
        )}

      {/* Optional prompt drawer — completely hidden unless toggled from ••• */}
      {showPrompt && primaryPrompt && (
        <div className="mt-2 flex items-start gap-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--ink-muted)]">
          <p className="min-w-0 flex-1 break-words">{primaryPrompt}</p>
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(primaryPrompt);
                  setPromptCopied(true);
                  setTimeout(() => setPromptCopied(false), 1500);
                } catch {
                  onNotify?.(t("message.couldNotCopyPrompt"));
                }
              }}
              aria-label={t("message.copyPrompt")}
              title={t("message.copyPrompt")}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-faint)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
            >
              {promptCopied ? (
                <Check className="h-3 w-3 text-emerald-500" strokeWidth={2.2} />
              ) : (
                <Copy className="h-3 w-3" strokeWidth={1.7} />
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowPrompt(false)}
              aria-label={t("message.closePrompt")}
              className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-faint)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
            >
              <X className="h-3 w-3" strokeWidth={1.8} />
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

function areChatMessagePropsEqual(
  prev: ChatMessageProps,
  next: ChatMessageProps
): boolean {
  const a = prev.message as CompatMessage;
  const b = next.message as CompatMessage;
  return (
    a.id === b.id &&
    a.role === b.role &&
    a.content === b.content &&
    a.reasoning === b.reasoning &&
    a.thinking === b.thinking &&
    a.isThinking === b.isThinking &&
    a.isGeneratingImage === b.isGeneratingImage &&
    a.imageGenMeta === b.imageGenMeta &&
    a.generatedImages === b.generatedImages &&
    a.thinkingDurationMs === b.thinkingDurationMs &&
    a.error === b.error &&
    a.toolExecutions === b.toolExecutions &&
    a.attachments === b.attachments &&
    a.usage === b.usage &&
    prev.isStreaming === next.isStreaming &&
    prev.isSpeaking === next.isSpeaking &&
    prev.isSpeechLoading === next.isSpeechLoading
  );
}

export const ChatMessage = memo(ChatMessageInner, areChatMessagePropsEqual);
