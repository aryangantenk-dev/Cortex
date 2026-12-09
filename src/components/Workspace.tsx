"use client";

import { useI18n } from "@/components/LocaleProvider";
/* eslint-disable @next/next/no-img-element */

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { ArrowDown, Coins, Download, Menu, RotateCcw, SquarePen, X } from "lucide-react";
import { SignInModal } from "@/components/AuthControls";
import { ChatMessage, type CompatMessage } from "@/components/ChatMessage";
import {
  PromptComposer,
  type ComposerAttachment,
  type ComposerSubmitOptions,
  type PromptComposerHandle,
} from "@/components/PromptComposer";
import { AskQuestionsCard } from "@/components/AskQuestionsCard";
import {
  SettingsModal,
  type SettingsView,
  type WorkspaceSettings,
} from "@/components/SettingsModal";
import {
  ASK_USER_QUESTIONS_TOOL_DEF,
  buildAskQuestionsSystemHint,
  formatAnswersAsUserMessage,
  parseAskQuestionsArgs,
  type AskQuestionAnswer,
  type PendingQuestionBatch,
} from "@/lib/ask-questions-tool";
import {
  FETCH_WEBSITE_TOOL_DEF,
  RUN_TERMINAL_COMMAND_TOOL_DEF,
  SEND_TERMINAL_INPUT_TOOL_DEF,
  WEB_SEARCH_TOOL_DEF,
  WRITE_FILE_TOOL_DEF,
  buildSandboxToolsSystemHint,
  buildWebToolsSystemHint,
  type FunctionToolDef,
} from "@/lib/chat-tools";
import {
  DEFAULT_USER_PROFILE,
  buildPersonalizedSystemPrompt,
  clearAllUserLocalData,
  persistUserProfile,
  readStoredUserProfile,
  type UserProfile,
} from "@/lib/user-profile";
import { Sidebar } from "@/components/Sidebar";
import { WelcomeScreen } from "@/components/WelcomeScreen";
import { useWebContainer } from "@/hooks/useWebContainer";
import {
  GENERATE_IMAGE_TOOL_DEF,
  hasImageGenerationIntent,
  buildImageDownloadUrl,
  buildImageToolSystemHint,
  extractInlineImageHints,
  isImageCapabilityRefusal,
  isLegacyImageModelId,
  isSafeLocalImageUrl,
  isSlashImagePrefix,
  looksLikeDirectImageRequest,
  normalizeImageRatio,
  normalizeImageSize,
  parseSlashImageCommand,
  type GeneratedImageItem,
  type ImageRatio,
  type ImageSize,
} from "@/lib/image-tools";
import { createId } from "@/lib/storage";
import { addImageCredits, mergeCreditUsage } from "@/lib/credit-usage";
import {
  CURATED_MODELS,
  getModelDisplayLabel,
  type ChatMessage as ChatMessageType,
  type Conversation,
  type ReasoningEffort,
  type ToolExecution,
} from "@/lib/types";
import { applyCarriageReturns, type CommandResult, type WriteFileResult } from "@/lib/webcontainer";
import {
  E2BInfraError,
  runE2BTerminalCommand,
  sendE2BTerminalInput,
  writeE2BFile,
} from "@/lib/e2b-terminal";

const MemoWelcomeScreen = memo(WelcomeScreen);

const STORAGE_CONVS_KEY = "kimi_editorial_conversations_v1";
const STORAGE_CONVS_LEGACY = "kimi_editorial_conversations";
const STORAGE_SETTINGS_KEY = "kimi_editorial_settings_v1";
const STORAGE_SETTINGS_LEGACY = "kimi_editorial_settings";
const STORAGE_ACTIVE_KEY = "kimi_editorial_active_id_v1";
const STORAGE_ACTIVE_JOB_KEY = "kimi_editorial_active_job_v1";
const STORAGE_DRAFT_KEY = "kimi_editorial_draft_v1";
const STORAGE_TTS_SPEED_KEY = "kimi_editorial_tts_speed_v1";

const GUEST_SCOPE = "__guest__";
// Interactive terminal flows (run + several send_terminal_input rounds) need
// more headroom than a single run/answer cycle.
const MAX_TOOL_ROUNDS = 8;
const DEFAULT_MODEL = CURATED_MODELS[0]?.id || "nvidia/nemotron-3-ultra-550b-a55b";
const PREVIOUS_DEFAULT_MODEL_IDS = new Set(["moonshotai/kimi-k3.1-pro", "cortex/max"]);
const DEFAULT_MAX_TOKENS = 16384;
const POLL_INTERVAL_MS = 240;
const BASE_DOC_TITLE = "Cortex — AI Workspace";
const LEGACY_MEDIA_KEYS = ["generatedVideos", "videoGenMeta", "isGeneratingVideo"] as const;
function dropLegacyMediaKeys<T extends object>(msg: T): T {
  const copy = { ...msg } as unknown as Record<string, unknown>;
  for (const key of LEGACY_MEDIA_KEYS) delete copy[key];
  return copy as unknown as T;
}
const CORE_TEXT_SYSTEM_PROMPT =
  "You are Cortex, a helpful AI assistant. By default, ALWAYS respond directly with clear, natural text in the user's language. Use your tools proactively: search the web and read pages for anything current or factual, and run commands or write files in the in-browser sandbox when the user asks to execute or build something. Only generate an image when the user explicitly commands or asks to create, draw, or edit one - never invent or describe a fake image for greetings, casual chat, or text questions. If asked about your capabilities, note that you can chat in text, search the web, run commands and code in an in-browser sandbox, and create/edit images (1K-4K) when requested. You cannot generate or edit videos; if asked, say so briefly and offer an image instead. When the user asks to SEE code (e.g. show the HTML/CSS/JS), put the actual code in your reply inside a fenced code block right away - never announce code and then send nothing; only use write_file when they ask to save, run, or preview it.";
const TRIVIAL_GREETING_RE =
  /^(?:hi+|he+y+|hello+|yo+|sup|hola|halo+|hai+|pagi|siang|sore|malam|selamat\s+(?:pagi|siang|sore|malam)|good\s+(?:morning|afternoon|evening|night)|p+|tes|test|testing|ping|ok(?:ay|e)?|sip|siap|thanks?|thank\s+you|thx|ty|makasih|terima\s+kasih|mantap|keren|nice|cool|bye|dadah)(?:\s+(?:cortex|ai|bro|kak|min|there))?[!?.,~\s]*$/i;
const TTS_SPEEDS = [0.85, 1, 1.25, 1.5] as const;

const FALLBACK_MODEL_IDS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "nvidia/nemotron-3-ultra-550b-a55b", label: "Nemotron 3 Ultra 550B" },
  { id: "cortex/max", label: "max" },
  { id: "tencent/hy4-preview", label: "Hunyuan 4 Preview" },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
];

const DEFAULT_SETTINGS: WorkspaceSettings = {
  theme: "dark",
  model: DEFAULT_MODEL,
  reasoningEffort: "medium",
  systemPrompt: "",
  temperature: 0.6,
  maxTokens: DEFAULT_MAX_TOKENS,
};

interface NormalizedUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  credits?: number;
}

interface CreditBalanceState {
  balance: number;
  available: number;
  held: number;
  isGuest: boolean;
}

type MessagePatch = {
  content?: string;
  reasoning?: string;
  isThinking?: boolean;
  isGeneratingImage?: boolean;
  imageGenMeta?: CompatMessage["imageGenMeta"];
  generatedImages?: GeneratedImageItem[];
  thinkingDurationMs?: number;
  toolExecutions?: ToolExecution[];
  usage?: NormalizedUsage;
  error?: string | undefined;
};

interface ApiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type ApiMessageContent =
  | string
  | null
  | Array<
      | { type: "text"; text: string }
      | { type: "image_url"; image_url: { url: string } }
    >;

interface ApiChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: ApiMessageContent;
  reasoning_content?: string | null;
  tool_calls?: ApiToolCall[];
  tool_call_id?: string;
  name?: string;
}

interface PersistedJobRecord {
  jobId: string;
  token: string;
  convId: string;
  msgId: string;
  model: string;
  reasoningEffort: ReasoningEffort;
  temperature: number;
  maxTokens: number;
  systemPrompt: string;
  roundOffset: number;
  apiMessages: ApiChatMessage[];
  startedAt: number;
}

interface JobPollResponse {
  id: string;
  model: string;
  status: "queued" | "running" | "awaiting_tools" | "completed" | "error" | "cancelled";
  statusNote: string | null;
  contentDelta: string;
  contentReset: boolean;
  contentLength: number;
  reasoningDelta: string;
  reasoningReset: boolean;
  reasoningLength: number;
  thinkingDurationMs: number;
  toolCalls: ApiToolCall[];
  toolExecutions: ToolExecution[] | null;
  usage: NormalizedUsage | null;
  finishReason: string | null;
  error: string | null;
  errorCode: number | string | null;
  generatedImages?: GeneratedImageItem[];
  imagesReset?: boolean;
  imageGen?: {
    prompt: string;
    ratio: ImageRatio;
    size: ImageSize;
    referenceCount: number;
  } | null;
  retryCount: number;
  updatedAt: string;
}

interface StreamTurnResult {
  content: string;
  reasoning: string;
  toolCalls: ApiToolCall[];
  usage?: NormalizedUsage;
  error?: string;
  errorCode?: string;
  requiresSignIn?: boolean;
}

function normalizeEmailScope(email?: string | null): string | null {
  if (typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function scopedKey(base: string, email: string | null): string {
  return email ? `${base}:${email}` : base;
}

function sanitizePublicText(text: string): string {
  return text
    .replace(/:free\b/gi, "")
    .replace(/\b(free[- ]tier|free model|for free)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function isToolSchemaUnsupportedError(errorText?: string): boolean {
  if (!errorText) return false;
  return /\b(tool|tools|function[_ ]?call|tool_choice)\b.*\b(not support|unsupported|invalid|not allow|unrecognized|cannot|rejected|400|422)\b|\b(not support|unsupported)\b.*\b(tool|function)\b/i.test(
    errorText
  );
}

function getLatestGeneratedImage(messages: ChatMessageType[]): GeneratedImageItem | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as CompatMessage;
    if (m.role === "assistant" && m.generatedImages?.length) {
      const last = m.generatedImages[m.generatedImages.length - 1];
      if (last?.url && isSafeLocalImageUrl(last.url)) return last;
    }
  }
  return null;
}

function getImmediatelyPrecedingGeneratedImage(
  messages: ChatMessageType[]
): GeneratedImageItem | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as CompatMessage;
    if (m.role === "assistant") {
      if (m.generatedImages?.length) {
        const last = m.generatedImages[m.generatedImages.length - 1];
        if (last?.url && isSafeLocalImageUrl(last.url)) return last;
      }
      return null;
    }
  }
  return null;
}

function scheduleIdle(fn: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === "function") {
    const id = w.requestIdleCallback(fn, { timeout: 800 });
    return () => {
      if (typeof w.cancelIdleCallback === "function") w.cancelIdleCallback(id);
    };
  }
  const id = window.setTimeout(fn, 0);
  return () => window.clearTimeout(id);
}

function stripMarkdownForSpeech(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, " code snippet omitted. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]{1,3}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSpeechChunks(raw: string, maxLen = 680): string[] {
  const clean = stripMarkdownForSpeech(raw);
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if (!s) continue;
    if (buf.length + s.length + 1 <= maxLen) {
      buf = buf ? `${buf} ${s}` : s;
    } else {
      if (buf) chunks.push(buf);
      if (s.length <= maxLen) {
        buf = s;
      } else {
        for (let i = 0; i < s.length; i += maxLen) chunks.push(s.slice(i, i + maxLen));
        buf = "";
      }
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

function normalizeUsage(raw: unknown): NormalizedUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const u = raw as Record<string, unknown>;
  const prompt =
    typeof u.promptTokens === "number"
      ? u.promptTokens
      : typeof u.prompt_tokens === "number"
        ? u.prompt_tokens
        : 0;
  const completion =
    typeof u.completionTokens === "number"
      ? u.completionTokens
      : typeof u.completion_tokens === "number"
        ? u.completion_tokens
        : 0;
  const total =
    typeof u.totalTokens === "number"
      ? u.totalTokens
      : typeof u.total_tokens === "number"
        ? u.total_tokens
        : prompt + completion;
  const credits = typeof u.credits === "number" && Number.isFinite(u.credits)
    ? Math.max(0, u.credits)
    : undefined;
  if (prompt === 0 && completion === 0 && total === 0 && credits === undefined) return undefined;
  return {
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: total,
    ...(credits !== undefined ? { credits } : {}),
  };
}

/** Scrubs legacy external vendor URLs & model slugs when hydrating localStorage threads */
function sanitizeStoredMessage(m: ChatMessageType): ChatMessageType {
  const cm = m as CompatMessage;
  const cleanedImages = Array.isArray(cm.generatedImages)
    ? cm.generatedImages.map((img) => ({
        id: img.id,
        url: isSafeLocalImageUrl(img.url) ? img.url : "",
        prompt: img.prompt || "",
        size: normalizeImageSize(img.size),
        ratio: normalizeImageRatio(img.ratio),
        dimensions: img.dimensions || "",
        durationMs: img.durationMs,
        revisedPrompt: img.revisedPrompt,
        mode: img.mode || "text2img",
        referenceCount: img.referenceCount,
        autoRouted: img.autoRouted,
      }))
    : undefined;

  const cleanedMeta = cm.imageGenMeta
    ? {
        size: normalizeImageSize(cm.imageGenMeta.size),
        ratio: normalizeImageRatio(cm.imageGenMeta.ratio),
        referenceCount: cm.imageGenMeta.referenceCount,
      }
    : undefined;

  const cleanedAtts = Array.isArray(cm.attachments)
    ? (cm.attachments as ComposerAttachment[]).map((att) => {
        if (att.kind === "image" && att.url && !isSafeLocalImageUrl(att.url)) {
          return { ...att, url: "" };
        }
        return att;
      })
    : cm.attachments;

  return {
    ...dropLegacyMediaKeys(cm),
    isStreaming: false,
    isThinking: false,
    isGeneratingImage: false,
    ...(cleanedImages ? { generatedImages: cleanedImages } : {}),
    ...(cleanedMeta ? { imageGenMeta: cleanedMeta } : {}),
    ...(cleanedAtts ? { attachments: cleanedAtts } : {}),
  } as ChatMessageType;
}

function readStoredConversations(email: string | null): Conversation[] {
  if (typeof window === "undefined") return [];
  try {
    const key = scopedKey(STORAGE_CONVS_KEY, email);
    const raw =
      localStorage.getItem(key) ||
      (!email ? localStorage.getItem(STORAGE_CONVS_LEGACY) : null);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as Conversation[]).map((conv) => ({
      ...conv,
      model: isLegacyImageModelId(conv.model) ? DEFAULT_MODEL : conv.model,
      messages: Array.isArray(conv.messages)
        ? conv.messages.map(sanitizeStoredMessage)
        : [],
    }));
  } catch {
    return [];
  }
}

function persistConversations(conversations: Conversation[], email: string | null) {
  if (typeof window === "undefined") return;
  const key = scopedKey(STORAGE_CONVS_KEY, email);
  try {
    localStorage.setItem(key, JSON.stringify(conversations));
  } catch {
    try {
      const compact = conversations.map((c) => ({
        ...c,
        messages: c.messages.map((m) => {
          const cm = m as CompatMessage;
          if (
            cm.generatedImages?.some(
              (img) => img.url.startsWith("data:") && img.url.length > 200_000
            )
          ) {
            return {
              ...cm,
              generatedImages: cm.generatedImages.map((img) =>
                img.url.startsWith("data:") && img.url.length > 200_000
                  ? { ...img, url: "" }
                  : img
              ),
            };
          }
          return m;
        }),
      }));
      localStorage.setItem(key, JSON.stringify(compact));
    } catch {
      try {
        const trimmed = conversations.slice(
          0,
          Math.max(5, Math.floor(conversations.length * 0.7))
        );
        localStorage.setItem(key, JSON.stringify(trimmed));
      } catch {
        // Ignore storage quota errors
      }
    }
  }
}

