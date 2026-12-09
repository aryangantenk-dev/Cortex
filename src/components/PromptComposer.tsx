"use client";

import { useI18n } from "@/components/LocaleProvider";
/* eslint-disable @next/next/no-img-element */

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type CompositionEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import {
  ArrowUp,
  FileText,
  Paperclip,
  Square,
  Wand2,
  X,
} from "lucide-react";
import { ModelPicker } from "@/components/ModelPicker";
import {
  IMAGE_RATIOS,
  IMAGE_SIZES,
  isSafeLocalImageUrl,
  isSlashImagePrefix,
  type ImageRatio,
  type ImageSize,
} from "@/lib/image-tools";
import { createId } from "@/lib/storage";
import type { Attachment, ReasoningEffort } from "@/lib/types";

const MemoModelPicker = memo(ModelPicker);

export type ComposerAttachment = Attachment & {
  dataUrl?: string;
  url?: string;
  kind?: "image" | "text";
  isGeneratedEditRef?: boolean;
};

export interface ComposerSubmitOptions {
  ratioOverride?: ImageRatio;
  sizeOverride?: ImageSize;
  forceEditAttached?: boolean;
  forceImageTool?: boolean;
}

export interface PromptComposerHandle {
  clear: () => void;
  focus: () => void;
  setText: (value: string, focus?: boolean) => void;
  startImageEdit: (
    url: string,
    opts?: { name?: string; ratio?: ImageRatio; size?: ImageSize }
  ) => void;
}

const MAX_FILES = 5;
const MAX_FILE_BYTES = 200 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_DIM = 1408;
const MIN_TEXTAREA_HEIGHT = 24;
const MAX_TEXTAREA_HEIGHT = 180;

// Only pause Enter during active CJK/Hangul/Kana candidate confirmation so
// English/Indonesian/Latin mobile predictive text never blocks sending.
const CJK_KANA_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u3100-\u312f]/;

const EFFORT_CYCLE: ReadonlyArray<ReasoningEffort> = ["low", "medium", "high"];

const EFFORT_LABEL_KEYS: Record<
  ReasoningEffort,
  "composer.effortLow" | "composer.effortMed" | "composer.effortHigh"
> = {
  low: "composer.effortLow",
  medium: "composer.effortMed",
  high: "composer.effortHigh",
};

const EFFORT_LEVEL: Record<ReasoningEffort, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

const ACCEPTED_EXTENSIONS =
  "image/*,.txt,.md,.markdown,.json,.yaml,.yml,.toml,.xml,.csv,.tsv,.html,.htm,.css,.scss,.js,.mjs,.cjs,.jsx,.ts,.mts,.tsx,.py,.rb,.go,.rs,.java,.kt,.c,.h,.cpp,.hpp,.cs,.php,.sql,.sh,.bash,.zsh,.env,.log,.svg,.ini,.conf,.graphql,.prisma";

export interface PromptComposerProps {
  draftKey: string;
  reasoningEffort: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  selectedModel: string;
  modelLabel: string;
  availableModels: string[];
  onSelectModel: (modelId: string) => void;
  imageGenEnabled: boolean;
  isStreaming: boolean;
  isSendDisabled?: boolean;
  onSubmit: (
    text: string,
    attachments: ComposerAttachment[],
    options?: ComposerSubmitOptions
  ) => void;
  onStop: () => void;
  onOpenSettings: () => void;
  onNotify?: (message: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
}

function shouldUseNewlineOnEnter(): boolean {
  if (typeof window === "undefined") return false;
  const coarsePointer = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  return coarsePointer || (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isLikelyBinary(text: string): boolean {
  const sample = text.slice(0, 2000);
  let suspicious = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;
    if (code < 9 || (code > 13 && code < 32)) suspicious += 1;
  }
  return sample.length > 0 && suspicious / sample.length > 0.1;
}

async function compressImageFile(file: File): Promise<string> {
  const rawUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.readAsDataURL(file);
  });
  if (!rawUrl || file.size < 140 * 1024) return rawUrl;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = rawUrl;
    });
    const maxSide = Math.max(img.width, img.height);
    const scale = maxSide > MAX_IMAGE_DIM ? MAX_IMAGE_DIM / maxSide : 1;
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return rawUrl;
    ctx.drawImage(img, 0, 0, width, height);
    const compressed = canvas.toDataURL("image/jpeg", 0.82);
    return compressed.length < rawUrl.length ? compressed : rawUrl;
  } catch {
    return rawUrl;
  }
}