function readStoredSettings(email: string | null): WorkspaceSettings {
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  try {
    const key = scopedKey(STORAGE_SETTINGS_KEY, email);
    const raw =
      localStorage.getItem(key) ||
      (!email ? localStorage.getItem(STORAGE_SETTINGS_LEGACY) : null);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<WorkspaceSettings> & {
      defaultModel?: string;
    };
    const effort: ReasoningEffort =
      parsed.reasoningEffort === "low" ||
      parsed.reasoningEffort === "medium" ||
      parsed.reasoningEffort === "high"
        ? parsed.reasoningEffort
        : "medium";
    const storedMax =
      typeof parsed.maxTokens === "number" && Number.isFinite(parsed.maxTokens)
        ? Math.min(32768, Math.max(256, parsed.maxTokens))
        : DEFAULT_MAX_TOKENS;
    const maxTokens = storedMax === 8192 ? DEFAULT_MAX_TOKENS : storedMax;
    const rawModel =
      typeof parsed.model === "string" && parsed.model.trim()
        ? parsed.model.trim()
        : typeof parsed.defaultModel === "string" && parsed.defaultModel.trim()
          ? parsed.defaultModel.trim()
          : DEFAULT_MODEL;
    return {
      theme: parsed.theme === "light" ? "light" : "dark",
      model:
        isLegacyImageModelId(rawModel) || PREVIOUS_DEFAULT_MODEL_IDS.has(rawModel)
          ? DEFAULT_MODEL
          : rawModel,
      reasoningEffort: effort,
      systemPrompt: typeof parsed.systemPrompt === "string" ? parsed.systemPrompt : "",
      temperature:
        typeof parsed.temperature === "number" && Number.isFinite(parsed.temperature)
          ? Math.min(1.5, Math.max(0, parsed.temperature))
          : DEFAULT_SETTINGS.temperature,
      maxTokens,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function persistSettings(settings: WorkspaceSettings, email: string | null) {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(
      scopedKey(STORAGE_SETTINGS_KEY, email),
      JSON.stringify(settings)
    );
  } catch {
    // Ignore storage quota errors
  }
}

function readPersistedJob(email: string | null): PersistedJobRecord | null {
  if (typeof window === "undefined") return null;
  const key = scopedKey(STORAGE_ACTIVE_JOB_KEY, email);
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedJobRecord>;
    if (!parsed.jobId || !parsed.token || !parsed.convId || !parsed.msgId) return null;
    if (
      typeof parsed.startedAt === "number" &&
      Date.now() - parsed.startedAt > 3 * 60 * 60 * 1000
    ) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed as PersistedJobRecord;
  } catch {
    return null;
  }
}

function savePersistedJob(record: PersistedJobRecord | null, email: string | null) {
  if (typeof window === "undefined") return;
  const key = scopedKey(STORAGE_ACTIVE_JOB_KEY, email);
  try {
    if (!record) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Ignore storage quota errors
  }
}

function makeTitleFromPrompt(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, " ").trim();
  if (!cleaned) return "New thread";
  return cleaned.length > 52 ? `${cleaned.slice(0, 52).trimEnd()}…` : cleaned;
}

function makeLightboxFilename(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 42);
  return `cortex-${slug || "image"}.png`;
}

function extractImageInputs(attachments?: ComposerAttachment[]): string[] {
  if (!attachments || attachments.length === 0) return [];
  const out: string[] = [];
  for (const att of attachments) {
    if (att.kind === "image") {
      const src = att.dataUrl || att.url;
      if (src && isSafeLocalImageUrl(src)) out.push(src);
    }
  }
  return out;
}

function toApiMessages(historyMessages: ChatMessageType[]): {
  apiMessages: ApiChatMessage[];
  hasImages: boolean;
} {
  let hasImages = false;
  const apiMessages: ApiChatMessage[] = historyMessages.map((m) => {
    const compat = m as CompatMessage;
    if (m.role === "user") {
      const atts = (m.attachments ?? []) as ComposerAttachment[];
      const textBlocks: string[] = [];
      const imageUrls: string[] = [];
      for (const att of atts) {
        const imgSrc = att.dataUrl || att.url;
        if (att.kind === "image" && imgSrc) {
          // Never send relative /api/images/proxy?t=... paths as image_url to external LLM APIs;
          // they remain in toolContext.attachedRefImages and are resolved server-side in /api/images.
          if (imgSrc.startsWith("data:image/")) {
            imageUrls.push(imgSrc);
            hasImages = true;
          } else if (imgSrc.startsWith("/api/images/proxy?t=")) {
            textBlocks.push(
              `\n\n[Attached previously generated image "${att.name || "generated.png"}" as edit reference]`
            );
          }
        } else if (att.content) {
          textBlocks.push(`\n\n[Attached file: ${att.name}]\n\`\`\`\n${att.content}\n\`\`\``);
        }
      }
      const combinedText = `${m.content}${textBlocks.join("")}`.trim();
      if (imageUrls.length > 0) {
        return {
          role: "user",
          content: [
            ...(combinedText ? [{ type: "text" as const, text: combinedText }] : []),
            ...imageUrls.map((url) => ({ type: "image_url" as const, image_url: { url } })),
          ],
        };
      }
      return { role: "user", content: combinedText };
    }

    const preservedReasoning = (compat.reasoning || compat.thinking || "").trim();
    const imgSummary =
      compat.generatedImages && compat.generatedImages.length > 0
        ? compat.generatedImages
            .map(
              (img) =>
                `[Generated image inline (${img.ratio}, ${img.size}): "${img.prompt}"]`
            )
            .join("\n")
        : "";
    const combinedAssistant = [m.content, imgSummary]
      .filter(Boolean)
      .join("\n\n");
    return {
      role: "assistant",
      content: combinedAssistant,
      ...(preservedReasoning ? { reasoning_content: preservedReasoning } : {}),
    };
  });
  return { apiMessages, hasImages };
}

function splitThinkTags(raw: string): { thinking: string; visible: string } {
  if (!raw.includes("<think>")) return { thinking: "", visible: raw };
  let thinking = "";
  let visible = "";
  let cursor = 0;

  while (cursor < raw.length) {
    const start = raw.indexOf("<think>", cursor);
    if (start === -1) {
      visible += raw.slice(cursor);
      break;
    }
    visible += raw.slice(cursor, start);
    const end = raw.indexOf("</think>", start + 7);
    if (end === -1) {
      thinking += raw.slice(start + 7);
      break;
    }
    thinking += raw.slice(start + 7, end);
    cursor = end + 8;
  }

  return { thinking: thinking.trim(), visible: visible.replace(/^\n+/, "") };
}

function safeParseArgs(raw: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function waitForVisibleOrInterval(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("pageshow", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      resolve(false);
    };
    const onWake = () => {
      if (document.visibilityState === "visible") {
        cleanup();
        resolve(true);
      }
    };

    signal.addEventListener("abort", onAbort, { once: true });
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("pageshow", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);

    if (document.visibilityState === "visible") {
      timer = setTimeout(() => {
        cleanup();
        resolve(true);
      }, ms);
    }
  });
}

function isServiceOverloadError(errorText?: string): boolean {
  if (!errorText) return false;
  return /\b(503|502|504|429|capacity|overloaded|busy|unavailable)\b/i.test(errorText);
}

interface MessageStreamProps {
  messages: ChatMessageType[];
  isStreaming: boolean;
  streamingMsgId: string | null;
  streamingStatusNote: string | null;
  speakingMsgId: string | null;
  speechLoadingId: string | null;
  quickFallbackModels: ReadonlyArray<{ id: string; label: string }>;
  onSpeak: (msgId: string, text: string) => void;
  onRetry: (msgId: string, modelOverride?: string) => void;
  onAskAsText: (msgId: string) => void;
  onEditGeneratedImage: (img: GeneratedImageItem) => void;
  onRegenerateImageWithOptions: (
    msgId: string,
    opts: { size?: ImageSize; ratio?: ImageRatio; imageId?: string }
  ) => void;
  onEditUserMessage: (msgId: string, next: string) => void;
  onPreviewImage: (src: string, name: string) => void;
  onNotify: (message: string) => void;
}

const MessageStream = memo(function MessageStream({
  messages,
  isStreaming,
  streamingMsgId,
  streamingStatusNote,
  speakingMsgId,
  speechLoadingId,
  quickFallbackModels,
  onSpeak,
  onRetry,
  onAskAsText,
  onEditGeneratedImage,
  onRegenerateImageWithOptions,
  onEditUserMessage,
  onPreviewImage,
  onNotify,
}: MessageStreamProps) {
  const { t } = useI18n();
  return (
    <div className="mx-auto flex w-full max-w-[740px] flex-col gap-6 px-4 pt-6 pb-8 sm:px-6">
      {messages.map((msg) => {
        const isMsgStreaming = isStreaming && msg.id === streamingMsgId;
        const compat = msg as CompatMessage;
        const hasMedia = Boolean(
          compat.generatedImages?.length
        );
        const isInterruptedBlank =
          msg.role === "assistant" &&
          !isMsgStreaming &&
          !compat.error &&
          !hasMedia &&
          msg.content.trim().length === 0 &&
          (!msg.toolExecutions || msg.toolExecutions.length === 0) &&
          Boolean((compat.reasoning || compat.thinking || "").trim());

        const showFallbackChips =
          msg.role === "assistant" &&
          !isMsgStreaming &&
          !hasMedia &&
          !compat.imageGenMeta &&
          isServiceOverloadError(compat.error) &&
          quickFallbackModels.length > 0;

        return (
          <div
            key={msg.id}
            className={`flex flex-col gap-2 ${isMsgStreaming ? "" : "cortex-msg-settled"}`}
          >
            <ChatMessage
              message={msg}
              isStreaming={isMsgStreaming}
              isSpeaking={speakingMsgId === msg.id}
              isSpeechLoading={speechLoadingId === msg.id}
              onSpeak={onSpeak}
              onRetry={onRetry}
              onAskAsText={onAskAsText}
              onEditGeneratedImage={onEditGeneratedImage}
              onRegenerateImageWithOptions={onRegenerateImageWithOptions}
              onEditUserMessage={onEditUserMessage}
              onPreviewImage={onPreviewImage}
              onNotify={onNotify}
            />

            {isMsgStreaming && streamingStatusNote && (
              <div className="inline-flex w-fit items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] text-[var(--ink-muted)]">
                <span className="cortex-thinking-dot h-1.5 w-1.5 rounded-full bg-emerald-400/80" />
                <span>{sanitizePublicText(streamingStatusNote)}</span>
              </div>
            )}

            {isInterruptedBlank && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="text-[12px] text-[var(--ink-muted)]">
                  {t("message.stoppedBeforeOutput")}
                </span>
                <button
                  type="button"
                  disabled={isStreaming}
                  onClick={() => onRetry(msg.id)}
                  className="pressable inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" strokeWidth={1.7} />
                  {t("message.retryResponse")}
                </button>
              </div>
            )}

            {showFallbackChips && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="mr-0.5 text-[11.5px] text-[var(--ink-muted)]">
                  {t("message.switchAndRetry")}
                </span>
                {quickFallbackModels.map((alt) => (
                  <button
                    key={alt.id}
                    type="button"
                    disabled={isStreaming}
                    onClick={() => onRetry(msg.id, alt.id)}
                    className="pressable cursor-pointer rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)] disabled:opacity-40"
                  >
                    {alt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

export function Workspace() {
  const { t, fmt } = useI18n();
  const tRef = useRef(t);
  const fmtRef = useRef(fmt);
  tRef.current = t;
  fmtRef.current = fmt;
  const { data: session, status: sessionStatus } = useSession();
  const userEmail = normalizeEmailScope(session?.user?.email);
  const currentScope = userEmail ?? GUEST_SCOPE;
  const draftKey = scopedKey(STORAGE_DRAFT_KEY, userEmail);

  const sandbox = useWebContainer();
  // Which backend owns the terminal session currently waiting for input:
  // "e2b" cloud sandbox (default) or the in-browser WebContainer fallback.
  const terminalBackendRef = useRef<"e2b" | "webcontainer" | null>(null);

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settings, setSettings] = useState<WorkspaceSettings>(DEFAULT_SETTINGS);
  const [availableModels, setAvailableModels] = useState<string[]>(() =>
    CURATED_MODELS.map((m) => m.id)
  );
  const [isRefreshingModels, setIsRefreshingModels] = useState(false);
  const [imageGenEnabled, setImageGenEnabled] = useState(true);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingMsgId, setStreamingMsgId] = useState<string | null>(null);
  const [streamingStatusNote, setStreamingStatusNote] = useState<string | null>(null);

  const [userProfile, setUserProfile] = useState<UserProfile>(DEFAULT_USER_PROFILE);
  const [pendingQuestions, setPendingQuestions] = useState<PendingQuestionBatch | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialView, setSettingsInitialView] = useState<SettingsView>("hub");
  const [signInOpen, setSignInOpen] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [guestChatCount, setGuestChatCount] = useState(0);
  const [creditBalance, setCreditBalance] = useState<CreditBalanceState | null>(null);
  const [creditStatus, setCreditStatus] = useState<"loading" | "ready" | "error">("loading");
  const creditStatusRef = useRef<"loading" | "ready" | "error">("loading");
  const creditFetchSeqRef = useRef(0);
  creditStatusRef.current = creditStatus;
  const [lightbox, setLightbox] = useState<{
    src: string;
    name: string;
    kind?: "image";
  } | null>(null);

  // Native Read-Aloud TTS state (zero MutationObserver)
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [speechLoadingId, setSpeechLoadingId] = useState<string | null>(null);
  const [speechPaused, setSpeechPaused] = useState(false);
  const [speechProgress, setSpeechProgress] = useState<{ idx: number; total: number }>({
    idx: 0,
    total: 0,
  });
  const [ttsSpeed, setTtsSpeed] = useState<number>(1);
  const [ttsMode, setTtsMode] = useState<"neural" | "browser">("neural");

  const composerRef = useRef<PromptComposerHandle | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeJobRef = useRef<{ jobId: string; token: string } | null>(null);
  const userStoppedRef = useRef(false);
  const loadedScopeRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);
  const showScrollBottomRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const cancelSaveIdleRef = useRef<(() => void) | null>(null);
  const wentHiddenDuringJobRef = useRef(false);

  const userEmailRef = useRef<string | null>(userEmail);
  const conversationsRef = useRef<Conversation[]>(conversations);
  const activeIdRef = useRef<string | null>(activeId);
  const settingsRef = useRef<WorkspaceSettings>(settings);
  const userProfileRef = useRef<UserProfile>(userProfile);
  const isStreamingRef = useRef<boolean>(isStreaming);
  const sidebarOpenRef = useRef<boolean>(sidebarOpen);
  const imageGenEnabledRef = useRef<boolean>(imageGenEnabled);
  const speakingMsgIdRef = useRef<string | null>(speakingMsgId);
  const speechLoadingIdRef = useRef<string | null>(speechLoadingId);
  const ttsSpeedRef = useRef<number>(ttsSpeed);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const ttsRunIdRef = useRef<number>(0);
  const ttsBlobUrlsRef = useRef<string[]>([]);

  userEmailRef.current = userEmail;
  conversationsRef.current = conversations;
  activeIdRef.current = activeId;
  settingsRef.current = settings;
  userProfileRef.current = userProfile;
  isStreamingRef.current = isStreaming;
  sidebarOpenRef.current = sidebarOpen;
  imageGenEnabledRef.current = imageGenEnabled;
  speakingMsgIdRef.current = speakingMsgId;
  speechLoadingIdRef.current = speechLoadingId;
  ttsSpeedRef.current = ttsSpeed;

  const notify = useCallback((message: string) => {
    setToast(sanitizePublicText(message));
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const refreshCredits = useCallback(async () => {
    const requestSeq = ++creditFetchSeqRef.current;
    setCreditStatus("loading");
    try {
      const response = await fetch("/api/credits", { cache: "no-store" });
      if (!response.ok) throw new Error("Credit balance unavailable.");
      const data = (await response.json()) as {
        balance?: number;
        available?: number;
        held?: number;
        isGuest?: boolean;
      };
      if (requestSeq !== creditFetchSeqRef.current) return;
      setCreditBalance({
        balance: Math.max(0, Number(data.balance) || 0),
        available: Math.max(0, Number(data.available) || 0),
        held: Math.max(0, Number(data.held) || 0),
        isGuest: Boolean(data.isGuest),
      });
      setCreditStatus("ready");
    } catch {
      if (requestSeq !== creditFetchSeqRef.current) return;
      setCreditBalance(null);
      setCreditStatus("error");
    }
  }, []);

  const stopSpeech = useCallback(() => {
    ttsRunIdRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    for (const url of ttsBlobUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }
    ttsBlobUrlsRef.current = [];
    setSpeakingMsgId(null);
    setSpeechLoadingId(null);
    setSpeechPaused(false);
    setSpeechProgress({ idx: 0, total: 0 });
  }, []);

  useEffect(() => {
    const flush = () => {
      if (loadedScopeRef.current) {
        persistConversations(conversationsRef.current, userEmailRef.current);
      }
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener("pagehide", flush);
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
      cancelSaveIdleRef.current?.();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      abortRef.current?.abort();
      stopSpeech();
    };
  }, [stopSpeech]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden" && isStreamingRef.current) {
        wentHiddenDuringJobRef.current = true;
      }
      if (document.visibilityState === "visible" && !isStreamingRef.current) {
        document.title = BASE_DOC_TITLE;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (isStreaming) document.title = "Working… — Cortex";
    else if (document.visibilityState === "visible") document.title = BASE_DOC_TITLE;
  }, [isStreaming]);

  const fetchModels = useCallback(
    async (refresh = false) => {
      setIsRefreshingModels(true);
      try {
        const [modelsRes, imgRes] = await Promise.all([
          fetch(refresh ? "/api/models?refresh=1" : "/api/models", { cache: "no-store" }),
          fetch("/api/images", { cache: "no-store" }).catch(() => null),
        ]);

        if (imgRes && imgRes.ok) {
          const imgData = (await imgRes.json()) as { enabled?: boolean };
          setImageGenEnabled(Boolean(imgData.enabled));
        }

        if (modelsRes.ok) {
          const data = (await modelsRes.json()) as { availableModels?: string[] };
          if (Array.isArray(data.availableModels) && data.availableModels.length > 0) {
            setAvailableModels(data.availableModels);
            if (refresh) notify(tRef.current("toast.modelsLoaded", { count: fmtRef.current.number(data.availableModels.length) }));
          }
        }
      } catch {
        if (refresh) notify(tRef.current("toast.modelsRefreshFailed"));
      } finally {
        setIsRefreshingModels(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    void fetchModels(false);
  }, [fetchModels]);

  useEffect(() => {
    if (sessionStatus === "loading") return;
    void refreshCredits();
  }, [sessionStatus, userEmail, refreshCredits]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const modelLabel = useMemo(
    () => sanitizePublicText(getModelDisplayLabel(settings.model)),
    [settings.model]
  );

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = scrollRef.current;
    if (!el) return;
    if (behavior === "auto") el.scrollTop = el.scrollHeight;
    else el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const currentTop = el.scrollTop;
    const scrolledUp = currentTop < lastScrollTopRef.current - 2;
    lastScrollTopRef.current = currentTop;
    const distFromBottom = el.scrollHeight - currentTop - el.clientHeight;
    if (scrolledUp && distFromBottom > 12) {
      stickToBottomRef.current = false;
    } else {
      stickToBottomRef.current = distFromBottom <= 80;
    }
    const shouldShow = distFromBottom > 200;
    if (shouldShow !== showScrollBottomRef.current) {
      showScrollBottomRef.current = shouldShow;
      setShowScrollBottom(shouldShow);
    }
  }, []);

  useEffect(() => {
    if (!stickToBottomRef.current || !activeConversation?.messages.length) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (!stickToBottomRef.current) return;
      const el = scrollRef.current;
      if (!el) return;
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    });
  }, [activeConversation?.messages]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (!isStreamingRef.current) {
          setActiveId(null);
          composerRef.current?.clear();
          composerRef.current?.focus();
        }
      } else if (e.key === "Escape") {
        setLightbox(null);
        if (sidebarOpenRef.current) setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const patchAssistantMessage = useCallback(
    (convId: string, msgId: string, patch: MessagePatch) => {
      setConversations((prev) =>
        prev.map((conv) => {
          if (conv.id !== convId) return conv;
          return {
            ...conv,
            updatedAt: Date.now(),
            messages: conv.messages.map((m) =>
              m.id === msgId ? ({ ...m, ...patch } as ChatMessageType) : m
            ),
          };
        })
      );
    },
    []
  );

  const requestGeneratedImage = useCallback(
    async (opts: {
      prompt: string;
      size?: ImageSize;
      ratio?: ImageRatio;
      referenceImages?: string[];
      autoRouted?: boolean;
      signal: AbortSignal;
    }): Promise<GeneratedImageItem> => {
      const refs = (opts.referenceImages ?? []).filter(isSafeLocalImageUrl);
      const size = normalizeImageSize(opts.size);
      const ratio = normalizeImageRatio(opts.ratio);

      const res = await fetch("/api/images", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: opts.signal,
        body: JSON.stringify({
          prompt: opts.prompt,
          size,
          ratio,
          images: refs.length > 0 ? refs : undefined,
          creditRequestId: crypto.randomUUID(),
        }),
      });

      const data = (await res.json()) as {
        url?: string;
        size?: ImageSize;
        ratio?: ImageRatio;
        dimensions?: string;
        durationMs?: number;
        revisedPrompt?: string | null;
        mode?: "text2img" | "img2img" | "compose";
        referenceCount?: number;
        creditsCharged?: number;
        code?: string;
        requiresSignIn?: boolean;
        error?: string;
      };

      if (!res.ok || !data.url || !isSafeLocalImageUrl(data.url)) {
        if (data.code === "CREDITS_INSUFFICIENT") {
          if (data.requiresSignIn) setSignInOpen(true);
          throw new Error(
            tRef.current(data.requiresSignIn ? "credits.signInRequired" : "credits.insufficient")
          );
        }
        throw new Error(data.error || `Image generation failed (HTTP ${res.status}).`);
      }

      return {
        id: createId("img"),
        url: data.url,
        prompt: opts.prompt,
        size: normalizeImageSize(data.size || size),
        ratio: normalizeImageRatio(data.ratio || ratio),
        dimensions: data.dimensions || "",
        durationMs: data.durationMs,
        revisedPrompt: data.revisedPrompt || undefined,
        mode:
          data.mode ||
          (refs.length === 0 ? "text2img" : refs.length === 1 ? "img2img" : "compose"),
        referenceCount: data.referenceCount ?? refs.length,
        autoRouted: Boolean(opts.autoRouted),
      };
    },
    []
  );

  const runDirectImageRegeneration = useCallback(
    async (
      convId: string,
      assistantMsgId: string,
      prompt: string,
      referenceImages: string[],
      opts?: {
        size?: ImageSize;
        ratio?: ImageRatio;
        autoRouted?: boolean;
        replaceImageId?: string;
        existingImages?: GeneratedImageItem[];
      }
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      userStoppedRef.current = false;

      const size = opts?.size || "1K";
      const ratio = opts?.ratio || "1:1";

      setIsStreaming(true);
      setStreamingMsgId(assistantMsgId);
      setStreamingStatusNote(
        referenceImages.length > 1
          ? "Composing images…"
          : referenceImages.length === 1
            ? "Editing image…"
            : "Creating image…"
      );
      stickToBottomRef.current = true;

      patchAssistantMessage(convId, assistantMsgId, {
        isGeneratingImage: true,
        imageGenMeta: { size, ratio, referenceCount: referenceImages.length },
        error: undefined,
      });

      try {
        const item = await requestGeneratedImage({
          prompt,
          size,
          ratio,
          referenceImages,
          autoRouted: opts?.autoRouted,
          signal: controller.signal,
        });

        const nextImages =
          opts?.replaceImageId && opts.existingImages?.length
            ? opts.existingImages.map((img) => (img.id === opts.replaceImageId ? item : img))
            : [item];
        const existingMessage = conversationsRef.current
          .find((conv) => conv.id === convId)
          ?.messages.find((msg) => msg.id === assistantMsgId) as CompatMessage | undefined;
        const priorUsage = normalizeUsage(existingMessage?.usage);
        const priorCredits = priorUsage?.credits ??
          (priorUsage ? Math.round((priorUsage.totalTokens / 3)) / 1_000 : undefined);
        const usageWithNewImage = addImageCredits(
          priorUsage ? { ...priorUsage, credits: priorCredits } : undefined,
          1
        );

        patchAssistantMessage(convId, assistantMsgId, {
          isGeneratingImage: false,
          generatedImages: nextImages,
          usage: usageWithNewImage,
          error: undefined,
        });

        if (wentHiddenDuringJobRef.current) {
          notify(tRef.current("toast.imageFinished"));
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") {
          patchAssistantMessage(convId, assistantMsgId, {
            isGeneratingImage: false,
            error: userStoppedRef.current ? "Image generation stopped." : undefined,
          });
        } else {
          patchAssistantMessage(convId, assistantMsgId, {
            isGeneratingImage: false,
            error:
              err instanceof Error ? err.message : "Unexpected error generating image.",
          });
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        setIsStreaming(false);
        setStreamingMsgId(null);
        setStreamingStatusNote(null);
        wentHiddenDuringJobRef.current = false;
        void refreshCredits();
      }
    },
    [notify, patchAssistantMessage, refreshCredits, requestGeneratedImage]
  );

  const executeClientToolCalls = useCallback(
    async (
      convId: string,
      assistantMsgId: string,
      toolCalls: ApiToolCall[],
      turnContent: string,
      allToolExecutions: ToolExecution[],
      allGeneratedImages: GeneratedImageItem[],
      toolContext: {
        attachedRefImages: string[];
        previousGeneratedImage: GeneratedImageItem | null;
        ratioOverride?: ImageRatio;
        sizeOverride?: ImageSize;
        forceEditAttached?: boolean;
      },
      toolSummaryLog: string[],
      accumulatedReasoning: string,
      totalThinkingMs: number,
      totalUsage: NormalizedUsage | undefined,
      signal: AbortSignal,
      onImageGenerated: () => void
    ): Promise<ApiChatMessage[]> => {
      const results: ApiChatMessage[] = [];
      let clientImagesGenerated = 0;
      let beforeTextPending = turnContent.trim();

      const sync = (extra?: Partial<MessagePatch>) => {
        patchAssistantMessage(convId, assistantMsgId, {
          content: "",
          reasoning: accumulatedReasoning || undefined,
          isThinking: false,
          thinkingDurationMs: totalThinkingMs || undefined,
          toolExecutions:
            allToolExecutions.length > 0
              ? allToolExecutions.map((item) => ({ ...item }))
              : undefined,
          generatedImages:
            allGeneratedImages.length > 0 ? [...allGeneratedImages] : undefined,
          usage: addImageCredits(totalUsage, clientImagesGenerated),
          ...extra,
        });
      };

      for (const call of toolCalls) {
        if (signal.aborted) break;
        const args = safeParseArgs(call.function.arguments);
        const toolName = call.function.name;
        const startedAt = Date.now();

        if (toolName === "generate_image") {
          const imgPrompt = String(args.prompt ?? "").trim();
          const imgRatio =
            toolContext.ratioOverride ||
            normalizeImageRatio(typeof args.ratio === "string" ? args.ratio : undefined);
          const imgSize =
            toolContext.sizeOverride ||
            normalizeImageSize(typeof args.size === "string" ? args.size : undefined);
          const wantsEditPrev =
            Boolean(args.edit_previous) || Boolean(toolContext.forceEditAttached);

          const refs: string[] = [];
          if (toolContext.attachedRefImages.length > 0) {
            refs.push(...toolContext.attachedRefImages);
          } else if (wantsEditPrev) {
            const latest =
              allGeneratedImages[allGeneratedImages.length - 1] ||
              toolContext.previousGeneratedImage;
            if (latest?.url && isSafeLocalImageUrl(latest.url)) refs.push(latest.url);
          }

          setStreamingStatusNote(
            refs.length > 1
              ? "Composing images…"
              : refs.length === 1
                ? "Editing image…"
                : "Creating image…"
          );
          sync({
            isGeneratingImage: true,
            imageGenMeta: {
              size: imgSize,
              ratio: imgRatio,
              prompt: imgPrompt,
              referenceCount: refs.length,
            },
          });

          let toolResultForModel = "";
          try {
            if (!imgPrompt) throw new Error("Missing image prompt.");
            const item = await requestGeneratedImage({
              prompt: imgPrompt,
              size: imgSize,
              ratio: imgRatio,
              referenceImages: refs,
              autoRouted: false,
              signal,
            });
            allGeneratedImages.push(item);
            clientImagesGenerated += 1;
            onImageGenerated();
            toolResultForModel = JSON.stringify({
              ok: true,
              rendered_inline: true,
              prompt_used: item.prompt,
              size: item.size,
              ratio: item.ratio,
              dimensions: item.dimensions,
              mode: item.mode,
              note: "The generated image is already displayed inline directly below your reply. Do not repeat raw URLs, image paths, or markdown image tags. Write one short, natural sentence introducing the image in the user's language.",
            });
            toolSummaryLog.push(`generate_image("${imgPrompt}"): ok (${item.ratio}, ${item.size})`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : "Image generation failed.";
            toolResultForModel = JSON.stringify({ ok: false, error: msg });
            toolSummaryLog.push(`generate_image error: ${msg}`);
          }

          sync({ isGeneratingImage: false });
          results.push({
            role: "tool",
            tool_call_id: call.id,
            name: toolName,
            content: toolResultForModel,
          });
          continue;
        }

        let execEntry = {
          id: createId("tool"),
          name: toolName,
          status: "running",
          beforeText: beforeTextPending || undefined,
        } as ToolExecution;
        beforeTextPending = "";

        if (toolName === "send_terminal_input") {
          // Reuse the live terminal card so input/output append to the same run.
          const terminalEntry = [...allToolExecutions]
            .reverse()
            .find((e) => e.status === "running" && e.command);
          if (terminalEntry) {
            if (!terminalEntry.beforeText && execEntry.beforeText) {
              terminalEntry.beforeText = execEntry.beforeText;
            }
            execEntry = terminalEntry;
          }
          setStreamingStatusNote("Sending input to terminal…");
        } else if (toolName === "run_terminal_command") {
          execEntry.command = String(args.command ?? "").trim();
          setStreamingStatusNote("Running command in sandbox…");
        } else if (toolName === "write_file") {
          execEntry.path = String(args.path ?? args.file_path ?? "").trim();
          setStreamingStatusNote("Writing file to sandbox…");
        } else if (toolName === "web_search") {
          execEntry.query = String(args.query ?? args.q ?? "").trim();
          setStreamingStatusNote("Searching web…");
        } else if (toolName === "fetch_website") {
          execEntry.url = String(args.url ?? "").trim();
          setStreamingStatusNote("Reading webpage…");
        }

        if (!allToolExecutions.includes(execEntry)) {
          allToolExecutions.push(execEntry);
        }
        sync();

        let toolResultForModel = "";
        try {
          if (toolName === "write_file") {
            const pathArg = String(args.path ?? args.file_path ?? "").trim();
            const contentArg = String(args.content ?? "");
            let written: WriteFileResult;
            try {
              written = await writeE2BFile(pathArg, contentArg);
            } catch (err) {
              if (!(err instanceof E2BInfraError)) throw err;
              written = await sandbox.writeFile(pathArg, contentArg);
            }
            Object.assign(execEntry, {
              path: written.path,
              contentLength: written.bytes,
              lineCount: written.lines,
              status: "success",
              exitCode: 0,
              durationMs: Date.now() - startedAt,
              output: `Wrote ${written.path} (${written.lines} lines, ${written.bytes} bytes)`,
            });
            toolResultForModel = JSON.stringify({
              ok: true,
              path: written.path,
              bytes: written.bytes,
              lines: written.lines,
            });
            toolSummaryLog.push(`write_file(${written.path}): saved ${written.lines} lines`);
          } else if (toolName === "run_terminal_command") {
            const cmd = String(args.command ?? "").trim();
            let liveBuf = "";
            let termRaf: number | null = null;
            const onChunk = (chunk: string) => {
              liveBuf = applyCarriageReturns(liveBuf + chunk);
              if (liveBuf.length > 240_000) {
                liveBuf = `… (earlier output truncated)\n${liveBuf.slice(-200_000)}`;
              }
              execEntry.output = liveBuf;
              if (termRaf === null) {
                termRaf = window.requestAnimationFrame(() => {
                  termRaf = null;
                  sync();
                });
              }
            };
            let res: CommandResult;
            try {
              res = await runE2BTerminalCommand(cmd, {
                onChunk,
                signal,
                timeoutMs: 90_000,
                idleTimeoutMs: 3_000,
              });
              terminalBackendRef.current = "e2b";
            } catch (err) {
              if (!(err instanceof E2BInfraError) || liveBuf !== "") throw err;
              // E2B unreachable or not configured — keep the terminal working
              // on the in-browser sandbox instead.
              liveBuf = "";
              execEntry.output = "";
              res = await sandbox.runCommand(cmd, onChunk, {
                signal,
                timeoutMs: 90_000,
                idleTimeoutMs: 3_000,
              });
              terminalBackendRef.current = "webcontainer";
            }
            if (termRaf !== null) window.cancelAnimationFrame(termRaf);
            if (res.waitingForInput) {
              // The process is alive and paused at a prompt — keep the card
              // "running" and tell the model to answer via send_terminal_input.
              execEntry.output = liveBuf;
              toolResultForModel = JSON.stringify({
                running: true,
                waitingForInput: true,
                output: liveBuf.slice(-12_000),
                note: "The command is still running and waiting for input. Read the output for the menu/prompt, then call send_terminal_input with the keys to press — arrow-key menus: \"\\u001b[B\" = down, \"\\u001b[A\" = up, \"\\n\" = Enter (e.g. \"\\u001b[B\\n\"); y/n prompts: \"y\\n\" or \"n\\n\"; plain Enter: \"\\n\"; empty text waits for more output; kill:true stops the command. Do NOT call run_terminal_command again while it is running.",
              });
              toolSummaryLog.push(`$ ${cmd} (waiting for input)`);
            } else {
              const finishedOk = res.exitCode === 0 || res.exitCode === null;
              Object.assign(execEntry, {
                status: finishedOk ? "success" : "error",
                ...(typeof res.exitCode === "number" ? { exitCode: res.exitCode } : {}),
                output: liveBuf,
                durationMs: res.durationMs || Date.now() - startedAt,
              });
              toolResultForModel = JSON.stringify({
                exitCode: res.exitCode,
                output: liveBuf.slice(-12_000),
                timedOut: res.timedOut,
              });
              toolSummaryLog.push(
                `$ ${cmd} (exit ${res.exitCode}):\n${liveBuf.slice(-1500)}`
              );
            }
          } else if (toolName === "send_terminal_input") {
            const text = typeof args.text === "string" ? args.text : "";
            const kill = Boolean(args.kill);
            const useE2B = terminalBackendRef.current !== "webcontainer";
            let liveBuf = useE2B ? execEntry.output || "" : "";
            let termRaf: number | null = null;
            const onChunk = (chunk: string) => {
              liveBuf = applyCarriageReturns(liveBuf + chunk);
              if (liveBuf.length > 240_000) {
                liveBuf = `… (earlier output truncated)\n${liveBuf.slice(-200_000)}`;
              }
              execEntry.output = liveBuf;
              if (termRaf === null) {
                termRaf = window.requestAnimationFrame(() => {
                  termRaf = null;
                  sync();
                });
              }
            };
            let res: CommandResult;
            if (useE2B) {
              res = await sendE2BTerminalInput({
                text,
                kill,
                timeoutMs: 90_000,
                idleTimeoutMs: 3_000,
                signal,
                onChunk,
              });
            } else {
              res = await sandbox.sendInput({
                text,
                kill,
                timeoutMs: 90_000,
                idleTimeoutMs: 3_000,
                signal,
                onChunk,
              });
            }
            if (termRaf !== null) window.cancelAnimationFrame(termRaf);
            if (res.waitingForInput) {
              execEntry.output = liveBuf;
              toolResultForModel = JSON.stringify({
                running: true,
                waitingForInput: true,
                output: liveBuf.slice(-12_000),
                note: "The command is still running and waiting for input. Read the output for the menu/prompt, then call send_terminal_input with the keys to press — arrow-key menus: \"\\u001b[B\" = down, \"\\u001b[A\" = up, \"\\n\" = Enter (e.g. \"\\u001b[B\\n\"); y/n prompts: \"y\\n\" or \"n\\n\"; plain Enter: \"\\n\"; empty text waits for more output; kill:true stops the command. Do NOT call run_terminal_command again while it is running.",
              });
              toolSummaryLog.push(
                `$ ${execEntry.command ?? "terminal"} (waiting for input)`
              );
            } else {
              const finishedOk = res.exitCode === 0 || res.exitCode === null;
              Object.assign(execEntry, {
                status: finishedOk ? "success" : "error",
                ...(typeof res.exitCode === "number" ? { exitCode: res.exitCode } : {}),
                output: liveBuf,
                durationMs: res.durationMs || Date.now() - startedAt,
              });
              toolResultForModel = JSON.stringify({
                exitCode: res.exitCode,
                output: liveBuf.slice(-12_000),
                timedOut: res.timedOut,
              });
              toolSummaryLog.push(
                `$ ${execEntry.command ?? "terminal"} (exit ${res.exitCode}):\n${liveBuf.slice(-1500)}`
              );
            }
          } else if (toolName === "web_search") {
            const query = String(args.query ?? args.q ?? "").trim();
            const maxResults = typeof args.maxResults === "number" ? args.maxResults : 6;
            const res = await fetch("/api/tools/search", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal,
              body: JSON.stringify({ query, maxResults }),
            });
            const data = (await res.json()) as {
              results?: Array<{
                title: string;
                url: string;
                snippet: string;
                hostname?: string;
              }>;
              error?: string;
              source?: string;
            };
            if (!res.ok) throw new Error(data.error || `Search failed (${res.status})`);
            const list = Array.isArray(data.results) ? data.results : [];
            Object.assign(execEntry, {
              status: "success",
              searchResults: list,
              durationMs: Date.now() - startedAt,
            });
            toolResultForModel = JSON.stringify({
              query,
              source: data.source,
              results: list,
            });
            toolSummaryLog.push(
              `web_search("${query}"): ${list
                .slice(0, 4)
                .map((r) => `- ${r.title} (${r.url}): ${r.snippet}`)
                .join("\n")}`
            );
          } else if (toolName === "fetch_website") {
            const url = String(args.url ?? "").trim();
            const res = await fetch("/api/tools/fetch", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal,
              body: JSON.stringify({ url }),
            });
            const data = (await res.json()) as {
              url?: string;
              title?: string;
              content?: string;
              error?: string;
            };
            if (!res.ok) throw new Error(data.error || `Fetch failed (${res.status})`);
            Object.assign(execEntry, {
              status: "success",
              fetchedTitle: data.title,
              output: (data.content || "").slice(0, 600),
              durationMs: Date.now() - startedAt,
            });
            toolResultForModel = JSON.stringify({
              url: data.url || url,
              title: data.title,
              content: (data.content || "").slice(0, 12_000),
            });
            toolSummaryLog.push(
              `fetch_website(${url}) "${data.title || ""}":\n${(data.content || "").slice(0, 1500)}`
            );
          } else {
            throw new Error(`Unsupported tool "${toolName}".`);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Tool execution failed.";
          Object.assign(execEntry, {
            status: "error",
            error: msg,
            output: execEntry.output || msg,
            durationMs: Date.now() - startedAt,
          });
          toolResultForModel = JSON.stringify({ error: msg });
          toolSummaryLog.push(`${toolName} error: ${msg}`);
        }

        sync();
        results.push({
          role: "tool",
          tool_call_id: call.id,
          name: toolName,
          content: toolResultForModel,
        });
      }

      return results;
    },
    [patchAssistantMessage, requestGeneratedImage, sandbox]
  );

  const streamSingleTurnSse = useCallback(
    async (
      apiMessages: ApiChatMessage[],
      opts: {
        model: string;
        reasoningEffort: ReasoningEffort;
        temperature?: number;
        maxTokens: number;
        systemPrompt?: string;
        tools?: ReadonlyArray<unknown>;
        toolChoice?: "auto" | "none";
        hasImages?: boolean;
        signal: AbortSignal;
        onUpdate: (visibleContent: string, reasoning: string) => void;
        onStatus?: (note: string) => void;
      }
    ): Promise<StreamTurnResult> => {
      const body: Record<string, unknown> = {
        messages: apiMessages,
        model: opts.model,
        reasoningEffort: opts.reasoningEffort,
        maxTokens: opts.maxTokens,
        creditRequestId: crypto.randomUUID(),
        systemPrompt: opts.systemPrompt?.trim() || undefined,
        tools: opts.tools && opts.tools.length > 0 ? opts.tools : undefined,
        toolChoice: opts.tools && opts.tools.length > 0 ? opts.toolChoice : undefined,
        hasImages: Boolean(opts.hasImages),
      };
      if (typeof opts.temperature === "number") body.temperature = opts.temperature;

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: opts.signal,
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        let errMsg = `Request failed (${response.status})`;
        let errorCode: string | undefined;
        let requiresSignIn = false;
        try {
          const text = await response.text();
          if (text) {
            try {
              const parsed = JSON.parse(text) as {
                error?: string;
                message?: string;
                code?: string;
                requiresSignIn?: boolean;
              };
              errMsg = parsed.error || parsed.message || errMsg;
              errorCode = parsed.code;
              requiresSignIn = Boolean(parsed.requiresSignIn);
            } catch {
              errMsg = text.slice(0, 260);
            }
          }
        } catch {
          // Keep default
        }
        return {
          content: "",
          reasoning: "",
          toolCalls: [],
          error: sanitizePublicText(errMsg),
          errorCode,
          requiresSignIn,
        };
      }

      if (!response.body) {
        return { content: "", reasoning: "", toolCalls: [], error: "Empty response stream." };
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let rawContent = "";
      let rawReasoning = "";
      let finalToolCalls: ApiToolCall[] = [];
      let usage: NormalizedUsage | undefined;
      let streamError: string | undefined;
      let flushRaf: number | null = null;

      const flushNow = () => {
        if (flushRaf !== null) {
          window.cancelAnimationFrame(flushRaf);
          flushRaf = null;
        }
        const split = splitThinkTags(rawContent);
        const combined = [rawReasoning.trim(), split.thinking].filter(Boolean).join("\n\n");
        opts.onUpdate(split.visible, combined);
      };

      const scheduleFlush = () => {
        if (flushRaf !== null) return;
        flushRaf = window.requestAnimationFrame(flushNow);
      };

      let sawDone = false;
      const processDataLine = (dataStr: string) => {
        const trimmed = dataStr.trim();
        if (!trimmed) return;
        if (trimmed === "[DONE]") {
          sawDone = true;
          return;
        }
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          return;
        }
        const type = typeof payload.type === "string" ? payload.type : "";

        if (type === "status") {
          const note =
            (typeof payload.statusNote === "string" && payload.statusNote) ||
            (typeof payload.note === "string" && payload.note) ||
            (typeof payload.text === "string" && payload.text) ||
            "";
          if (note) opts.onStatus?.(sanitizePublicText(note));
          return;
        }
        if (type === "error") {
          const rawErr =
            (typeof payload.error === "string" && payload.error) ||
            (typeof payload.message === "string" && payload.message) ||
            "Stream error occurred.";
          streamError = sanitizePublicText(rawErr);
          return;
        }
        if (type === "reasoning" || type === "thinking") {
          const chunk =
            (typeof payload.delta === "string" && payload.delta) ||
            (typeof payload.reasoning === "string" && payload.reasoning) ||
            (typeof payload.text === "string" && payload.text) ||
            "";
          if (chunk) {
            rawReasoning += chunk;
            scheduleFlush();
          }
          return;
        }
        if (type === "content" || type === "text") {
          const chunk =
            (typeof payload.delta === "string" && payload.delta) ||
            (typeof payload.content === "string" && payload.content) ||
            (typeof payload.text === "string" && payload.text) ||
            "";
          if (chunk) {
            rawContent += chunk;
            scheduleFlush();
          }
          return;
        }
        if (type === "tool_calls") {
          const list = (payload.tool_calls || payload.toolCalls) as ApiToolCall[] | undefined;
          if (Array.isArray(list)) finalToolCalls = list;
          return;
        }
        if (type === "usage") {
          const normalized = normalizeUsage(payload.usage ?? payload);
          if (normalized) usage = normalized;
        }
      };

      while (!sawDone) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (line.startsWith("data:")) {
            processDataLine(line.slice(5));
            if (sawDone) break;
          }
        }
      }

      if (sawDone) {
        void reader.cancel().catch(() => {});
      } else if (buffer.trim().startsWith("data:")) {
        processDataLine(buffer.trim().slice(5));
      }

      if (flushRaf !== null) {
        window.cancelAnimationFrame(flushRaf);
        flushRaf = null;
      }

      const split = splitThinkTags(rawContent);
      const combined = [rawReasoning.trim(), split.thinking].filter(Boolean).join("\n\n");
      return {
        content: split.visible,
        reasoning: combined,
        toolCalls: finalToolCalls,
        usage,
        error: streamError,
      };
    },
    []
  );

  const watchBackgroundJob = useCallback(
    async (
      record: PersistedJobRecord,
      signal: AbortSignal,
      preserveGeneratedImages?: () => GeneratedImageItem[]
    ): Promise<{
      status: JobPollResponse["status"];
      content: string;
      reasoning: string;
      thinkingDurationMs: number;
      toolCalls: ApiToolCall[];
      toolExecutions: ToolExecution[];
      usage?: NormalizedUsage;
      error?: string;
      errorCode?: string;
      generatedImages?: GeneratedImageItem[];
    }> => {
      const scopeEmail = userEmailRef.current;
      activeJobRef.current = { jobId: record.jobId, token: record.token };
      savePersistedJob(record, scopeEmail);

      let contentBuf = "";
      let reasoningBuf = "";
      let consecutiveNetworkErrors = 0;
      let serverImages: GeneratedImageItem[] = [];
      let lastImageGenKey = '';

      while (!signal.aborted) {
        if (document.visibilityState === "hidden") {
          wentHiddenDuringJobRef.current = true;
          const woke = await waitForVisibleOrInterval(POLL_INTERVAL_MS, signal);
          if (!woke || signal.aborted) break;
        }

        try {
          const res = await fetch(
            `/api/chat/jobs/${encodeURIComponent(record.jobId)}?cOff=${contentBuf.length}&rOff=${reasoningBuf.length}&iOff=${serverImages.length}`,
            {
              method: "GET",
              cache: "no-store",
              headers: { "x-job-token": record.token },
              signal,
            }
          );

          if (res.status === 404 || res.status === 401) {
            return {
              status: "error",
              content: contentBuf,
              reasoning: reasoningBuf,
              thinkingDurationMs: 0,
              toolCalls: [],
              toolExecutions: [],
              error: "Background generation expired. Please tap Retry.",
            };
          }

          if (!res.ok) {
            consecutiveNetworkErrors += 1;
            if (consecutiveNetworkErrors > 90) {
              return {
                status: "error",
                content: contentBuf,
                reasoning: reasoningBuf,
                thinkingDurationMs: 0,
                toolCalls: [],
                toolExecutions: [],
                error: `Lost connection while checking background job (${res.status}). Tap Retry.`,
              };
            }
            const ok = await waitForVisibleOrInterval(
              Math.min(8000, 600 * consecutiveNetworkErrors),
              signal
            );
            if (!ok) break;
            continue;
          }

          consecutiveNetworkErrors = 0;
          const data = (await res.json()) as JobPollResponse;

          if (data.contentReset) contentBuf = data.contentDelta;
          else if (data.contentDelta) contentBuf += data.contentDelta;

          if (data.reasoningReset) reasoningBuf = data.reasoningDelta;
          else if (data.reasoningDelta) reasoningBuf += data.reasoningDelta;

          if (
            (typeof data.contentLength === 'number' && data.contentLength !== contentBuf.length) ||
            (typeof data.reasoningLength === 'number' && data.reasoningLength !== reasoningBuf.length)
          ) {
            // Out of sync with the server (text was rewound): fetch everything again.
            contentBuf = '';
            reasoningBuf = '';
            continue;
          }

          let imagesChanged = false;
          if (Array.isArray(data.generatedImages) && data.generatedImages.length > 0) {
            const baseImages = data.imagesReset ? [] : serverImages;
            const seenImageIds = new Set(baseImages.map((x) => x.id));
            const freshImages = data.generatedImages.filter(
              (x) => x && x.id && !seenImageIds.has(x.id) && isSafeLocalImageUrl(x.url)
            );
            if (data.imagesReset || freshImages.length > 0) {
              serverImages = [...baseImages, ...freshImages];
              imagesChanged = true;
            }
          }
          const imageGenKey = data.imageGen ? JSON.stringify(data.imageGen) : '';
          const imageGenChanged = imageGenKey !== lastImageGenKey;
          lastImageGenKey = imageGenKey;
          const usageNorm = normalizeUsage(data.usage);
          const execs = Array.isArray(data.toolExecutions) ? data.toolExecutions : [];
          const isStillActive = data.status === "queued" || data.status === "running";

          if (!isStillActive) {
            setStreamingStatusNote(null);
          } else if (data.statusNote) {
            setStreamingStatusNote(sanitizePublicText(data.statusNote));
          }

          const hasChange =
            Boolean(data.contentDelta) ||
            Boolean(data.reasoningDelta) ||
            data.contentReset ||
            data.reasoningReset ||
            execs.length > 0 ||
            imagesChanged ||
            imageGenChanged ||
            !isStillActive;

          if (hasChange) {
            const baseImgs = preserveGeneratedImages?.() ?? [];
            const baseImgIds = new Set(baseImgs.map((x) => x.id));
            const imgs = [...baseImgs, ...serverImages.filter((x) => !baseImgIds.has(x.id))];
            const displayError =
              data.status === "error" && imgs.length === 0
                ? sanitizePublicText(data.error || "Generation failed.")
                : undefined;

            patchAssistantMessage(record.convId, record.msgId, {
              content: contentBuf,
              reasoning: reasoningBuf || undefined,
              isThinking: Boolean(
                isStillActive &&
                  !data.imageGen &&
                  reasoningBuf.length > 0 &&
                  contentBuf.length === 0
              ),
              ...(!isStillActive
                ? { isGeneratingImage: false }
                : data.imageGen
                  ? {
                      isGeneratingImage: true,
                      imageGenMeta: {
                        size: data.imageGen.size,
                        ratio: data.imageGen.ratio,
                        prompt: data.imageGen.prompt,
                        referenceCount: data.imageGen.referenceCount,
                      },
                    }
                  : { isGeneratingImage: false }),
              thinkingDurationMs: data.thinkingDurationMs || undefined,
              toolExecutions: execs.length > 0 ? execs : undefined,
              ...(imgs.length > 0 ? { generatedImages: [...imgs] } : {}),
              usage: usageNorm,
              error: displayError,
            });
          }

          if (!isStillActive) {
            return {
              status: data.status,
              content: contentBuf,
              reasoning: reasoningBuf,
              thinkingDurationMs: data.thinkingDurationMs || 0,
              toolCalls: Array.isArray(data.toolCalls) ? data.toolCalls : [],
              toolExecutions: execs,
              usage: usageNorm,
              generatedImages: serverImages,
              error: data.error ? sanitizePublicText(data.error) : undefined,
              errorCode: typeof data.errorCode === "string" ? data.errorCode : undefined,
            };
          }
        } catch (err) {
          if (signal.aborted) break;
          consecutiveNetworkErrors += 1;
          if (consecutiveNetworkErrors <= 2) {
            setStreamingStatusNote("Reconnecting to background job…");
          }
          if (consecutiveNetworkErrors > 240) {
            const msg = err instanceof Error ? err.message : "Network connection lost.";
            return {
              status: "error",
              content: contentBuf,
              reasoning: reasoningBuf,
              thinkingDurationMs: 0,
              toolCalls: [],
              toolExecutions: [],
              error: `${msg} Please tap Retry.`,
            };
          }
          const ok = await waitForVisibleOrInterval(
            Math.min(8000, 450 * consecutiveNetworkErrors),
            signal
          );
          if (!ok) break;
          continue;
        }

        const ok = await waitForVisibleOrInterval(POLL_INTERVAL_MS, signal);
        if (!ok) break;
      }

      return {
        status: "cancelled",
        content: contentBuf,
        reasoning: reasoningBuf,
        thinkingDurationMs: 0,
        toolCalls: [],
        toolExecutions: [],
      };
    },
    [patchAssistantMessage]
  );

  const runAssistantLoop = useCallback(
    async (
      convId: string,
      historyMessages: ChatMessageType[],
      assistantMsgId: string,
      opts?: {
        modelOverride?: string;
        resumeJob?: PersistedJobRecord;
        allowImageTool?: boolean;
        forceImageTool?: boolean;
        forceEditAttached?: boolean;
        ratioOverride?: ImageRatio;
        sizeOverride?: ImageSize;
        allowAskQuestions?: boolean;
      }
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      userStoppedRef.current = false;
      wentHiddenDuringJobRef.current = Boolean(opts?.resumeJob);

      const curSettings = settingsRef.current;
      const scopeEmail = userEmailRef.current;
      const candidateModel =
        opts?.resumeJob?.model || opts?.modelOverride || curSettings.model;
      const effectiveModel = isLegacyImageModelId(candidateModel)
        ? DEFAULT_MODEL
        : candidateModel;
      const isKimi = effectiveModel.toLowerCase().includes("kimi-k3.1");
      const isLfm = effectiveModel.toLowerCase().includes("lfm-3-1.7b");

      const rawEffort = opts?.resumeJob?.reasoningEffort || curSettings.reasoningEffort;
      const effectiveEffort: ReasoningEffort =
        isKimi && rawEffort === "medium" ? "high" : rawEffort;

      const rawTemp = opts?.resumeJob?.temperature ?? curSettings.temperature;
      const rawMax = opts?.resumeJob?.maxTokens ?? curSettings.maxTokens;
      const effectiveMaxTokens = isLfm
        ? Math.min(rawMax, 8192)
        : isKimi
          ? Math.min(32768, Math.max(16384, rawMax))
          : rawMax;

      const lastUser = [...historyMessages].reverse().find((m) => m.role === "user");
      const attachedRefImages = extractImageInputs(
        lastUser?.attachments as ComposerAttachment[] | undefined
      );
      const previousGeneratedImage = getLatestGeneratedImage(historyMessages);
      const isExplicitImageSlash = Boolean(
        lastUser && isSlashImagePrefix(lastUser.content)
      );
      const explicitImageTool = Boolean(
        opts?.forceImageTool || opts?.forceEditAttached || isExplicitImageSlash
      );

      const lastUserText = (lastUser?.content || "").trim();
      const isTrivialGreeting =
        Boolean(lastUserText) &&
        attachedRefImages.length === 0 &&
        !explicitImageTool &&
        TRIVIAL_GREETING_RE.test(lastUserText);

      const wantsImageTool =
        Boolean(lastUser) &&
        hasImageGenerationIntent(lastUserText, {
          explicitImageTool,
          hasAttachedImages: attachedRefImages.length > 0,
          hasPreviousImage: Boolean(previousGeneratedImage),
        });

      let attachImageTool = Boolean(
        !opts?.resumeJob &&
          opts?.allowImageTool !== false &&
          imageGenEnabledRef.current &&
          lastUser &&
          (wantsImageTool || !isTrivialGreeting)
      );

      let attachAskQuestionsTool = Boolean(
        !opts?.resumeJob &&
          opts?.allowAskQuestions !== false &&
          !explicitImageTool &&
          !isTrivialGreeting &&
          lastUser
      );

      let attachWebTools = Boolean(
        !opts?.resumeJob && !explicitImageTool && !isTrivialGreeting && lastUser
      );

      let attachSandboxTools = Boolean(
        !opts?.resumeJob && !explicitImageTool && !isTrivialGreeting && lastUser
      );

      const baseSystemPrompt =
        opts?.resumeJob?.systemPrompt ??
        (buildPersonalizedSystemPrompt({
          profile: userProfileRef.current,
          legacySystemPrompt: curSettings.systemPrompt,
        }) || "");

      setIsStreaming(true);
      setStreamingMsgId(assistantMsgId);
      setStreamingStatusNote(
        opts?.resumeJob
          ? "Reconnecting to background job…"
            : explicitImageTool
              ? "Preparing image prompt…"
              : "Starting · safe to switch apps"
      );
      stickToBottomRef.current = true;

      const prepared = opts?.resumeJob
        ? {
            apiMessages: opts.resumeJob.apiMessages.map((m) => ({ ...m })),
            hasImages: false,
          }
        : toApiMessages(historyMessages);

      const apiMessages = prepared.apiMessages;
      const hasImages = prepared.hasImages;

      let roundOffset = opts?.resumeJob?.roundOffset ?? 0;
      let allToolExecutions: ToolExecution[] = [];
      const allGeneratedImages: GeneratedImageItem[] = [];
      let accumulatedReasoning = "";
      let totalThinkingMs = 0;
      let totalUsage: NormalizedUsage | undefined;
      let clientImageCount = 0;
      const usageWithClientImages = () => addImageCredits(totalUsage, clientImageCount) as NormalizedUsage | undefined;
      const toolSummaryLog: string[] = [];
      let useSseFallback = false;

      const maybeRunToolFallbackImage = async (modelText: string): Promise<boolean> => {
        if (
          controller.signal.aborted ||
          !imageGenEnabledRef.current ||
          opts?.allowImageTool === false ||
          allGeneratedImages.length > 0 ||
          !lastUser
        ) {
          return false;
        }
        const shouldFallback =
          explicitImageTool ||
          (isImageCapabilityRefusal(modelText) &&
            looksLikeDirectImageRequest(lastUser.content));
        if (!shouldFallback) return false;

        const cleanPrompt =
          parseSlashImageCommand(lastUser.content) || lastUser.content.trim();
        if (!cleanPrompt) return false;

        const hints = extractInlineImageHints(cleanPrompt);
        const fbRatio = opts?.ratioOverride || hints.ratio || "1:1";
        const fbSize = opts?.sizeOverride || hints.size || "1K";
        const fbRefs =
          attachedRefImages.length > 0
            ? attachedRefImages
            : opts?.forceEditAttached && previousGeneratedImage?.url
              ? [previousGeneratedImage.url]
              : [];

        setStreamingStatusNote(
          fbRefs.length > 1
            ? "Composing images…"
            : fbRefs.length === 1
              ? "Editing image…"
              : "Creating image…"
        );
        patchAssistantMessage(convId, assistantMsgId, {
          content: "",
          isThinking: false,
          isGeneratingImage: true,
          imageGenMeta: {
            size: fbSize,
            ratio: fbRatio,
            prompt: cleanPrompt,
            referenceCount: fbRefs.length,
          },
          error: undefined,
        });

        try {
          const item = await requestGeneratedImage({
            prompt: cleanPrompt,
            size: fbSize,
            ratio: fbRatio,
            referenceImages: fbRefs,
            autoRouted: !explicitImageTool,
            signal: controller.signal,
          });
          allGeneratedImages.push(item);
          clientImageCount += 1;
          patchAssistantMessage(convId, assistantMsgId, {
            content: "",
            isGeneratingImage: false,
            generatedImages: [...allGeneratedImages],
            reasoning: accumulatedReasoning || undefined,
            thinkingDurationMs: totalThinkingMs || undefined,
            usage: usageWithClientImages(),
            error: undefined,
          });
          return true;
        } catch (err) {
          if ((err as { name?: string })?.name === "AbortError") return true;
          patchAssistantMessage(convId, assistantMsgId, {
            isGeneratingImage: false,
            error: err instanceof Error ? err.message : "Image generation failed.",
          });
          return true;
        }
      };

      const imageSystemHint = buildImageToolSystemHint({
        forceImageTool: explicitImageTool,
        forceEditAttached: Boolean(opts?.forceEditAttached),
        ratioOverride: opts?.ratioOverride,
        sizeOverride: opts?.sizeOverride,
        hasAttachedImages: attachedRefImages.length > 0,
        hasPreviousImage: Boolean(previousGeneratedImage),
      });

      const toolContext = {
        attachedRefImages,
        previousGeneratedImage,
        ratioOverride: opts?.ratioOverride,
        sizeOverride: opts?.sizeOverride,
        forceEditAttached: opts?.forceEditAttached,
      };

      try {
        let resumeRecord: PersistedJobRecord | undefined = opts?.resumeJob;

        while (roundOffset <= MAX_TOOL_ROUNDS && !controller.signal.aborted) {
          const activeToolDefs: Array<
            | typeof GENERATE_IMAGE_TOOL_DEF
            | typeof ASK_USER_QUESTIONS_TOOL_DEF
            | FunctionToolDef
          > = [];
          const activeToolHints: string[] = [];
          if (roundOffset < MAX_TOOL_ROUNDS) {
            if (attachWebTools) {
              activeToolDefs.push(WEB_SEARCH_TOOL_DEF, FETCH_WEBSITE_TOOL_DEF);
              activeToolHints.push(buildWebToolsSystemHint());
            }
            if (attachSandboxTools) {
              activeToolDefs.push(
                RUN_TERMINAL_COMMAND_TOOL_DEF,
                SEND_TERMINAL_INPUT_TOOL_DEF,
                WRITE_FILE_TOOL_DEF
              );
              activeToolHints.push(buildSandboxToolsSystemHint());
            }
            if (attachImageTool) {
              activeToolDefs.push(GENERATE_IMAGE_TOOL_DEF);
              activeToolHints.push(imageSystemHint);
            }
            if (attachAskQuestionsTool && roundOffset === 0) {
              activeToolDefs.push(ASK_USER_QUESTIONS_TOOL_DEF);
              activeToolHints.push(buildAskQuestionsSystemHint());
            }
          }
          const roundTools = activeToolDefs.length > 0 ? activeToolDefs : undefined;
          const effectiveSystemPrompt = [
            CORE_TEXT_SYSTEM_PROMPT,
            baseSystemPrompt.trim(),
            ...(roundTools ? activeToolHints : []),
          ]
            .filter(Boolean)
            .join("\n\n");

          if (!useSseFallback) {
            let jobRecord = resumeRecord;
            resumeRecord = undefined;

            if (!jobRecord) {
              const jobBody: Record<string, unknown> = {
                messages: apiMessages,
                model: effectiveModel,
                reasoningEffort: effectiveEffort,
                maxTokens: effectiveMaxTokens,
                systemPrompt: effectiveSystemPrompt,
                tools: roundTools,
                toolChoice: roundTools ? "auto" : undefined,
                hasImages,
                roundOffset,
                priorToolExecutions:
                  allToolExecutions.length > 0 ? allToolExecutions : undefined,
                priorReasoning: accumulatedReasoning || undefined,
                priorThinkingMs: totalThinkingMs || undefined,
                priorUsage: totalUsage,
              };
              if (!isKimi) jobBody.temperature = rawTemp;
              const prevImgUrl = toolContext.previousGeneratedImage?.url || '';
              jobBody.imageContext = {
                proxyRefs: toolContext.attachedRefImages.filter((u) =>
                  u.startsWith('/api/images/proxy?t=')
                ),
                useMessageImages: toolContext.attachedRefImages.some((u) =>
                  u.startsWith('data:image/')
                ),
                previousImageUrl: prevImgUrl.startsWith('/api/images/proxy?t=')
                  ? prevImgUrl
                  : undefined,
                ratioOverride: toolContext.ratioOverride,
                sizeOverride: toolContext.sizeOverride,
                forceEditAttached: toolContext.forceEditAttached,
              };
              if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
                // Client-chosen id + token make a retried create request idempotent.
                const jobTokenBytes = new Uint8Array(24);
                crypto.getRandomValues(jobTokenBytes);
                jobBody.jobId = crypto.randomUUID();
                jobBody.token = btoa(Array.from(jobTokenBytes, (b) => String.fromCharCode(b)).join(''))
                  .split('+')
                  .join('-')
                  .split('/')
                  .join('_')
                  .split('=')
                  .join('');
              }

              const createRes: Response = await (async () => {
                let lastCreateErr: unknown = null;
                for (let createAttempt = 0; createAttempt < 4; createAttempt += 1) {
                  try {
                    return await fetch('/api/chat/jobs', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      signal: controller.signal,
                      body: JSON.stringify(jobBody),
                    });
                  } catch (createErr) {
                    if (
                      controller.signal.aborted ||
                      (createErr as { name?: string })?.name === 'AbortError'
                    ) {
                      throw createErr;
                    }
                    lastCreateErr = createErr;
                    setStreamingStatusNote('Reconnecting...');
                    const woke = await waitForVisibleOrInterval(
                      1200 * (createAttempt + 1),
                      controller.signal
                    );
                    if (!woke) break;
                  }
                }
                if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
                throw lastCreateErr instanceof Error
                  ? lastCreateErr
                  : new Error('Network error while starting the request.');
              })();

              if (createRes.status === 501) {
                useSseFallback = true;
                continue;
              }

              if (!createRes.ok) {
                let errPayload: {
                  fallback?: string;
                  error?: string;
                  code?: string;
                  requiresSignIn?: boolean;
                } = {};
                try {
                  errPayload = (await createRes.json()) as {
                    fallback?: string;
                    error?: string;
                    code?: string;
                    requiresSignIn?: boolean;
                  };
                } catch {
                  // Ignore non-JSON
                }
                if (errPayload.fallback === "sse") {
                  useSseFallback = true;
                  continue;
                }
                if (errPayload.code === "CREDITS_INSUFFICIENT") {
                  if (errPayload.requiresSignIn) setSignInOpen(true);
                  patchAssistantMessage(convId, assistantMsgId, {
                    error: tRef.current(
                      errPayload.requiresSignIn ? "credits.signInRequired" : "credits.insufficient"
                    ),
                    isThinking: false,
                    isGeneratingImage: false,
                  });
                  return;
                }
                if (
                  (attachImageTool || attachWebTools || attachSandboxTools) &&
                  allGeneratedImages.length === 0 &&
                  (createRes.status === 400 ||
                    createRes.status === 422 ||
                    isToolSchemaUnsupportedError(errPayload.error))
                ) {
                  attachImageTool = false;
                  attachAskQuestionsTool = false;
                  attachWebTools = false;
                  attachSandboxTools = false;
                  continue;
                }
                if (allGeneratedImages.length > 0) {
                  patchAssistantMessage(convId, assistantMsgId, {
                    isThinking: false,
                    isGeneratingImage: false,
                    ...(allGeneratedImages.length > 0
                      ? { generatedImages: [...allGeneratedImages] }
                      : {}),
                    error: undefined,
                  });
                  return;
                }
                patchAssistantMessage(convId, assistantMsgId, {
                  error: sanitizePublicText(
                    errPayload.error ||
                      `Could not start generation (HTTP ${createRes.status}).`
                  ),
                  isThinking: false,
                });
                return;
              }

              const created = (await createRes.json()) as {
                id: string;
                token: string;
                model: string;
              };

              jobRecord = {
                jobId: created.id,
                token: created.token,
                convId,
                msgId: assistantMsgId,
                model: effectiveModel,
                reasoningEffort: effectiveEffort,
                temperature: rawTemp,
                maxTokens: effectiveMaxTokens,
                systemPrompt: effectiveSystemPrompt || "",
                roundOffset,
                apiMessages: apiMessages.map((m) => ({ ...m })),
                startedAt: Date.now(),
              };
            }

            const outcome = await watchBackgroundJob(
              jobRecord,
              controller.signal,
              () => allGeneratedImages
            );
            savePersistedJob(null, scopeEmail);
            activeJobRef.current = null;
            if (outcome.generatedImages && outcome.generatedImages.length > 0) {
              for (const srvImg of outcome.generatedImages) {
                if (!allGeneratedImages.some((x) => x.id === srvImg.id)) {
                  allGeneratedImages.push(srvImg);
                }
              }
            }

            if (
              outcome.status === "error" &&
              (attachImageTool ||
                attachAskQuestionsTool ||
                attachWebTools ||
                attachSandboxTools) &&
              allGeneratedImages.length === 0 &&
              isToolSchemaUnsupportedError(outcome.error)
            ) {
              attachImageTool = false;
              attachAskQuestionsTool = false;
              attachWebTools = false;
              attachSandboxTools = false;
              patchAssistantMessage(convId, assistantMsgId, {
                error: undefined,
                content: "",
              });
              continue;
            }

            accumulatedReasoning = outcome.reasoning;
            totalThinkingMs = outcome.thinkingDurationMs;
            totalUsage = mergeCreditUsage(totalUsage, outcome.usage);
            allToolExecutions = outcome.toolExecutions.map((t) => ({ ...t }));

            if (outcome.errorCode === "CREDITS_INSUFFICIENT") {
              if (!userEmailRef.current) setSignInOpen(true);
              patchAssistantMessage(convId, assistantMsgId, {
                content: outcome.content,
                reasoning: outcome.reasoning || undefined,
                usage: usageWithClientImages(),
                isThinking: false,
                isGeneratingImage: false,
                error: tRef.current(
                  userEmailRef.current ? "credits.insufficient" : "credits.signInRequired"
                ),
              });
              return;
            }

            if (outcome.status === "awaiting_tools" && outcome.toolCalls.length > 0) {
              const askCall = outcome.toolCalls.find(
                (c) => c.function?.name === "ask_user_questions"
              );
              if (askCall) {
                const parsedQuestions = parseAskQuestionsArgs(
                  safeParseArgs(askCall.function.arguments)
                );
                if (parsedQuestions.length > 0) {
                  const visibleLead =
                    outcome.content.trim() ||
                    "Silakan pilih beberapa preferensi di bawah agar saya bisa menyesuaikan hasilnya.";
                  patchAssistantMessage(convId, assistantMsgId, {
                    content: visibleLead,
                    reasoning: accumulatedReasoning || undefined,
                    isThinking: false,
                    isGeneratingImage: false,
                    thinkingDurationMs: totalThinkingMs || undefined,
                    toolExecutions:
                      allToolExecutions.length > 0
                        ? allToolExecutions.map((t) => ({ ...t }))
                        : undefined,
                    usage: usageWithClientImages(),
                  });
                  setPendingQuestions({
                    batchId: createId("ask"),
                    convId,
                    assistantMsgId,
                    toolCallId: askCall.id,
                    questions: parsedQuestions,
                  });
                  return;
                }
              }
              apiMessages.push({
                role: "assistant",
                content: outcome.content || null,
                ...(outcome.reasoning ? { reasoning_content: outcome.reasoning } : {}),
                tool_calls: outcome.toolCalls,
              });

              const toolResults = await executeClientToolCalls(
                convId,
                assistantMsgId,
                outcome.toolCalls,
                outcome.content,
                allToolExecutions,
                allGeneratedImages,
                toolContext,
                toolSummaryLog,
                accumulatedReasoning,
                totalThinkingMs,
                usageWithClientImages(),
                controller.signal,
                () => { clientImageCount += 1; }
              );
              apiMessages.push(...toolResults);
              roundOffset += 1;
              continue;
            }

            if (outcome.status === "completed") {
              setStreamingStatusNote(null);
              const needsMediaFallback =
                (explicitImageTool && allGeneratedImages.length === 0) ||
                isImageCapabilityRefusal(outcome.content);
              if (!needsMediaFallback) {
                isStreamingRef.current = false;
                setIsStreaming(false);
                setStreamingMsgId(null);
              }
              await maybeRunToolFallbackImage(outcome.content);
            } else if (
              outcome.status === "error" &&
              allGeneratedImages.length === 0 &&
              explicitImageTool
            ) {
              await maybeRunToolFallbackImage("");
            }

            if (
              outcome.status === "completed" &&
              wentHiddenDuringJobRef.current &&
              (outcome.content.trim().length > 0 ||
                allGeneratedImages.length > 0)
            ) {
              notify(tRef.current("toast.backgroundFinished"));
            }
            return;
          }

          const isFinalRound = roundOffset === MAX_TOOL_ROUNDS;
          const reasoningPrefix = accumulatedReasoning;
          let roundThinkingStart: number | null = null;

          const turn = await streamSingleTurnSse(apiMessages, {
            model: effectiveModel,
            reasoningEffort: effectiveEffort,
            temperature: isKimi ? undefined : rawTemp,
            maxTokens: effectiveMaxTokens,
            systemPrompt: effectiveSystemPrompt,
            tools: !isFinalRound ? roundTools : undefined,
            toolChoice: !isFinalRound && roundTools ? "auto" : undefined,
            hasImages,
            signal: controller.signal,
            onStatus: (note) => setStreamingStatusNote(note),
            onUpdate: (visible, roundThink) => {
              if (roundThink && roundThinkingStart === null) {
                roundThinkingStart = Date.now();
              }
              const merged = [reasoningPrefix, roundThink].filter(Boolean).join("\n\n");
              accumulatedReasoning = merged;
              patchAssistantMessage(convId, assistantMsgId, {
                content: visible,
                reasoning: merged || undefined,
                isThinking: Boolean(roundThink && !visible),
                toolExecutions:
                  allToolExecutions.length > 0
                    ? allToolExecutions.map((t) => ({ ...t }))
                    : undefined,
                generatedImages:
                  allGeneratedImages.length > 0 ? [...allGeneratedImages] : undefined,
              });
            },
          });

          if (
            turn.error &&
            (attachImageTool || attachWebTools || attachSandboxTools) &&
            allGeneratedImages.length === 0 &&
            isToolSchemaUnsupportedError(turn.error)
          ) {
            attachImageTool = false;
            attachAskQuestionsTool = false;
            attachWebTools = false;
            attachSandboxTools = false;
            continue;
          }

          if (roundThinkingStart !== null) {
            totalThinkingMs += Math.max(500, Date.now() - roundThinkingStart);
          }
          if (turn.reasoning) {
            accumulatedReasoning = [reasoningPrefix, turn.reasoning]
              .filter(Boolean)
              .join("\n\n");
          }
          if (turn.usage) {
            totalUsage = {
              promptTokens: (totalUsage?.promptTokens ?? 0) + turn.usage.promptTokens,
              completionTokens:
                (totalUsage?.completionTokens ?? 0) + turn.usage.completionTokens,
              totalTokens: (totalUsage?.totalTokens ?? 0) + turn.usage.totalTokens,
              ...((totalUsage?.credits !== undefined || turn.usage.credits !== undefined)
                ? { credits: (totalUsage?.credits ?? 0) + (turn.usage.credits ?? 0) }
                : {}),
            };
          }

          if (turn.error) {
            if (turn.errorCode === "CREDITS_INSUFFICIENT") {
              if (turn.requiresSignIn) setSignInOpen(true);
              patchAssistantMessage(convId, assistantMsgId, {
                error: tRef.current(
                  turn.requiresSignIn ? "credits.signInRequired" : "credits.insufficient"
                ),
                usage: usageWithClientImages(),
                isThinking: false,
                isGeneratingImage: false,
              });
              return;
            }
            if (allGeneratedImages.length > 0) {
              patchAssistantMessage(convId, assistantMsgId, {
                error: undefined,
                reasoning: accumulatedReasoning || undefined,
                isThinking: false,
                isGeneratingImage: false,
                thinkingDurationMs: totalThinkingMs || undefined,
                ...(allGeneratedImages.length > 0
                  ? { generatedImages: [...allGeneratedImages] }
                  : {}),
                usage: usageWithClientImages(),
              });
              return;
            }
            if (explicitImageTool && (await maybeRunToolFallbackImage(""))) {
              return;
            }
            patchAssistantMessage(convId, assistantMsgId, {
              error: turn.error,
              reasoning: accumulatedReasoning || undefined,
              isThinking: false,
              thinkingDurationMs: totalThinkingMs || undefined,
              usage: usageWithClientImages(),
            });
            return;
          }

          if (turn.toolCalls.length === 0 || isFinalRound) {
            if (await maybeRunToolFallbackImage(turn.content)) {
              return;
            }
            patchAssistantMessage(convId, assistantMsgId, {
              content: turn.content,
              reasoning: accumulatedReasoning || undefined,
              isThinking: false,
              thinkingDurationMs: totalThinkingMs || undefined,
              toolExecutions:
                allToolExecutions.length > 0
                  ? allToolExecutions.map((t) => ({ ...t }))
                  : undefined,
              generatedImages:
                allGeneratedImages.length > 0 ? [...allGeneratedImages] : undefined,
              usage: usageWithClientImages(),
              error:
                !turn.content.trim() &&
                allToolExecutions.length === 0 &&
                allGeneratedImages.length === 0
                  ? "No visible response returned. Please tap Retry."
                  : undefined,
            });
            return;
          }

          const askCallSse = turn.toolCalls.find(
            (c) => c.function?.name === "ask_user_questions"
          );
          if (askCallSse) {
            const parsedQuestions = parseAskQuestionsArgs(
              safeParseArgs(askCallSse.function.arguments)
            );
            if (parsedQuestions.length > 0) {
              const visibleLead =
                turn.content.trim() ||
                "Silakan pilih beberapa preferensi di bawah agar saya bisa menyesuaikan hasilnya.";
              patchAssistantMessage(convId, assistantMsgId, {
                content: visibleLead,
                reasoning: accumulatedReasoning || undefined,
                isThinking: false,
                isGeneratingImage: false,
                thinkingDurationMs: totalThinkingMs || undefined,
                toolExecutions:
                  allToolExecutions.length > 0
                    ? allToolExecutions.map((t) => ({ ...t }))
                    : undefined,
                usage: usageWithClientImages(),
              });
              setPendingQuestions({
                batchId: createId("ask"),
                convId,
                assistantMsgId,
                toolCallId: askCallSse.id,
                questions: parsedQuestions,
              });
              return;
            }
          }
          apiMessages.push({
            role: "assistant",
            content: turn.content || null,
            ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
            tool_calls: turn.toolCalls,
          });

          const toolResults = await executeClientToolCalls(
            convId,
            assistantMsgId,
            turn.toolCalls,
            turn.content,
            allToolExecutions,
            allGeneratedImages,
            toolContext,
            toolSummaryLog,
            accumulatedReasoning,
            totalThinkingMs,
            usageWithClientImages(),
            controller.signal,
            () => { clientImageCount += 1; }
          );
          apiMessages.push(...toolResults);
          roundOffset += 1;
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== "AbortError") {
          const message =
            err instanceof Error ? err.message : "Unexpected error occurred.";
          patchAssistantMessage(convId, assistantMsgId, {
            error:
              allGeneratedImages.length > 0
                ? undefined
                : sanitizePublicText(message),
            isThinking: false,
            isGeneratingImage: false,
          });
        } else if (!userStoppedRef.current) {
          patchAssistantMessage(convId, assistantMsgId, {
            isThinking: false,
            isGeneratingImage: false,
          });
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
        isStreamingRef.current = false;
        setIsStreaming(false);
        setStreamingMsgId(null);
        setStreamingStatusNote(null);
        wentHiddenDuringJobRef.current = false;
        try {
          persistConversations(conversationsRef.current, userEmailRef.current);
        } catch {
          // Ignore storage quota issues
        }
        void refreshCredits();
      }
    },
    [
      executeClientToolCalls,
      notify,
      patchAssistantMessage,
      refreshCredits,
      requestGeneratedImage,
      streamSingleTurnSse,
      watchBackgroundJob,
    ]
  );

  // Hydrate per-account scoped state once auth status resolves or user changes
  useEffect(() => {
    if (sessionStatus === "loading") return;
    if (loadedScopeRef.current === currentScope) return;

    abortRef.current?.abort();
    activeJobRef.current = null;
    setIsStreaming(false);
    setStreamingMsgId(null);
    setStreamingStatusNote(null);
    stopSpeech();

    const loadedConvs = readStoredConversations(userEmail);
    const loadedSettings = readStoredSettings(userEmail);
    const loadedProfile = readStoredUserProfile(userEmail, {
      fallbackName: session?.user?.name,
      legacySystemPrompt: loadedSettings.systemPrompt,
    });
    const savedActive = localStorage.getItem(scopedKey(STORAGE_ACTIVE_KEY, userEmail));
    const pendingJob = readPersistedJob(userEmail);
    const rawSpeed = localStorage.getItem(scopedKey(STORAGE_TTS_SPEED_KEY, userEmail));
    const parsedSpeed = rawSpeed ? Number(rawSpeed) : 1;

    loadedScopeRef.current = currentScope;
    setPendingQuestions(null);
    setConversations(loadedConvs);
    conversationsRef.current = loadedConvs;
    setSettings(loadedSettings);
    settingsRef.current = loadedSettings;
    setUserProfile(loadedProfile);
    userProfileRef.current = loadedProfile;
    setTtsSpeed(
      TTS_SPEEDS.includes(parsedSpeed as (typeof TTS_SPEEDS)[number]) ? parsedSpeed : 1
    );

    setGuestChatCount(userEmail ? readStoredConversations(null).length : 0);

    if (pendingJob && loadedConvs.some((c) => c.id === pendingJob.convId)) {
      setActiveId(pendingJob.convId);
      const targetConv = loadedConvs.find((c) => c.id === pendingJob.convId)!;
      if (targetConv.messages.some((m) => m.id === pendingJob.msgId)) {
        void runAssistantLoop(pendingJob.convId, targetConv.messages, pendingJob.msgId, {
          resumeJob: pendingJob,
        });
      } else {
        savePersistedJob(null, userEmail);
      }
    } else {
      if (pendingJob) savePersistedJob(null, userEmail);
      setActiveId(
        savedActive && loadedConvs.some((c) => c.id === savedActive) ? savedActive : null
      );
    }
  }, [currentScope, runAssistantLoop, sessionStatus, stopSpeech, userEmail]);

  useEffect(() => {
    if (loadedScopeRef.current !== currentScope) return;
    const root = document.documentElement;
    if (settings.theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");

    const themeColor = settings.theme === "dark" ? "#080809" : "#FAFAFA";
    let themeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (!themeMeta) {
      themeMeta = document.createElement("meta");
      themeMeta.name = "theme-color";
      document.head.appendChild(themeMeta);
    }
    themeMeta.content = themeColor;
    themeMeta.removeAttribute("media");
    document
      .querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')
      .forEach((meta) => {
        if (meta !== themeMeta) meta.remove();
      });

    persistSettings(settings, userEmail);
  }, [settings, currentScope, userEmail]);

  useEffect(() => {
    if (loadedScopeRef.current !== currentScope) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    cancelSaveIdleRef.current?.();

    const scopeAtSchedule = currentScope;
    const emailAtSchedule = userEmail;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      cancelSaveIdleRef.current = scheduleIdle(() => {
        cancelSaveIdleRef.current = null;
        if (loadedScopeRef.current !== scopeAtSchedule) return;
        persistConversations(conversationsRef.current, emailAtSchedule);
      });
    }, 400);
  }, [conversations, currentScope, userEmail]);

  useEffect(() => {
    if (loadedScopeRef.current !== currentScope) return;
    const key = scopedKey(STORAGE_ACTIVE_KEY, userEmail);
    try {
      if (activeId) localStorage.setItem(key, activeId);
      else localStorage.removeItem(key);
    } catch {
      // Ignore
    }
  }, [activeId, currentScope, userEmail]);

  const handleImportGuestChats = useCallback(() => {
    const email = userEmailRef.current;
    if (!email) return;
    const guestConvs = readStoredConversations(null);
    if (guestConvs.length === 0) {
      setGuestChatCount(0);
      return;
    }
    setConversations((prev) => {
      const existingIds = new Set(prev.map((c) => c.id));
      const toAdd = guestConvs.filter((c) => !existingIds.has(c.id));
      const merged = [...toAdd, ...prev].sort(
        (a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0)
      );
      persistConversations(merged, email);
      return merged;
    });
    persistConversations([], null);
    try {
      localStorage.removeItem(STORAGE_ACTIVE_KEY);
    } catch {
      // Ignore
    }
    setGuestChatCount(0);
    notify(
      tRef.current(
        guestConvs.length === 1 ? "toast.importedOne" : "toast.importedMany",
        { count: fmtRef.current.number(guestConvs.length) }
      )
    );
  }, [notify]);

  const cancelActiveJobOnServer = useCallback(() => {
    const email = userEmailRef.current;
    const active = activeJobRef.current ?? readPersistedJob(email);
    activeJobRef.current = null;
    savePersistedJob(null, email);
    if (!active) return;
    void fetch(`/api/chat/jobs/${encodeURIComponent(active.jobId)}`, {
      method: "DELETE",
      headers: { "x-job-token": active.token },
      keepalive: true,
    }).catch(() => {});
  }, []);

  const handleStop = useCallback(() => {
    userStoppedRef.current = true;
    abortRef.current?.abort();
    cancelActiveJobOnServer();
    notify(tRef.current("toast.generationStopped"));
  }, [cancelActiveJobOnServer, notify]);

  const sendPrompt = useCallback(
    async (
      promptText: string,
      attachedFiles: ComposerAttachment[] = [],
      opts?: ComposerSubmitOptions & { forceText?: boolean; suppressAskQuestions?: boolean }
    ) => {
      const trimmed = promptText.trim();
      if ((!trimmed && attachedFiles.length === 0) || isStreamingRef.current) return;
      if (creditStatusRef.current !== "ready") {
        notify(tRef.current(creditStatusRef.current === "error" ? "credits.unavailable" : "credits.loading"));
        return;
      }
      setPendingQuestions(null);

      const existingConv = activeIdRef.current
        ? conversationsRef.current.find((c) => c.id === activeIdRef.current) ?? null
        : null;

      const slashImgPrompt = parseSlashImageCommand(trimmed);
      const isSlashImg = isSlashImagePrefix(trimmed);
      const titleSeed = slashImgPrompt || trimmed || "Attached files";

      const curSettings = settingsRef.current;
      const now = Date.now();
      const userMsg: ChatMessageType = {
        id: createId("msg"),
        role: "user",
        content: trimmed || "Please review the attached files.",
        createdAt: now,
        attachments: attachedFiles.length > 0 ? attachedFiles : undefined,
      };
      const assistantMsg: CompatMessage = {
        id: createId("msg"),
        role: "assistant",
        content: "",
        createdAt: now + 1,
      };

      let targetConvId = existingConv?.id ?? null;
      let historyForApi: ChatMessageType[] = [userMsg];

      if (!targetConvId || !existingConv) {
  const newConv: Conversation = {
    id: createId("conv"),
    title: makeTitleFromPrompt(titleSeed),
    messages: [userMsg, assistantMsg],
    createdAt: now,
    updatedAt: now,
    model: curSettings.model,
    pinned: false,
    reasoningEffort: curSettings.reasoningEffort,
  };
        targetConvId = newConv.id;
        setConversations((prev) => [newConv, ...prev]);
        setActiveId(newConv.id);
      } else {
        historyForApi = [...existingConv.messages, userMsg];
        setConversations((prev) =>
          prev.map((c) =>
            c.id === targetConvId
              ? {
                  ...c,
                  title:
                    c.messages.length === 0 ? makeTitleFromPrompt(titleSeed) : c.title,
                  updatedAt: now,
                  model: curSettings.model,
                  reasoningEffort: curSettings.reasoningEffort,
                  messages: [...c.messages, userMsg, assistantMsg],
                }
              : c
          )
        );
      }

      stickToBottomRef.current = true;
      requestAnimationFrame(() => scrollToBottom("smooth"));

      await runAssistantLoop(targetConvId, historyForApi, assistantMsg.id, {
        allowImageTool: !opts?.forceText,
        forceImageTool: Boolean(!opts?.forceText && (opts?.forceImageTool || isSlashImg)),
        forceEditAttached: Boolean(!opts?.forceText && opts?.forceEditAttached),
        ratioOverride: opts?.ratioOverride,
        sizeOverride: opts?.sizeOverride,
        allowAskQuestions: !opts?.suppressAskQuestions,
      });
    },
    [notify, runAssistantLoop, scrollToBottom]
  );

  const handleComposerSubmit = useCallback(
    (
      text: string,
      attached: ComposerAttachment[],
      options?: ComposerSubmitOptions
    ) => {
      void sendPrompt(text, attached, options);
    },
    [sendPrompt]
  );

  const handleSelectStarterPrompt = useCallback(
    (prompt: string) => {
      void sendPrompt(prompt, [], { forceText: true });
    },
    [sendPrompt]
  );

  const handleNewChat = useCallback(() => {
    if (isStreamingRef.current) {
      userStoppedRef.current = true;
      isStreamingRef.current = false;
      setIsStreaming(false);
      setStreamingMsgId(null);
      setStreamingStatusNote(null);
      abortRef.current?.abort();
      cancelActiveJobOnServer();
    }
    stopSpeech();
    setPendingQuestions(null);
    setActiveId(null);
    activeIdRef.current = null;
    composerRef.current?.clear();
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [cancelActiveJobOnServer, stopSpeech]);

  const regenerateImageMessage = useCallback(
    (
      assistantMsgId: string,
      overrides?: { size?: ImageSize; ratio?: ImageRatio; imageId?: string }
    ) => {
      const curActiveId = activeIdRef.current;
      if (!curActiveId || isStreamingRef.current) return;
      const conv = conversationsRef.current.find((c) => c.id === curActiveId);
      if (!conv) return;
      const idx = conv.messages.findIndex((m) => m.id === assistantMsgId);
      if (idx === -1) return;

      const targetMsg = conv.messages[idx] as CompatMessage;
      const priorMessages = conv.messages.slice(0, idx);
      const lastUserMsg = [...priorMessages].reverse().find((m) => m.role === "user");
      if (!lastUserMsg) return;

      const existingImgs = targetMsg.generatedImages ?? [];
      const prevImg =
        (overrides?.imageId
          ? existingImgs.find((g) => g.id === overrides.imageId)
          : undefined) || existingImgs[0];

      const attachedRefs = extractImageInputs(
        lastUserMsg.attachments as ComposerAttachment[] | undefined
      );
      const earlierGenImg = getImmediatelyPrecedingGeneratedImage(
        priorMessages.slice(0, priorMessages.length - 1)
      );
      const refImages =
        attachedRefs.length > 0
          ? attachedRefs
          : prevImg?.mode && prevImg.mode !== "text2img" && earlierGenImg?.url
            ? [earlierGenImg.url]
            : [];

      const prompt =
        prevImg?.prompt ||
        parseSlashImageCommand(lastUserMsg.content) ||
        lastUserMsg.content;
      const nextSize = normalizeImageSize(
        overrides?.size || prevImg?.size || targetMsg.imageGenMeta?.size
      );
      const nextRatio = normalizeImageRatio(
        overrides?.ratio || prevImg?.ratio || targetMsg.imageGenMeta?.ratio
      );

      const keepInPlace = Boolean(
        overrides?.imageId &&
          (targetMsg.content.trim().length > 0 || existingImgs.length > 1)
      );

      if (keepInPlace) {
        void runDirectImageRegeneration(curActiveId, targetMsg.id, prompt, refImages, {
          size: nextSize,
          ratio: nextRatio,
          autoRouted: prevImg?.autoRouted,
          replaceImageId: overrides?.imageId,
          existingImages: existingImgs,
        });
        return;
      }

      const freshAssistant: CompatMessage = {
        id: createId("msg"),
        role: "assistant",
        content: "",
        createdAt: Date.now(),
        isGeneratingImage: true,
        imageGenMeta: { size: nextSize, ratio: nextRatio, referenceCount: refImages.length },
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === curActiveId
            ? {
                ...c,
                updatedAt: Date.now(),
                messages: [...priorMessages, freshAssistant, ...c.messages.slice(idx + 1)],
              }
            : c
        )
      );

      void runDirectImageRegeneration(curActiveId, freshAssistant.id, prompt, refImages, {
        size: nextSize,
        ratio: nextRatio,
        autoRouted: prevImg?.autoRouted,
      });
    },
    [runDirectImageRegeneration]
  );

  const handleRetry = useCallback(
    (assistantMsgId: string, modelOverride?: string) => {
      const curActiveId = activeIdRef.current;
      if (!curActiveId || isStreamingRef.current) return;
      const conv = conversationsRef.current.find((c) => c.id === curActiveId);
      if (!conv) return;
      const idx = conv.messages.findIndex((m) => m.id === assistantMsgId);
      if (idx === -1) return;

      const targetMsg = conv.messages[idx] as CompatMessage;
      const priorMessages = conv.messages.slice(0, idx);
      if (priorMessages.length === 0) return;

      const wasPureImageMsg = Boolean(
        !modelOverride &&
          !targetMsg.content.trim() &&
          (targetMsg.generatedImages?.length || targetMsg.imageGenMeta)
      );
      if (wasPureImageMsg) {
        regenerateImageMessage(assistantMsgId);
        return;
      }

      if (modelOverride && modelOverride !== settingsRef.current.model) {
        setSettings((prev) => ({ ...prev, model: modelOverride }));
      }

      const freshAssistant: ChatMessageType = {
        id: createId("msg"),
        role: "assistant",
        content: "",
        createdAt: Date.now(),
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === curActiveId
            ? {
                ...c,
                updatedAt: Date.now(),
                model: modelOverride || c.model,
                messages: [...priorMessages, freshAssistant],
              }
            : c
        )
      );

      void runAssistantLoop(curActiveId, priorMessages, freshAssistant.id, {
        modelOverride,
      });
    },
    [regenerateImageMessage, runAssistantLoop]
  );

  const handleAskAsText = useCallback(
    (assistantMsgId: string) => {
      const curActiveId = activeIdRef.current;
      if (!curActiveId || isStreamingRef.current) return;
      const conv = conversationsRef.current.find((c) => c.id === curActiveId);
      if (!conv) return;
      const idx = conv.messages.findIndex((m) => m.id === assistantMsgId);
      if (idx === -1) return;
      const priorMessages = conv.messages.slice(0, idx);
      if (priorMessages.length === 0) return;

      const freshAssistant: ChatMessageType = {
        id: createId("msg"),
        role: "assistant",
        content: "",
        createdAt: Date.now(),
      };

      setConversations((prev) =>
        prev.map((c) =>
          c.id === curActiveId
            ? { ...c, updatedAt: Date.now(), messages: [...priorMessages, freshAssistant] }
            : c
        )
      );

      void runAssistantLoop(curActiveId, priorMessages, freshAssistant.id, {
        allowImageTool: false,
      });
    },
    [runAssistantLoop]
  );

  const handleEditGeneratedImage = useCallback(
    (img: GeneratedImageItem) => {
      if (!isSafeLocalImageUrl(img.url)) {
        notify(tRef.current("composer.imageUnavailableEdit"));
        return;
      }
      composerRef.current?.startImageEdit(img.url, {
        name: "generated.png",
        ratio: img.ratio,
        size: img.size,
      });
      notify(tRef.current("toast.imageAttachedEdit"));
    },
    [notify]
  );

  const handleEditUserMessage = useCallback(
    (userMsgId: string, newContent: string) => {
      const curActiveId = activeIdRef.current;
      if (!curActiveId || isStreamingRef.current) return;
      const conv = conversationsRef.current.find((c) => c.id === curActiveId);
      if (!conv) return;
      const idx = conv.messages.findIndex((m) => m.id === userMsgId);
      if (idx === -1) return;

      const updatedUser: ChatMessageType = {
        ...conv.messages[idx],
        content: newContent,
      };
      const priorMessages = [...conv.messages.slice(0, idx), updatedUser];
      const freshAssistant: CompatMessage = {
        id: createId("msg"),
        role: "assistant",
        content: "",
        createdAt: Date.now(),
      };

      const isSlashImg = isSlashImagePrefix(newContent);
      const titleSeed =
        parseSlashImageCommand(newContent) ||
        newContent;

      setConversations((prev) =>
        prev.map((c) =>
          c.id === curActiveId
            ? {
                ...c,
                title: idx === 0 ? makeTitleFromPrompt(titleSeed) : c.title,
                updatedAt: Date.now(),
                messages: [...priorMessages, freshAssistant],
              }
            : c
        )
      );

      void runAssistantLoop(curActiveId, priorMessages, freshAssistant.id, {
        allowImageTool: true,
        forceImageTool: isSlashImg,
      });
    },
    [runAssistantLoop]
  );

  const handleRenameConversation = useCallback((id: string, title: string) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, title } : c)));
  }, []);

  const handleDeleteConversation = useCallback(
    (id: string) => {
      if (id === activeIdRef.current && isStreamingRef.current) {
        userStoppedRef.current = true;
        abortRef.current?.abort();
        cancelActiveJobOnServer();
      }
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (id === activeIdRef.current) {
        setPendingQuestions(null);
        setActiveId(null);
      }
    },
    [cancelActiveJobOnServer]
  );

  const handleSelectConversation = useCallback(
    (id: string) => {
      if (isStreamingRef.current) {
        userStoppedRef.current = true;
        abortRef.current?.abort();
        cancelActiveJobOnServer();
      }
      stopSpeech();
      setPendingQuestions(null);
      setActiveId(id);
      stickToBottomRef.current = true;
    },
    [cancelActiveJobOnServer, stopSpeech]
  );

  const handleClearAll = useCallback(() => {
    if (isStreamingRef.current) {
      userStoppedRef.current = true;
      abortRef.current?.abort();
      cancelActiveJobOnServer();
    }
    stopSpeech();
    setConversations([]);
    setActiveId(null);
    notify(tRef.current("toast.allChatsCleared"));
  }, [cancelActiveJobOnServer, notify, stopSpeech]);

  const handleBootSandbox = useCallback(() => {
    void sandbox.boot().catch((err) => {
      notify(err instanceof Error ? err.message : tRef.current("toast.sandboxBootFailed"));
    });
  }, [notify, sandbox]);

  const handleReasoningEffortChange = useCallback((effort: ReasoningEffort) => {
    setSettings((prev) =>
      prev.reasoningEffort === effort ? prev : { ...prev, reasoningEffort: effort }
    );
  }, []);

  const handleSelectModel = useCallback((modelId: string) => {
    if (isLegacyImageModelId(modelId)) return;
    setSettings((prev) => (prev.model === modelId ? prev : { ...prev, model: modelId }));
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<WorkspaceSettings>) => {
    setSettings((prev) => ({
      ...prev,
      ...patch,
      ...(patch.model && isLegacyImageModelId(patch.model) ? { model: prev.model } : {}),
    }));
  }, []);

  const handleOpenSidebar = useCallback(() => setSidebarOpen(true), []);
  const handleCloseSidebar = useCallback(() => setSidebarOpen(false), []);
  const handleOpenSettings = useCallback(() => {
    setSettingsInitialView("hub");
    setSettingsOpen(true);
  }, []);
  const handleOpenProfile = useCallback(() => {
    setSettingsInitialView("profil");
    setSettingsOpen(true);
  }, []);
  const handleCloseSettings = useCallback(() => setSettingsOpen(false), []);

  const handleSaveProfile = useCallback(
    (next: UserProfile) => {
      setUserProfile(next);
      userProfileRef.current = next;
      persistUserProfile(next, userEmailRef.current);
      setSettings((prev) =>
        prev.systemPrompt === next.customInstructions
          ? prev
          : { ...prev, systemPrompt: next.customInstructions }
      );
      notify(tRef.current("settings.profileSaved"));
    },
    [notify]
  );

  const handleDeleteAccount = useCallback(() => {
    if (isStreamingRef.current) {
      userStoppedRef.current = true;
      abortRef.current?.abort();
      cancelActiveJobOnServer();
    }
    stopSpeech();
    setPendingQuestions(null);
    clearAllUserLocalData(userEmailRef.current);
    setConversations([]);
    conversationsRef.current = [];
    setActiveId(null);
    activeIdRef.current = null;
    setUserProfile(DEFAULT_USER_PROFILE);
    userProfileRef.current = DEFAULT_USER_PROFILE;
    setSettings(DEFAULT_SETTINGS);
    settingsRef.current = DEFAULT_SETTINGS;
    composerRef.current?.clear();
  }, [cancelActiveJobOnServer, stopSpeech]);

  const handleDismissQuestions = useCallback(() => {
    setPendingQuestions(null);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, []);

  const handleCompleteQuestions = useCallback(
    (answers: AskQuestionAnswer[]) => {
      setPendingQuestions(null);
      const formatted = formatAnswersAsUserMessage(answers);
      if (!formatted) return;
      void sendPrompt(formatted, [], { suppressAskQuestions: true });
    },
    [sendPrompt]
  );
  const handleOpenSignIn = useCallback(() => setSignInOpen(true), []);
  const handleCloseSignIn = useCallback(() => setSignInOpen(false), []);
  const handleRefreshModels = useCallback(() => {
    void fetchModels(true);
  }, [fetchModels]);
  const handlePreviewImage = useCallback((src: string, name: string) => {
    if (!isSafeLocalImageUrl(src)) return;
    setLightbox({ src, name, kind: "image" });
  }, []);
  // Native Read-Aloud TTS
  const speakWithBrowser = useCallback(
    (messageId: string, chunks: string[], runId: number) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        stopSpeech();
        notify(tRef.current("audio.playbackUnavailable"));
        return;
      }
      setTtsMode("browser");
      setSpeechLoadingId(null);
      setSpeakingMsgId(messageId);
      setSpeechPaused(false);

      const playIdx = (idx: number) => {
        if (ttsRunIdRef.current !== runId) return;
        if (idx >= chunks.length) {
          stopSpeech();
          return;
        }
        setSpeechProgress({ idx: idx + 1, total: chunks.length });
        const utter = new SpeechSynthesisUtterance(chunks[idx]);
        utter.rate = ttsSpeedRef.current;
        utter.onend = () => playIdx(idx + 1);
        utter.onerror = () => stopSpeech();
        window.speechSynthesis.speak(utter);
      };

      window.speechSynthesis.cancel();
      playIdx(0);
    },
    [notify, stopSpeech]
  );

  const handleSpeak = useCallback(
    (messageId: string, text: string) => {
      if (
        speakingMsgIdRef.current === messageId ||
        speechLoadingIdRef.current === messageId
      ) {
        stopSpeech();
        return;
      }
      stopSpeech();
      const chunks = splitSpeechChunks(text, 680);
      if (!chunks.length) return;

      const runId = ++ttsRunIdRef.current;
      setSpeechLoadingId(messageId);
      setSpeechProgress({ idx: 1, total: chunks.length });

      const cache = new Map<number, Promise<string | null>>();
      const fetchChunk = (i: number): Promise<string | null> => {
        if (cache.has(i)) return cache.get(i)!;
        const p = fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: chunks[i] }),
        })
          .then(async (res) => {
            if (!res.ok) return null;
            const ct = res.headers.get("content-type") || "";
            if (!ct.startsWith("audio/")) return null;
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            ttsBlobUrlsRef.current.push(url);
            return url;
          })
          .catch(() => null);
        cache.set(i, p);
        return p;
      };

      const playChunk = async (i: number) => {
        if (ttsRunIdRef.current !== runId) return;
        if (i >= chunks.length) {
          stopSpeech();
          return;
        }
        if (i + 1 < chunks.length) void fetchChunk(i + 1);
        const url = await fetchChunk(i);
        if (ttsRunIdRef.current !== runId) return;

        if (!url) {
          speakWithBrowser(messageId, chunks.slice(i), runId);
          return;
        }

        setTtsMode("neural");
        setSpeechLoadingId(null);
        setSpeakingMsgId(messageId);
        setSpeechPaused(false);
        setSpeechProgress({ idx: i + 1, total: chunks.length });

        const audio = new Audio(url);
        audio.playbackRate = ttsSpeedRef.current;
        audioRef.current = audio;
        audio.onended = () => void playChunk(i + 1);
        audio.onerror = () => speakWithBrowser(messageId, chunks.slice(i), runId);
        try {
          await audio.play();
        } catch {
          speakWithBrowser(messageId, chunks.slice(i), runId);
        }
      };

      void playChunk(0);
    },
    [speakWithBrowser, stopSpeech]
  );

  const toggleSpeechPause = useCallback(() => {
    if (ttsMode === "neural" && audioRef.current) {
      if (audioRef.current.paused) {
        void audioRef.current.play();
        setSpeechPaused(false);
      } else {
        audioRef.current.pause();
        setSpeechPaused(true);
      }
    } else if (typeof window !== "undefined" && "speechSynthesis" in window) {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
        setSpeechPaused(false);
      } else {
        window.speechSynthesis.pause();
        setSpeechPaused(true);
      }
    }
  }, [ttsMode]);

  const cycleTtsSpeed = useCallback(() => {
    setTtsSpeed((prev) => {
      const idx = TTS_SPEEDS.indexOf(prev as (typeof TTS_SPEEDS)[number]);
      const next = TTS_SPEEDS[(idx + 1) % TTS_SPEEDS.length];
      if (audioRef.current) audioRef.current.playbackRate = next;
      try {
        localStorage.setItem(
          scopedKey(STORAGE_TTS_SPEED_KEY, userEmailRef.current),
          String(next)
        );
      } catch {
        // Ignore
      }
      return next;
    });
  }, []);

  const hasMessages = Boolean(
    activeConversation && activeConversation.messages.length > 0
  );
  const activeThreadTitle = activeConversation?.title;
  const headerTitle =
    typeof activeThreadTitle === "string" && activeThreadTitle.trim()
      ? activeThreadTitle.trim()
      : "Cortex";

  const quickFallbackModels = useMemo(() => {
    const availSet = new Set(availableModels);
    return FALLBACK_MODEL_IDS.filter(
      (m) => m.id !== settings.model && (availSet.size === 0 || availSet.has(m.id))
    ).slice(0, 3);
  }, [availableModels, settings.model]);

  const lightboxSafe = Boolean(lightbox && isSafeLocalImageUrl(lightbox.src));
  const lightboxFilename = lightbox ? makeLightboxFilename(lightbox.name) : "";
  const lightboxDownloadHref =
    lightbox && lightboxSafe
      ? buildImageDownloadUrl(lightbox.src, lightboxFilename)
      : "";

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-[var(--bg-page)] text-[var(--ink-primary)]">
      {/* Minimal Single-View Chat Header */}
      <header className="cortex-app-header grid h-14 shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-[var(--border-hairline)] bg-[var(--bg-page)] px-3.5 sm:px-5">
        <div className="justify-self-start">
          <button
            type="button"
            onClick={handleOpenSidebar}
            aria-label={t("header.openSidebar")}
            title={t("header.sidebar")}
            className="pressable inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
          >
            <Menu className="h-[19px] w-[19px]" strokeWidth={1.6} aria-hidden="true" />
          </button>
        </div>

        <span
          className="cortex-header-title justify-self-center text-[16.5px] font-medium tracking-[-0.02em] text-[var(--ink-primary)] select-none"
          title={headerTitle}
        >
          {headerTitle}
        </span>

        <div className="justify-self-end">
          <button
            type="button"
            onClick={handleNewChat}
            aria-label={t("header.newChat")}
            title={t("header.newChat")}
            className="pressable inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--ink-muted)] transition-colors hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
          >
            <SquarePen className="h-[18px] w-[18px]" strokeWidth={1.65} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Main Single-Column Stream / Empty State */}
      <main
        ref={scrollRef}
        onScroll={handleScroll}
        className="editorial-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        {!hasMessages ? (
          <div className="flex min-h-full w-full flex-col">
            <MemoWelcomeScreen onSelectPrompt={handleSelectStarterPrompt} />
          </div>
        ) : (
          <MessageStream
            messages={activeConversation!.messages}
            isStreaming={isStreaming}
            streamingMsgId={streamingMsgId}
            streamingStatusNote={streamingStatusNote}
            speakingMsgId={speakingMsgId}
            speechLoadingId={speechLoadingId}
            quickFallbackModels={quickFallbackModels}
            onSpeak={handleSpeak}
            onRetry={handleRetry}
            onAskAsText={handleAskAsText}
            onEditGeneratedImage={handleEditGeneratedImage}
            onRegenerateImageWithOptions={regenerateImageMessage}
            onEditUserMessage={handleEditUserMessage}
            onPreviewImage={handlePreviewImage}
            onNotify={notify}
          />
        )}
      </main>

      {/* Scroll-to-bottom button & quiet toast */}
      <div className="pointer-events-none relative mx-auto w-full max-w-[740px]">
        {showScrollBottom && hasMessages && (
          <button
            type="button"
            onClick={() => {
              stickToBottomRef.current = true;
              scrollToBottom("smooth");
            }}
            aria-label={t("message.scrollToLatest")}
            className="cortex-msg-enter pointer-events-auto absolute right-4 bottom-3 z-20 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--ink-secondary)] shadow-lg transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)]"
          >
            <ArrowDown className="h-4 w-4" strokeWidth={1.8} />
          </button>
        )}

        {toast && (
          <div
            role="status"
            className="cortex-msg-enter pointer-events-auto absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-bubble)] px-3.5 py-1.5 text-[12px] font-medium whitespace-nowrap text-[var(--ink-secondary)] shadow-xl"
          >
            {toast}
          </div>
        )}
      </div>

      {/* Floating Read-Aloud Mini-Player */}
      {(speakingMsgId || speechLoadingId) && (
        <div className="mx-auto mb-1.5 flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-1 text-xs text-[var(--ink-secondary)] shadow-lg">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--ink-primary)]" />
          <span className="text-[11px]">
            {speechLoadingId
              ? t("audio.preparing")
              : t("audio.readingProgress", {
                  current: fmt.number(speechProgress.idx),
                  total: fmt.number(speechProgress.total),
                })}
          </span>
          {speakingMsgId && (
            <button
              type="button"
              onClick={toggleSpeechPause}
              className="cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-page)] px-2 py-0.5 text-[11px] text-[var(--ink-primary)] hover:bg-[var(--bg-bubble)]"
            >
              {speechPaused ? t("audio.resume") : t("audio.pause")}
            </button>
          )}
          <button
            type="button"
            onClick={cycleTtsSpeed}
            className="cursor-pointer rounded-full px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-muted)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
          >
            {ttsSpeed}×
          </button>
          <button
            type="button"
            onClick={stopSpeech}
            aria-label={t("audio.stopAria")}
            className="cursor-pointer rounded-full px-1.5 py-0.5 text-[var(--ink-muted)] hover:bg-[var(--bg-bubble)] hover:text-[var(--ink-primary)]"
          >
            ×
          </button>
        </div>
      )}

      {/* Precision Anchored Unified Bottom Composer — layout-contained & uncontrolled */}
      <footer className="cortex-composer-shell shrink-0 bg-[var(--bg-page)] px-3.5 pt-1.5 pb-[max(0.85rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-5">
        <div className="mx-auto w-full max-w-[740px]">
          <AskQuestionsCard
            batch={
              pendingQuestions && pendingQuestions.convId === activeId
                ? pendingQuestions
                : null
            }
            onComplete={handleCompleteQuestions}
            onClose={handleDismissQuestions}
          />
          <div className="mb-1 flex justify-end px-1">
            <button
              type="button"
              onClick={() => {
                if (creditStatus === "error") {
                  void refreshCredits();
                } else if (creditBalance?.isGuest && creditBalance.available <= 0) {
                  setSignInOpen(true);
                }
              }}
              disabled={creditStatus === "loading"}
              aria-label={
                creditStatus === "ready" && creditBalance
                  ? `${fmt.number(creditBalance.available, { maximumFractionDigits: 3 })} ${t("credits.balanceLabel")}`
                  : t(creditStatus === "error" ? "credits.unavailable" : "credits.loading")
              }
              title={t("credits.rateInfo")}
              className="inline-flex h-7 items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[10.5px] font-medium tabular-nums text-[var(--ink-muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--ink-primary)] disabled:cursor-wait disabled:opacity-70"
            >
              <Coins className="h-3 w-3" strokeWidth={1.7} aria-hidden="true" />
              {creditStatus === "ready" && creditBalance ? (
                <>
                  <span>{fmt.number(creditBalance.available, { maximumFractionDigits: 3 })}</span>
                  <span>{t("credits.balanceLabel")}</span>
                  {creditBalance.isGuest && <span className="opacity-70">· {t("credits.guestLabel")}</span>}
                </>
              ) : (
                <span>{t(creditStatus === "error" ? "credits.unavailable" : "credits.loading")}</span>
              )}
            </button>
          </div>
          <PromptComposer
            ref={composerRef}
            draftKey={draftKey}
            reasoningEffort={settings.reasoningEffort}
            onReasoningEffortChange={handleReasoningEffortChange}
            selectedModel={settings.model}
            modelLabel={modelLabel}
            availableModels={availableModels}
            onSelectModel={handleSelectModel}
            imageGenEnabled={imageGenEnabled}
            isStreaming={isStreaming}
            isSendDisabled={creditStatus !== "ready"}
            onSubmit={handleComposerSubmit}
            onStop={handleStop}
            onOpenSettings={handleOpenSettings}
            onNotify={notify}
            placeholder={t("composer.placeholder")}
            autoFocus={!hasMessages}
          />
        </div>
      </footer>

      {/* Slide-over History Sidebar */}
      <Sidebar
        open={sidebarOpen}
        onClose={handleCloseSidebar}
        conversations={conversations}
        activeId={activeId}
        onSelect={handleSelectConversation}
        onNewChat={handleNewChat}
        onRename={handleRenameConversation}
        onDelete={handleDeleteConversation}
        onOpenSettings={handleOpenSettings}
        onOpenProfile={handleOpenProfile}
        profileAvatarUrl={userProfile.avatarUrl}
        profileDisplayName={userProfile.nickname || userProfile.fullName}
        onOpenSignIn={handleOpenSignIn}
        guestChatCount={guestChatCount}
        onImportGuestChats={handleImportGuestChats}
      />

      {/* Minimal Monochrome Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        initialView={settingsInitialView}
        onClose={handleCloseSettings}
        settings={settings}
        userProfile={userProfile}
        onSaveProfile={handleSaveProfile}
        onDeleteAccount={handleDeleteAccount}
        onNotify={notify}
        availableModels={availableModels}
        isRefreshingModels={isRefreshingModels}
        onRefreshModels={handleRefreshModels}
        onUpdateSettings={handleUpdateSettings}
        onClearConversations={handleClearAll}
        conversationCount={conversations.length}
      />

      {/* Google OAuth Sign-In Modal */}
      <SignInModal open={signInOpen} onClose={handleCloseSignIn} />

      {/* Fullscreen image lightbox */}
      {lightbox && lightboxSafe && (
        <div
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/92 p-4"
          onClick={() => setLightbox(null)}
        >
          <div className="absolute top-4 right-4 z-10 flex items-center gap-2">
            {lightboxDownloadHref && (
              <a
                href={lightboxDownloadHref}
                download={lightboxFilename}
                onClick={(e) => e.stopPropagation()}
                aria-label={t("message.downloadImage")}
                title={t("common.download")}
                className="pressable inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#222226] bg-[#121214]/95 text-[#FAFAFA] transition-colors hover:bg-[#1A1A1E]"
              >
                <Download className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </a>
            )}
            <button
              type="button"
              onClick={() => setLightbox(null)}
              aria-label={t("lightbox.closePreview")}
              title={t("common.close")}
              className="pressable inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-[#222226] bg-[#121214]/95 text-[#FAFAFA] transition-colors hover:bg-[#1A1A1E]"
            >
              <X className="h-[18px] w-[18px]" strokeWidth={1.85} />
            </button>
          </div>
            <img
              src={lightbox.src}
              alt={lightbox.name}
              onClick={(e) => e.stopPropagation()}
              className="max-h-[88vh] max-w-[92vw] rounded-2xl object-contain shadow-2xl"
            />
        </div>
      )}
    </div>
  );
}

export default Workspace;