function scheduleIdle(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === "function") {
    const id = w.requestIdleCallback(fn, { timeout: 600 });
    return () => {
      if (typeof w.cancelIdleCallback === "function") w.cancelIdleCallback(id);
    };
  }
  const id = window.setTimeout(fn, 0);
  return () => window.clearTimeout(id);
}

export const PromptComposer = memo(
  forwardRef<PromptComposerHandle, PromptComposerProps>(function PromptComposer(
    {
      draftKey,
      reasoningEffort,
      onReasoningEffortChange,
      selectedModel,
      modelLabel,
      availableModels,
      onSelectModel,
      imageGenEnabled,
      isStreaming,
      isSendDisabled = false,
      onSubmit,
      onStop,
      onOpenSettings,
      onNotify,
      placeholder = "Message Cortex...",
      autoFocus = false,
    },
    ref
  ) {
    const { t, fmt } = useI18n();
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const hasTextRef = useRef(false);
    const isSlashImageRef = useRef(false);
    const attachmentsRef = useRef<ComposerAttachment[]>([]);
    const isComposingRef = useRef(false);
    const compositionDataRef = useRef("");
    const shiftHeldOnKeyDownRef = useRef(false);
    const softKeyEnterAtRef = useRef(0);
    const rafIdRef = useRef<number | null>(null);
    const draftTimerRef = useRef<number | null>(null);
    const cancelIdleRef = useRef<(() => void) | null>(null);
    const lastHeightRef = useRef(MIN_TEXTAREA_HEIGHT);
    const lastLenRef = useRef(0);
    const lastNewlinesRef = useRef(0);

    const [hasText, setHasText] = useState(false);
    const [isSlashImage, setIsSlashImage] = useState(false);
    const [imageToolActive, setImageToolActive] = useState(false);
    const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
    const [isDragging, setIsDragging] = useState(false);
    const [editingImageHint, setEditingImageHint] = useState(false);
    const [ratioOverride, setRatioOverride] = useState<ImageRatio | "">("");
    const [sizeOverride, setSizeOverride] = useState<ImageSize | "">("");

    const imageToolActiveRef = useRef(false);
    const editingImageHintRef = useRef(false);
    const ratioOverrideRef = useRef<ImageRatio | "">("");
    const sizeOverrideRef = useRef<ImageSize | "">("");

    attachmentsRef.current = attachments;
    imageToolActiveRef.current = imageToolActive;
    editingImageHintRef.current = editingImageHint;
    ratioOverrideRef.current = ratioOverride;
    sizeOverrideRef.current = sizeOverride;

    const syncHasText = useCallback((raw: string) => {
      const nonEmpty = raw.trim().length > 0;
      if (nonEmpty !== hasTextRef.current) {
        hasTextRef.current = nonEmpty;
        setHasText(nonEmpty);
      }
      const nextSlash = raw.startsWith("/") ? isSlashImagePrefix(raw) : false;
      if (nextSlash !== isSlashImageRef.current) {
        isSlashImageRef.current = nextSlash;
        setIsSlashImage(nextSlash);
      }
    }, []);

    const scheduleResize = useCallback((force = false) => {
      const el = textareaRef.current;
      if (!el) return;
      const val = el.value;
      const len = val.length;
      let newlines = 0;
      for (let i = 0; i < len; i += 1) {
        if (val.charCodeAt(i) === 10) newlines += 1;
      }

      const shrank = len < lastLenRef.current || newlines < lastNewlinesRef.current;
      lastLenRef.current = len;
      lastNewlinesRef.current = newlines;

      if (!force && newlines === 0 && len < 52) {
        if (lastHeightRef.current !== MIN_TEXTAREA_HEIGHT) {
          el.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
          el.style.overflowY = "hidden";
          lastHeightRef.current = MIN_TEXTAREA_HEIGHT;
        }
        return;
      }

      if (rafIdRef.current !== null) return;
      const shouldMeasureShrink = force || shrank;
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        const target = textareaRef.current;
        if (!target) return;

        let next: number;
        if (shouldMeasureShrink) {
          target.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
          next = Math.min(
            MAX_TEXTAREA_HEIGHT,
            Math.max(MIN_TEXTAREA_HEIGHT, target.scrollHeight)
          );
        } else {
          const sh = target.scrollHeight;
          next =
            sh > lastHeightRef.current
              ? Math.min(MAX_TEXTAREA_HEIGHT, sh)
              : lastHeightRef.current;
        }

        if (next !== lastHeightRef.current || shouldMeasureShrink) {
          target.style.height = `${next}px`;
          target.style.overflowY = next >= MAX_TEXTAREA_HEIGHT ? "auto" : "hidden";
          lastHeightRef.current = next;
        }
      });
    }, []);

    const cancelDraftWrite = useCallback(() => {
      if (draftTimerRef.current !== null) {
        window.clearTimeout(draftTimerRef.current);
        draftTimerRef.current = null;
      }
      if (cancelIdleRef.current) {
        cancelIdleRef.current();
        cancelIdleRef.current = null;
      }
    }, []);

    const scheduleDraftSave = useCallback(
      (raw: string) => {
        cancelDraftWrite();
        draftTimerRef.current = window.setTimeout(() => {
          draftTimerRef.current = null;
          cancelIdleRef.current = scheduleIdle(() => {
            cancelIdleRef.current = null;
            try {
              if (raw.trim()) {
                window.localStorage.setItem(draftKey, raw);
              } else {
                window.localStorage.removeItem(draftKey);
              }
            } catch {
              // Ignore storage quota errors
            }
          });
        }, 400);
      },
      [cancelDraftWrite, draftKey]
    );

    useEffect(() => {
      return () => {
        if (rafIdRef.current !== null) window.cancelAnimationFrame(rafIdRef.current);
        cancelDraftWrite();
      };
    }, [cancelDraftWrite]);

    useEffect(() => {
      const el = textareaRef.current;
      if (!el) return;
      let saved = "";
      try {
        saved = window.localStorage.getItem(draftKey) || "";
      } catch {
        saved = "";
      }
      el.value = saved;
      syncHasText(saved);
      setAttachments([]);
      setImageToolActive(false);
      setEditingImageHint(false);
      setRatioOverride("");
      setSizeOverride("");
      scheduleResize(true);
    }, [draftKey, scheduleResize, syncHasText]);

    useEffect(() => {
      if (!autoFocus) return;
      const isTouch =
        typeof window !== "undefined" &&
        window.matchMedia("(pointer: coarse)").matches;
      if (!isTouch) {
        textareaRef.current?.focus();
      }
    }, [autoFocus]);

    const clearAll = useCallback(() => {
      const el = textareaRef.current;
      if (el) {
        el.value = "";
        el.style.height = `${MIN_TEXTAREA_HEIGHT}px`;
        el.style.overflowY = "hidden";
      }
      isComposingRef.current = false;
      compositionDataRef.current = "";
      lastHeightRef.current = MIN_TEXTAREA_HEIGHT;
      lastLenRef.current = 0;
      lastNewlinesRef.current = 0;
      syncHasText("");
      setAttachments((prev) => (prev.length > 0 ? [] : prev));
      setImageToolActive(false);
      setEditingImageHint(false);
      setRatioOverride("");
      setSizeOverride("");
      cancelDraftWrite();
      try {
        window.localStorage.removeItem(draftKey);
      } catch {
        // Ignore
      }
    }, [cancelDraftWrite, draftKey, syncHasText]);

    useImperativeHandle(
      ref,
      () => ({
        clear: clearAll,
        focus() {
          textareaRef.current?.focus();
        },
        setText(value: string, focus = false) {
          const el = textareaRef.current;
          if (!el) return;
          el.value = value;
          syncHasText(value);
          scheduleResize(true);
          scheduleDraftSave(value);
          if (focus) {
            el.focus();
            el.setSelectionRange(value.length, value.length);
          }
        },
        startImageEdit(url, opts) {
          if (!isSafeLocalImageUrl(url)) {
            onNotify?.(t("composer.imageUnavailableEdit"));
            return;
          }
          setAttachments((prev) => {
            if (prev.length >= MAX_FILES) {
              onNotify?.(t("composer.maxFiles", { max: fmt.number(MAX_FILES) }));
              return prev;
            }
            const isData = url.startsWith("data:");
            const nextAtt = {
              id: createId("att"),
              name: opts?.name || "generated.png",
              type: "image/png",
              mimeType: "image/png",
              size: 0,
              content: "",
              kind: "image" as const,
              isGeneratedEditRef: true,
              ...(isData ? { dataUrl: url } : { url }),
            } as unknown as ComposerAttachment;
            return [...prev, nextAtt];
          });
          setImageToolActive(true);
          setEditingImageHint(true);
          if (opts?.ratio) setRatioOverride(opts.ratio);
          if (opts?.size) setSizeOverride(opts.size);
          requestAnimationFrame(() => textareaRef.current?.focus());
        },
      }),
      [clearAll, onNotify, scheduleDraftSave, scheduleResize, syncHasText]
    );

    const ingestFiles = useCallback(
      async (fileList: FileList | File[]) => {
        const files = Array.from(fileList);
        if (files.length === 0) return;

        const current = attachmentsRef.current;
        const remaining = MAX_FILES - current.length;
        if (remaining <= 0) {
          onNotify?.(t("composer.maxFiles", { max: fmt.number(MAX_FILES) }));
          return;
        }

        const slice = files.slice(0, remaining);
        const added: ComposerAttachment[] = [];

        for (const file of slice) {
          if (file.type.startsWith("image/")) {
            if (file.size > MAX_IMAGE_BYTES) {
              onNotify?.(t("composer.skippedImageLimit", { name: file.name }));
              continue;
            }
            try {
              const dataUrl = await compressImageFile(file);
              const nextImg = {
                id: createId("att"),
                name: file.name || "image.jpg",
                type: dataUrl.startsWith("data:image/jpeg") ? "image/jpeg" : file.type,
                mimeType: dataUrl.startsWith("data:image/jpeg") ? "image/jpeg" : file.type,
                size: file.size,
                content: "",
                dataUrl,
                kind: "image" as const,
              } as unknown as ComposerAttachment;
              added.push(nextImg);
            } catch {
              onNotify?.(t("composer.couldNotRead", { name: file.name }));
            }
            continue;
          }

          if (file.size > MAX_FILE_BYTES) {
            onNotify?.(t("composer.skippedFileLimit", { name: file.name }));
            continue;
          }
          try {
            const text = await file.text();
            if (isLikelyBinary(text)) {
              onNotify?.(t("composer.skippedBinary", { name: file.name }));
              continue;
            }
            const nextAtt = {
              id: createId("att"),
              name: file.name,
              type: file.type || "text/plain",
              mimeType: file.type || "text/plain",
              size: file.size,
              content: text,
              kind: "text" as const,
            } as unknown as ComposerAttachment;
            added.push(nextAtt);
          } catch {
            onNotify?.(t("composer.couldNotRead", { name: file.name }));
          }
        }

        if (files.length > remaining) {
          onNotify?.(`Attached ${added.length} file(s); limit is ${MAX_FILES}.`);
        }
        if (added.length > 0) {
          setAttachments((prev) => [...prev, ...added].slice(0, MAX_FILES));
        }
      },
      [onNotify]
    );

    const handleFileChange = useCallback(
      (e: ChangeEvent<HTMLInputElement>) => {
        if (e.target.files) {
          void ingestFiles(e.target.files);
        }
        e.target.value = "";
      },
      [ingestFiles]
    );

    const handleDragOver = useCallback(
      (e: DragEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      },
      [isDragging]
    );

    const handleDragLeave = useCallback((e: DragEvent<HTMLFormElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setIsDragging(false);
      }
    }, []);

    const handleDrop = useCallback(
      (e: DragEvent<HTMLFormElement>) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) {
          void ingestFiles(e.dataTransfer.files);
        }
      },
      [ingestFiles]
    );

    const handlePaste = useCallback(
      (e: ClipboardEvent<HTMLTextAreaElement>) => {
        if (e.clipboardData.files?.length) {
          e.preventDefault();
          void ingestFiles(e.clipboardData.files);
        }
      },
      [ingestFiles]
    );

    const doSubmit = useCallback(() => {
      if (isStreaming) return;
      const el = textareaRef.current;
      const trimmed = (el?.value ?? "").trim();
      const currentAtts = attachmentsRef.current;
      const hasImg = currentAtts.some((a) => a.kind === "image");
      const forceEdit = editingImageHintRef.current && hasImg;
      const forceImgTool =
        imageToolActiveRef.current || forceEdit || isSlashImageRef.current;

      if (forceEdit && !trimmed) {
        onNotify?.(t("composer.describeEdit"));
        return;
      }
      if (imageToolActiveRef.current && !trimmed && currentAtts.length === 0) {
        onNotify?.(t("composer.describeImage"));
        return;
      }
      if (!trimmed && currentAtts.length === 0) return;

      const submitOpts: ComposerSubmitOptions | undefined =
        forceEdit ||
        forceImgTool ||
        ratioOverrideRef.current ||
        sizeOverrideRef.current
          ? {
              forceEditAttached: forceEdit || undefined,
              forceImageTool: forceImgTool || undefined,
              ratioOverride: ratioOverrideRef.current || undefined,
              sizeOverride: sizeOverrideRef.current || undefined,
            }
          : undefined;

      clearAll();
      onSubmit(trimmed, currentAtts, submitOpts);
    }, [clearAll, isStreaming, onNotify, onSubmit]);

    const handleFormSubmit = useCallback(
      (e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        doSubmit();
      },
      [doSubmit]
    );

    const handleInput = useCallback(
      (e: FormEvent<HTMLTextAreaElement>) => {
        const raw = e.currentTarget.value;
        syncHasText(raw);

        const nativeEvt = e.nativeEvent as InputEvent;
        if (!nativeEvt.isComposing && isComposingRef.current) {
          isComposingRef.current = false;
          compositionDataRef.current = "";
        }
        if (nativeEvt.isComposing && CJK_KANA_RE.test(compositionDataRef.current)) {
          return;
        }
        scheduleResize(false);
        scheduleDraftSave(raw);
      },
      [scheduleDraftSave, scheduleResize, syncHasText]
    );

    const handleCompositionStart = useCallback(
      (e: CompositionEvent<HTMLTextAreaElement>) => {
        isComposingRef.current = true;
        compositionDataRef.current = e.data || "";
      },
      []
    );

    const handleCompositionUpdate = useCallback(
      (e: CompositionEvent<HTMLTextAreaElement>) => {
        compositionDataRef.current = e.data || "";
      },
      []
    );

    const handleCompositionEnd = useCallback(
      (e: CompositionEvent<HTMLTextAreaElement>) => {
        isComposingRef.current = false;
        compositionDataRef.current = "";
        const raw = e.currentTarget.value;
        syncHasText(raw);
        scheduleResize(false);
        scheduleDraftSave(raw);
      },
      [scheduleDraftSave, scheduleResize, syncHasText]
    );

    const handleBlur = useCallback(() => {
      isComposingRef.current = false;
      compositionDataRef.current = "";
      shiftHeldOnKeyDownRef.current = false;
    }, []);

    const handleKeyDown = useCallback(
      (e: KeyboardEvent<HTMLTextAreaElement>) => {
        const nativeEvt = e.nativeEvent;
        const nativeIsComposing = Boolean(nativeEvt.isComposing);
        if (!nativeIsComposing && isComposingRef.current) {
          isComposingRef.current = false;
          compositionDataRef.current = "";
        }

        shiftHeldOnKeyDownRef.current = e.shiftKey;

        const isEnter =
          e.key === "Enter" ||
          e.code === "Enter" ||
          e.code === "NumpadEnter" ||
          nativeEvt.keyCode === 13;

        if (isEnter) {
          const isCjkCandidateConfirm =
            e.key === "Process" ||
            (nativeIsComposing && CJK_KANA_RE.test(compositionDataRef.current));
          if (isCjkCandidateConfirm) return;

          if (!shouldUseNewlineOnEnter() && (e.metaKey || e.ctrlKey || !e.shiftKey)) {
            e.preventDefault();
            doSubmit();
          }
          return;
        }

        if (
          !shouldUseNewlineOnEnter() &&
          (e.key === "Unidentified" || nativeEvt.keyCode === 229) &&
          !e.shiftKey
        ) {
          softKeyEnterAtRef.current = Date.now();
        }
      },
      [doSubmit]
    );

    const handleBeforeInput = useCallback(
      (e: FormEvent<HTMLTextAreaElement>) => {
        const nativeEvt = e.nativeEvent as InputEvent;
        if (
          nativeEvt.inputType !== "insertLineBreak" &&
          nativeEvt.inputType !== "insertParagraph"
        ) {
          return;
        }
        if (shiftHeldOnKeyDownRef.current) return;
        if (CJK_KANA_RE.test(compositionDataRef.current)) return;
        if (shouldUseNewlineOnEnter()) {
          softKeyEnterAtRef.current = 0;
          return;
        }

        if (Date.now() - softKeyEnterAtRef.current < 150) {
          e.preventDefault();
          softKeyEnterAtRef.current = 0;
          doSubmit();
        }
      },
      [doSubmit]
    );

    const cycleReasoning = useCallback(() => {
      const idx = EFFORT_CYCLE.indexOf(reasoningEffort);
      const next = EFFORT_CYCLE[(idx + 1) % EFFORT_CYCLE.length];
      onReasoningEffortChange(next);
    }, [onReasoningEffortChange, reasoningEffort]);

    const removeAttachment = useCallback((id: string) => {
      setAttachments((prev) => {
        const next = prev.filter((a) => a.id !== id);
        if (!next.some((a) => a.kind === "image")) {
          setEditingImageHint(false);
          if (!imageToolActiveRef.current) {
            setRatioOverride("");
            setSizeOverride("");
          }
        }
        return next;
      });
    }, []);

    const hasImageAtt = attachments.some((a) => a.kind === "image");
    const showInlineImageBar =
      imageGenEnabled &&
      (imageToolActive || isSlashImage || (editingImageHint && hasImageAtt));

    const effortBars = EFFORT_LEVEL[reasoningEffort] ?? 2;
    const canSend = !isStreaming && !isSendDisabled && (hasText || attachments.length > 0);
    const activePlaceholder =
      editingImageHint && hasImageAtt
        ? t("composer.describeEdit")
        : imageToolActive
          ? t("composer.describeImage")
          : placeholder || t("composer.placeholder");

    return (
      <form
        onSubmit={handleFormSubmit}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`rounded-2xl border bg-[var(--bg-surface)] transition-colors ${
          isDragging
            ? "border-zinc-400 dark:border-zinc-500"
            : "border-[var(--border-hairline)] focus-within:border-[var(--border-strong)]"
        }`}
      >
        {/* Contextual one-shot tool strip when Image tool is toggled, editing, or typing /image */}
        {showInlineImageBar && (
          <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--border-hairline)] px-3 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-bubble)] px-2 py-0.5 font-medium text-[var(--ink-secondary)]">
                <Wand2 className="h-3 w-3" strokeWidth={1.7} />
                <span>
                  {editingImageHint && hasImageAtt ? t("composer.editImage") : t("composer.createImage")}
                </span>
              </span>

              <select
                aria-label={t("composer.aspectRatioAria")}
                value={ratioOverride}
                disabled={isStreaming}
                onChange={(e) => setRatioOverride(e.target.value as ImageRatio | "")}
                className="h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-page)] px-2 font-mono text-[11px] text-[var(--ink-secondary)] outline-none hover:border-[var(--border-strong)]"
              >
                <option value="">{t("composer.ratioAuto")}</option>
                {IMAGE_RATIOS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>

              <select
                aria-label={t("composer.resolutionTierAria")}
                value={sizeOverride}
                disabled={isStreaming}
                onChange={(e) => setSizeOverride(e.target.value as ImageSize | "")}
                className="h-8 cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-page)] px-2 font-mono text-[11px] text-[var(--ink-secondary)] outline-none hover:border-[var(--border-strong)]"
              >
                <option value="">{t("composer.sizeAuto")}</option>
                {IMAGE_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            {(editingImageHint || imageToolActive) && (
              <button
                type="button"
                onClick={() => {
                  setImageToolActive(false);
                  setEditingImageHint(false);
                  setRatioOverride("");
                  setSizeOverride("");
                  setAttachments((prev) =>
                    prev.filter((a) => !a.isGeneratedEditRef)
                  );
                }}
                aria-label={t("composer.turnOffImageTool")}
                className="inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-3 w-3" strokeWidth={1.8} />
              </button>
            )}
          </div>
        )}

        {/* Attached file & image chips */}
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
            {attachments.map((att) => {
              const rawThumb = att.dataUrl || att.url;
              const thumbSrc =
                rawThumb && isSafeLocalImageUrl(rawThumb) ? rawThumb : "";
              return (
                <div
                  key={att.id}
                  className="inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-page)] px-2 py-1 text-[11.5px] text-[var(--ink-secondary)]"
                >
                  {att.kind === "image" && thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={att.name}
                      className="h-4 w-4 shrink-0 rounded object-cover"
                    />
                  ) : (
                    <FileText
                      className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]"
                      strokeWidth={1.6}
                    />
                  )}
                  <span className="truncate font-medium">{att.name}</span>
                  {typeof att.size === "number" && att.size > 0 && (
                    <span className="shrink-0 font-mono text-[10px] text-[var(--ink-muted)]">
                      {formatBytes(att.size)}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => removeAttachment(att.id)}
                    aria-label={t("composer.removeAttachmentAria", { name: att.name })}
                    className="ml-0.5 inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
                  >
                    <X className="h-3 w-3" strokeWidth={1.8} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Uncontrolled unified input area — zero parent re-renders per keystroke */}
        <div className="px-3.5 pt-3 pb-1.5">
          <textarea
            ref={textareaRef}
            rows={1}
            defaultValue=""
            onInput={handleInput}
            onBeforeInput={handleBeforeInput}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onBlur={handleBlur}
            onCompositionStart={handleCompositionStart}
            onCompositionUpdate={handleCompositionUpdate}
            onCompositionEnd={handleCompositionEnd}
            placeholder={activePlaceholder}
            aria-label={t("composer.messageAria")}
            enterKeyHint="enter"
            style={{ height: `${MIN_TEXTAREA_HEIGHT}px`, overflowY: "hidden" }}
            className="editorial-scroll block max-h-[180px] w-full resize-none bg-transparent text-[15px] leading-[1.5] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none sm:text-[14.5px]"
          />
        </div>

        {/* Single clean bottom control row */}
        <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_EXTENSIONS}
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming}
              aria-label={t("composer.attachAria")}
              title={t("composer.attachTitle")}
              className="pressable inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-40"
            >
              <Paperclip className="h-4 w-4" strokeWidth={1.65} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={cycleReasoning}
              disabled={isStreaming}
              aria-label={t("composer.reasoningAria", { effort: t(EFFORT_LABEL_KEYS[reasoningEffort]) })}
              title={t("composer.reasoningTitle", { effort: t(EFFORT_LABEL_KEYS[reasoningEffort]) })}
              className="pressable inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-page)]/60 px-3 text-[12px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-40"
            >
              <span
                aria-hidden="true"
                className="inline-flex items-end gap-[2px] pb-[1px]"
              >
                {[1, 2, 3].map((bar) => (
                  <span
                    key={bar}
                    style={{ height: `${bar * 3 + 2}px` }}
                    className={`w-[2.5px] rounded-full transition-colors ${
                      bar <= effortBars
                        ? "bg-[var(--ink-primary)]"
                        : "bg-zinc-300 dark:bg-zinc-700"
                    }`}
                  />
                ))}
              </span>
              <span>{t(EFFORT_LABEL_KEYS[reasoningEffort])}</span>
            </button>

            <MemoModelPicker
              variant="pill"
              placement="top"
              selectedModel={selectedModel}
              modelLabel={modelLabel}
              availableModels={availableModels}
              onSelectModel={onSelectModel}
              onOpenSettings={onOpenSettings}
              disabled={isStreaming}
            />
          </div>

          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              aria-label={t("composer.stopGenerating")}
              title={t("composer.stopGenerating")}
              className="pressable inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-zinc-900 text-zinc-50 transition-opacity hover:opacity-90 dark:bg-zinc-100 dark:text-zinc-950"
            >
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!canSend}
              aria-label={t("composer.sendMessage")}
              title={t("composer.sendMessage")}
              className="pressable inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-zinc-900 text-zinc-50 transition-all hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-25 dark:bg-zinc-100 dark:text-zinc-950"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.2} aria-hidden="true" />
            </button>
          )}
        </div>
      </form>
    );
  })
);
