import {
  DEFAULT_CORTEX_MODEL,
  PREFERRED_VISION_MODEL,
  VISION_FALLBACK_CHAIN,
  getModelDisplayLabel,
  getModelMaxOutputTokens,
  isCortexMaxModel,
  isOpenRouterModel,
  isOrcaRouterModel,
  isVisionCapableModel,
  resolveProvider,
  resolveUpstreamModelId,
  selectMaxCandidates,
  toPublicModelId,
} from "@/lib/model-catalog";

export interface ContentPartText {
  type: "text";
  text: string;
}

export interface ContentPartImageUrl {
  type: "image_url";
  image_url: {
    url: string;
    detail?: "auto" | "low" | "high";
  };
}

export type MessageContentPart = ContentPartText | ContentPartImageUrl | Record<string, unknown>;

export interface UpstreamMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | MessageContentPart[] | null;
  reasoning_content?: string;
  tool_calls?: UpstreamToolCall[];
  tool_call_id?: string;
  name?: string;
  images?: Array<string | { url?: string; dataUrl?: string; name?: string }>;
  attachments?: Array<{
    name?: string;
    type?: string;
    mimeType?: string;
    content?: string;
    dataUrl?: string;
    url?: string;
  }>;
}

export interface UpstreamToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface UpstreamUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface UpstreamCallbacks {
  onContentDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
  onResetTurn?: () => void;
  onStatus?: (note: string, meta?: { model?: string; retryCount?: number }) => void;
  onModelResolved?: (effectiveModel: string, note?: string) => void;
}

export interface RunUpstreamOptions {
  model: string;
  messages: UpstreamMessage[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: "low" | "medium" | "high" | "max" | string;
  tools?: unknown[];
  toolChoice?: unknown;
  signal?: AbortSignal;
  deadlineMs?: number;
  referer?: string;
  callbacks?: UpstreamCallbacks;
}

export interface UpstreamTurnResult {
  content: string;
  reasoning: string;
  toolCalls: UpstreamToolCall[];
  usage: UpstreamUsage | null;
  finishReason: string | null;
  model: string;
  requestedModel: string;
  routedToVision: boolean;
  retryCount: number;
  thinkingDurationMs: number;
  statusNote: string | null;
}

// Module-level cooldown maps for API key pools (survive warm lambda invocations)
const openRouterKeyCooldownUntil = new Map<number, number>();
const orcaRouterKeyCooldownUntil = new Map<number, number>();
// Module-level cache when direct gateway rejects /v1/status/{id} with 404
let directStatusEndpointUnsupported = false;

interface KeySlot {
  slot: number;
  key: string;
}

function dedupeKeySlots(raw: KeySlot[]): KeySlot[] {
  const seen = new Set<string>();
  const unique: KeySlot[] = [];
  for (const item of raw) {
    if (item.key && !seen.has(item.key)) {
      seen.add(item.key);
      unique.push(item);
    }
  }
  return unique;
}

function orderKeySlots(slots: KeySlot[], cooldownMap: Map<number, number>): KeySlot[] {
  const now = Date.now();
  const ready: KeySlot[] = [];
  const cooling: Array<{ slot: KeySlot; until: number }> = [];

  for (const s of slots) {
    const until = cooldownMap.get(s.slot) || 0;
    if (until <= now) {
      ready.push(s);
    } else {
      cooling.push({ slot: s, until });
    }
  }

  cooling.sort((a, b) => a.until - b.until);
  return [...ready, ...cooling.map((c) => c.slot)];
}

function getOpenRouterKeySlots(): KeySlot[] {
  return dedupeKeySlots([
    { slot: 1, key: (process.env.OPENROUTER_API_KEY_1 || "").trim() },
    { slot: 2, key: (process.env.OPENROUTER_API_KEY_2 || "").trim() },
    { slot: 3, key: (process.env.OPENROUTER_API_KEY_3 || "").trim() },
    { slot: 4, key: (process.env.OPENROUTER_API_KEY || "").trim() },
  ]);
}

function getOrcaRouterKeySlots(): KeySlot[] {
  return dedupeKeySlots([
    { slot: 1, key: (process.env.ORCAROUTER_API_KEY || "").trim() },
    { slot: 2, key: (process.env.ORCAROUTER_API_KEY_1 || "").trim() },
    { slot: 3, key: (process.env.ORCAROUTER_API_KEY_2 || "").trim() },
    { slot: 4, key: (process.env.ORCAROUTER_API_KEY_3 || "").trim() },
  ]);
}

function markKeyCooldown(cooldownMap: Map<number, number>, slot: number, ms: number): void {
  const until = Date.now() + Math.max(5000, ms);
  const existing = cooldownMap.get(slot) || 0;
  if (until > existing) {
    cooldownMap.set(slot, until);
  }
}

export function sanitizeVendorError(
  raw: string,
  fallback = "The model service returned an error. Please try again."
): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;
  let clean = trimmed
    .replace(/sk-or-v1-[a-zA-Z0-9_-]+/gi, "[redacted]")
    .replace(/sk-orca-[a-zA-Z0-9_-]+/gi, "[redacted]")
    .replace(/nvapi-[a-zA-Z0-9_-]+/gi, "[redacted]")
    .replace(/Bearer\s+[a-zA-Z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/\bNVIDIA\s*NIM\b/gi, "model gateway")
    .replace(/\bNVIDIA\b/gi, "upstream")
    .replace(/\bintegrate\.api\.nvidia\.com\b/gi, "upstream gateway")
    .replace(/\bapi\.orcarouter\.ai\b/gi, "model gateway")
    .replace(/\bopenrouter\.ai\b/gi, "model gateway")
    .replace(/\bfree-models-per-(day|min)\b/gi, "rate-limit-$1")
    .replace(/(:free|-free)\b/gi, "")
    .replace(/\bnvcf[-_a-z0-9]*/gi, "request-id");
  if (clean.length > 360) {
    clean = clean.slice(0, 357) + "…";
  }
  return clean;
}

function extractImageUrlFromPart(part: unknown): string | null {
  if (!part || typeof part !== "object") return null;
  const p = part as Record<string, unknown>;
  if (p.type === "image_url") {
    const iu = p.image_url;
    if (typeof iu === "string" && iu.trim()) return iu.trim();
    if (iu && typeof iu === "object" && typeof (iu as Record<string, unknown>).url === "string") {
      const u = ((iu as Record<string, unknown>).url as string).trim();
      return u || null;
    }
  }
  if ((p.type === "input_image" || p.type === "image") && typeof p.image_url === "string" && p.image_url.trim()) {
    return p.image_url.trim();
  }
  if ((p.type === "input_image" || p.type === "image") && typeof p.url === "string" && p.url.trim()) {
    return p.url.trim();
  }
  return null;
}

function extractLatestUserPromptText(messages: UpstreamMessage[]): { latestText: string; totalChars: number } {
  let latestText = "";
  let totalChars = 0;

  for (const msg of messages) {
    if (!msg) continue;
    let chunk = "";
    if (typeof msg.content === "string") {
      chunk = msg.content;
    } else if (Array.isArray(msg.content)) {
      chunk = msg.content
        .filter((p) => p && typeof p === "object" && (p as Record<string, unknown>).type === "text")
        .map((p) => String((p as Record<string, unknown>).text || ""))
        .join("\n");
    }
    totalChars += chunk.length;
    if (msg.role === "user" && chunk.trim()) {
      latestText = chunk;
    }
  }

  return { latestText, totalChars };
}

export function normalizeMessagesAndDetectImages(
  messages: UpstreamMessage[],
  systemPrompt?: string,
  options?: { replayReasoningContent?: boolean }
): { normalized: Array<Record<string, unknown>>; hasImages: boolean } {
  let hasImages = false;
  const normalized: Array<Record<string, unknown>> = [];

  const hasSystem = messages.some((m) => m.role === "system");
  if (systemPrompt && systemPrompt.trim() && !hasSystem) {
    normalized.push({ role: "system", content: systemPrompt.trim() });
  }

  for (const msg of messages) {
    if (!msg || !msg.role) continue;

    if (msg.role === "user") {
      const parts: MessageContentPart[] = [];
      let msgHasImg = false;

      if (typeof msg.content === "string") {
        if (msg.content.length > 0) {
          parts.push({ type: "text", text: msg.content });
        }
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          if (!p || typeof p !== "object") continue;
          const imgUrl = extractImageUrlFromPart(p);
          if (imgUrl) {
            msgHasImg = true;
            hasImages = true;
            parts.push({ type: "image_url", image_url: { url: imgUrl } });
          } else if (
            (p as Record<string, unknown>).type === "text" &&
            typeof (p as Record<string, unknown>).text === "string"
          ) {
            parts.push({ type: "text", text: (p as Record<string, unknown>).text as string });
          } else {
            parts.push(p as MessageContentPart);
          }
        }
      }

      if (Array.isArray(msg.images)) {
        for (const img of msg.images) {
          const url = typeof img === "string" ? img.trim() : (img?.dataUrl || img?.url || "").trim();
          if (url && (url.startsWith("data:image/") || url.startsWith("https://") || url.startsWith("http://"))) {
            msgHasImg = true;
            hasImages = true;
            parts.push({ type: "image_url", image_url: { url } });
          }
        }
      }

      if (Array.isArray(msg.attachments)) {
        for (const att of msg.attachments) {
          if (!att) continue;
          const mime = (att.mimeType || att.type || "").toLowerCase();
          const url = (att.dataUrl || att.url || "").trim();
          if (url && (mime.startsWith("image/") || url.startsWith("data:image/"))) {
            msgHasImg = true;
            hasImages = true;
            parts.push({ type: "image_url", image_url: { url } });
          }
        }
      }

      if (msgHasImg) {
        const hasTextPart = parts.some((p) => (p as Record<string, unknown>).type === "text");
        if (!hasTextPart) {
          parts.unshift({ type: "text", text: "Please examine the attached image(s)." });
        }
        normalized.push({ role: "user", content: parts });
      } else {
        const text =
          typeof msg.content === "string"
            ? msg.content
            : parts
                .filter((p) => (p as Record<string, unknown>).type === "text")
                .map((p) => String((p as Record<string, unknown>).text || ""))
                .join("\n");
        normalized.push({ role: "user", content: text });
      }
      continue;
    }

    if (msg.role === "assistant") {
      const out: Record<string, unknown> = {
        role: "assistant",
        content: typeof msg.content === "string" ? msg.content : msg.content ?? "",
      };
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        out.tool_calls = msg.tool_calls;
      }
      if (
        options?.replayReasoningContent &&
        typeof msg.reasoning_content === "string" &&
        msg.reasoning_content.trim()
      ) {
        out.reasoning_content = msg.reasoning_content;
      }
      normalized.push(out);
      continue;
    }

    if (msg.role === "tool") {
      normalized.push({
        role: "tool",
        tool_call_id: msg.tool_call_id || "call_0",
        ...(msg.name ? { name: msg.name } : {}),
        content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
      });
      continue;
    }

    normalized.push({
      role: "system",
      content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
    });
  }

  return { normalized, hasImages };
}

function isKimiK31(modelId: string): boolean {
  return (modelId || "").toLowerCase().includes("kimi-k3.1");
}

function isKeyRotationError(
  status: number,
  bodyText: string
): { shouldRotate: boolean; cooldownMs: number; reason: string } {
  const lower = (bodyText || "").toLowerCase();
  if (status === 429) {
    const isDaily =
      lower.includes("per-day") || lower.includes("daily") || lower.includes("quota") || lower.includes("credit");
    return {
      shouldRotate: true,
      cooldownMs: isDaily ? 10 * 60_000 : 65_000,
      reason: isDaily ? "daily quota reached" : "rate limit reached",
    };
  }
  if (status === 402) {
    return { shouldRotate: true, cooldownMs: 15 * 60_000, reason: "quota exhausted" };
  }
  if (status === 401 || status === 403) {
    return { shouldRotate: true, cooldownMs: 10 * 60_000, reason: "authorization rejected" };
  }
  if (
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("free-models-per-day") ||
    lower.includes("free-models-per-min") ||
    lower.includes("too many requests") ||
    lower.includes("limit exceeded") ||
    lower.includes("quota exceeded") ||
    lower.includes("insufficient credits")
  ) {
    return { shouldRotate: true, cooldownMs: 90_000, reason: "rate limit reached" };
  }
  return { shouldRotate: false, cooldownMs: 0, reason: "" };
}

function parseRetryAfterMs(res: Response): number | null {
  const header = res.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 20_000);
  }
  const dateMs = Date.parse(header);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 20_000);
  }
  return null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function buildRequestBody(params: {
  upstreamModel: string;
  messages: Array<Record<string, unknown>>;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  tools?: unknown[];
  toolChoice?: unknown;
  stream: boolean;
  provider: "orcarouter" | "openrouter" | "direct";
  stripped?: boolean;
}): Record<string, unknown> {
  const {
    upstreamModel,
    messages,
    temperature,
    maxTokens,
    reasoningEffort,
    tools,
    toolChoice,
    stream,
    provider,
    stripped,
  } = params;

  const kimi = isKimiK31(upstreamModel);
  const modelCap = getModelMaxOutputTokens(upstreamModel);
  let resolvedMax = typeof maxTokens === "number" && maxTokens > 0 ? Math.floor(maxTokens) : 16384;

  if (kimi) {
    resolvedMax = Math.min(32768, Math.max(16384, resolvedMax));
  }
  if (modelCap && resolvedMax > modelCap) {
    resolvedMax = modelCap;
  }

  const body: Record<string, unknown> = {
    model: upstreamModel,
    messages,
    stream,
    max_tokens: resolvedMax,
  };

  if (stream && !stripped && provider !== "orcarouter") {
    body.stream_options = { include_usage: true };
  }

  if (kimi) {
    if (!stripped) {
      const eff = (reasoningEffort || "").toLowerCase();
      if (eff === "low" || eff === "high" || eff === "max") {
        body.reasoning_effort = eff;
      }
    }
  } else if (!stripped) {
    if (typeof temperature === "number" && Number.isFinite(temperature)) {
      body.temperature = Math.min(2, Math.max(0, temperature));
    }
    if (provider === "openrouter") {
      const eff = (reasoningEffort || "").toLowerCase();
      if (eff === "low" || eff === "medium" || eff === "high") {
        if (upstreamModel !== "openrouter/free" && upstreamModel !== "baidu/ernie-5.5-flash-preview:free") {
          body.reasoning = { effort: eff };
        }
      }
    }
  }

  if (Array.isArray(tools) && tools.length > 0 && !stripped) {
    body.tools = tools;
    if (toolChoice !== undefined && !(kimi && toolChoice === "auto")) {
      body.tool_choice = toolChoice;
    }
  }

  return body;
}

interface ParsedStreamOutcome {
  content: string;
  reasoning: string;
  toolCalls: UpstreamToolCall[];
  usage: UpstreamUsage | null;
  finishReason: string | null;
  resolvedModel: string | null;
  streamError: string | null;
  thinkingDurationMs: number;
}

async function consumeChatResponse(
  res: Response,
  callbacks?: UpstreamCallbacks,
  signal?: AbortSignal
): Promise<ParsedStreamOutcome> {
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  let content = "";
  let reasoning = "";
  let usage: UpstreamUsage | null = null;
  let finishReason: string | null = null;
  let resolvedModel: string | null = null;
  let streamError: string | null = null;
  let thinkingStartMs: number | null = null;
  let thinkingEndMs: number | null = null;

  const tcMap = new Map<number, { id: string; name: string; arguments: string }>();

  const handleDeltaObj = (parsed: Record<string, unknown>) => {
    if (typeof parsed.model === "string" && parsed.model.trim() && !resolvedModel) {
      resolvedModel = parsed.model.trim();
    }

    if (parsed.error && typeof parsed.error === "object") {
      const errObj = parsed.error as Record<string, unknown>;
      streamError = String(errObj.message || errObj.code || "Upstream stream error");
      return;
    }

    const u = parsed.usage as Record<string, unknown> | undefined;
    if (u && typeof u === "object") {
      const promptTokens = Number(u.prompt_tokens ?? 0) || 0;
      const completionTokens = Number(u.completion_tokens ?? 0) || 0;
      const totalTokens =
        Number(u.total_tokens ?? promptTokens + completionTokens) || promptTokens + completionTokens;
      usage = { promptTokens, completionTokens, totalTokens };
    }

    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    if (!Array.isArray(choices) || choices.length === 0) return;

    const c0 = choices[0];
    if (typeof c0.finish_reason === "string" && c0.finish_reason) {
      finishReason = c0.finish_reason;
    }

    const delta = (c0.delta || c0.message) as Record<string, unknown> | undefined;
    if (!delta || typeof delta !== "object") return;

    const rChunk =
      typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
        ? delta.reasoning
        : "";
    if (rChunk) {
      if (thinkingStartMs === null) thinkingStartMs = Date.now();
      thinkingEndMs = Date.now();
      reasoning += rChunk;
      callbacks?.onReasoningDelta?.(rChunk);
    }

    if (!rChunk && Array.isArray(delta.reasoning_details)) {
      for (const rd of delta.reasoning_details as Array<Record<string, unknown>>) {
        const rdText =
          typeof rd?.text === "string" ? rd.text : typeof rd?.summary === "string" ? rd.summary : "";
        if (rdText) {
          if (thinkingStartMs === null) thinkingStartMs = Date.now();
          thinkingEndMs = Date.now();
          reasoning += rdText;
          callbacks?.onReasoningDelta?.(rdText);
        }
      }
    }

    if (typeof delta.content === "string" && delta.content.length > 0) {
      if (thinkingStartMs !== null && thinkingEndMs === null) {
        thinkingEndMs = Date.now();
      }
      content += delta.content;
      callbacks?.onContentDelta?.(delta.content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (let i = 0; i < delta.tool_calls.length; i++) {
        const rawTc = delta.tool_calls[i] as Record<string, unknown>;
        const idx = typeof rawTc.index === "number" ? rawTc.index : i;
        const entry = tcMap.get(idx) || {
          id: typeof rawTc.id === "string" && rawTc.id ? rawTc.id : `call_${idx}_${Date.now()}`,
          name: "",
          arguments: "",
        };
        if (typeof rawTc.id === "string" && rawTc.id) entry.id = rawTc.id;
        const fn = rawTc.function as Record<string, unknown> | undefined;
        if (fn && typeof fn === "object") {
          if (typeof fn.name === "string" && fn.name) entry.name += fn.name;
          if (typeof fn.arguments === "string" && fn.arguments) entry.arguments += fn.arguments;
        }
        tcMap.set(idx, entry);
      }
    }
  };

  if (contentType.includes("application/json")) {
    const json = (await res.json()) as Record<string, unknown>;
    handleDeltaObj(json);
  } else if (res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const POST_FINISH_IDLE_MS = 800;
    const STREAM_IDLE_TIMEOUT_MS = 90_000;
    let buffer = "";
    let sawDone = false;
    let timedOutAfterFinish = false;

    const readNextChunk = async (): Promise<
      ReadableStreamReadResult<Uint8Array> | "post_finish_timeout"
    > => {
      const readPromise = reader.read();
      if (!finishReason) {
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        let idled = false;
        try {
          return await Promise.race([
            readPromise,
            new Promise<never>((_, reject) => {
              idleTimer = setTimeout(() => {
                idled = true;
                reject(new Error('The model stopped responding. Please retry or switch to max.'));
              }, STREAM_IDLE_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (idleTimer !== null) clearTimeout(idleTimer);
          if (idled) void reader.cancel().catch(() => {});
        }
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        return await Promise.race([
          readPromise,
          new Promise<"post_finish_timeout">((resolve) => {
            timer = setTimeout(() => resolve("post_finish_timeout"), POST_FINISH_IDLE_MS);
          }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    };

    try {
      while (!sawDone) {
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const next = await readNextChunk();
        if (next === "post_finish_timeout") {
          timedOutAfterFinish = true;
          break;
        }
        const { done, value } = next;
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(":")) continue;
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload) continue;
          if (payload === "[DONE]") {
            sawDone = true;
            break;
          }
          try {
            const parsed = JSON.parse(payload) as Record<string, unknown>;
            handleDeltaObj(parsed);
          } catch {
            // Ignore malformed partial SSE frames
          }
        }
      }
      if (!sawDone && buffer.trim().startsWith("data:")) {
        const payload = buffer.trim().slice(5).trim();
        if (payload && payload !== "[DONE]") {
          try {
            handleDeltaObj(JSON.parse(payload) as Record<string, unknown>);
          } catch {
            // Ignore trailing incomplete frame
          }
        }
      }
    } finally {
      if (sawDone || timedOutAfterFinish) {
        void reader.cancel().catch(() => {});
      }
      reader.releaseLock();
    }
  }

  const toolCalls: UpstreamToolCall[] = Array.from(tcMap.entries())
    .sort((a, b) => a[0] - b[0])
    .filter(([, v]) => v.name.trim().length > 0)
    .map(([, v]) => ({
      id: v.id,
      type: "function",
      function: {
        name: v.name.trim(),
        arguments: v.arguments || "{}",
      },
    }));

  const thinkingDurationMs =
    thinkingStartMs !== null ? Math.max(0, (thinkingEndMs ?? Date.now()) - thinkingStartMs) : 0;

  return {
    content,
    reasoning,
    toolCalls,
    usage,
    finishReason,
    resolvedModel,
    streamError,
    thinkingDurationMs,
  };
}

class UpstreamHttpError extends Error {
  status: number;
  code: string;
  bodyText: string;
  constructor(message: string, status: number, code: string, bodyText = "") {
    super(message);
    this.status = status;
    this.code = code;
    this.bodyText = bodyText;
  }
}

async function callPooledGatewayModel(params: {
  provider: "openrouter" | "orcarouter";
  publicModel: string;
  upstreamModel: string;
  baseUrl: string;
  keySlots: KeySlot[];
  cooldownMap: Map<number, number>;
  extraHeaders?: Record<string, string>;
  messages: Array<Record<string, unknown>>;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  tools?: unknown[];
  toolChoice?: unknown;
  signal?: AbortSignal;
  deadlineMs: number;
  callbacks?: UpstreamCallbacks;
}): Promise<{ outcome: ParsedStreamOutcome; retryCount: number; statusNote: string | null }> {
  const orderedSlots = orderKeySlots(params.keySlots, params.cooldownMap);
  if (orderedSlots.length === 0) {
    throw new UpstreamHttpError(
      "Model gateway credentials are not configured on the server.",
      500,
      "MISSING_GATEWAY_KEY"
    );
  }

  let retryCount = 0;
  let lastError: UpstreamHttpError | null = null;
  let lastStatusNote: string | null = null;
  const endpoint = params.baseUrl.endsWith("/chat/completions")
    ? params.baseUrl
    : `${params.baseUrl.replace(/\/+$/, "")}/chat/completions`;

  for (let i = 0; i < orderedSlots.length; i++) {
    const slot = orderedSlots[i];
    if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (Date.now() >= params.deadlineMs) break;

    if (i > 0) {
      const note = `Retrying via backup channel…`;
      lastStatusNote = note;
      params.callbacks?.onStatus?.(note, { model: params.publicModel, retryCount });
    }

    for (let strippedPass = 0; strippedPass < 2; strippedPass++) {
      const stripped = strippedPass === 1;
      const body = buildRequestBody({
        upstreamModel: params.upstreamModel,
        messages: params.messages,
        temperature: params.temperature,
        maxTokens: params.maxTokens,
        reasoningEffort: params.reasoningEffort,
        tools: params.tools,
        toolChoice: params.toolChoice,
        stream: true,
        provider: params.provider,
        stripped,
      });

      const perReqCtrl = new AbortController();
      const remaining = Math.max(8_000, params.deadlineMs - Date.now());
      const reqTimer = setTimeout(() => perReqCtrl.abort(), Math.min(remaining, 180_000));
      const onParentAbort = () => perReqCtrl.abort();
      params.signal?.addEventListener("abort", onParentAbort, { once: true });

      let res: Response;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream, application/json",
            Authorization: `Bearer ${slot.key}`,
            ...(params.extraHeaders || {}),
          },
          body: JSON.stringify(body),
          signal: perReqCtrl.signal,
        });
      } catch (err) {
        clearTimeout(reqTimer);
        params.signal?.removeEventListener("abort", onParentAbort);
        if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        retryCount++;
        lastError = new UpstreamHttpError(
          sanitizeVendorError(err instanceof Error ? err.message : "Network error connecting to model gateway."),
          503,
          "UPSTREAM_NETWORK"
        );
        break;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        clearTimeout(reqTimer);
        params.signal?.removeEventListener("abort", onParentAbort);

        let parsedMsg = text;
        try {
          const j = JSON.parse(text) as { error?: { message?: string; metadata?: { raw?: string } } };
          parsedMsg = j?.error?.metadata?.raw || j?.error?.message || text;
        } catch {
          // keep raw text
        }

        const rot = isKeyRotationError(res.status, parsedMsg || text);
        if (rot.shouldRotate) {
          const ra = parseRetryAfterMs(res);
          markKeyCooldown(params.cooldownMap, slot.slot, ra ?? rot.cooldownMs);
          retryCount++;
          lastError = new UpstreamHttpError(
            sanitizeVendorError(parsedMsg, `Model gateway ${rot.reason}.`),
            res.status,
            res.status === 429 ? "RATE_LIMITED" : "KEY_LIMIT",
            text
          );
          if (i + 1 < orderedSlots.length) {
            const note = `Switching capacity route…`;
            lastStatusNote = note;
            params.callbacks?.onStatus?.(note, { model: params.publicModel, retryCount });
          }
          break;
        }

        if ((res.status === 400 || res.status === 422) && !stripped) {
          retryCount++;
          continue;
        }

        if (res.status === 502 || res.status === 503 || res.status === 504) {
          retryCount++;
          lastError = new UpstreamHttpError(
            sanitizeVendorError(parsedMsg, "Model is temporarily overloaded. Please try again."),
            res.status,
            "UPSTREAM_OVERLOADED",
            text
          );
          if (i + 1 < orderedSlots.length && Date.now() + 2000 < params.deadlineMs) {
            await sleep(900 + Math.floor(Math.random() * 500), params.signal);
            break;
          }
          throw lastError;
        }

        throw new UpstreamHttpError(
          sanitizeVendorError(parsedMsg, `Upstream returned HTTP ${res.status}.`),
          res.status,
          res.status === 404 ? "MODEL_UNAVAILABLE" : "UPSTREAM_ERROR",
          text
        );
      }

      try {
        const outcome = await consumeChatResponse(res, params.callbacks, perReqCtrl.signal);
        clearTimeout(reqTimer);
        params.signal?.removeEventListener("abort", onParentAbort);

        if (outcome.streamError && !outcome.content && !outcome.reasoning && outcome.toolCalls.length === 0) {
          const rot = isKeyRotationError(429, outcome.streamError);
          if (rot.shouldRotate && i + 1 < orderedSlots.length) {
            markKeyCooldown(params.cooldownMap, slot.slot, rot.cooldownMs);
            retryCount++;
            lastError = new UpstreamHttpError(sanitizeVendorError(outcome.streamError), 429, "RATE_LIMITED");
            const note = `Switching capacity route…`;
            lastStatusNote = note;
            params.callbacks?.onStatus?.(note, { model: params.publicModel, retryCount });
            break;
          }
          throw new UpstreamHttpError(sanitizeVendorError(outcome.streamError), 502, "STREAM_ERROR");
        }

        return { outcome, retryCount, statusNote: lastStatusNote };
      } catch (err) {
        clearTimeout(reqTimer);
        params.signal?.removeEventListener("abort", onParentAbort);
        if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        if (err instanceof UpstreamHttpError) throw err;
        retryCount++;
        lastError = new UpstreamHttpError(
          sanitizeVendorError(err instanceof Error ? err.message : "Stream interrupted."),
          502,
          "STREAM_INTERRUPTED"
        );
        break;
      }
    }
  }

  throw (
    lastError ||
    new UpstreamHttpError(
      "This model is temporarily at capacity. Try again shortly or switch to max.",
      429,
      "ALL_KEYS_LIMITED"
    )
  );
}

async function callDirectModel(params: {
  model: string;
  messages: Array<Record<string, unknown>>;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  tools?: unknown[];
  toolChoice?: unknown;
  signal?: AbortSignal;
  deadlineMs: number;
  callbacks?: UpstreamCallbacks;
}): Promise<{ outcome: ParsedStreamOutcome; retryCount: number; statusNote: string | null }> {
  const apiKey = (process.env.NVIDIA_API_KEY || "").trim();
  const baseUrl = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1").replace(/\/+$/, "");

  if (!apiKey) {
    throw new UpstreamHttpError("Direct model gateway key is not configured.", 500, "MISSING_API_KEY");
  }

  const maxAttempts = 6;
  let retryCount = 0;
  let stripped = false;
  let lastError: UpstreamHttpError | null = null;
  let lastStatusNote: string | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (Date.now() >= params.deadlineMs) break;

    const body = buildRequestBody({
      upstreamModel: params.model,
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      reasoningEffort: params.reasoningEffort,
      tools: params.tools,
      toolChoice: params.toolChoice,
      stream: true,
      provider: "direct",
      stripped,
    });

    const perReqCtrl = new AbortController();
    const remaining = Math.max(8_000, params.deadlineMs - Date.now());
    const reqTimer = setTimeout(() => perReqCtrl.abort(), Math.min(remaining, 180_000));
    const onParentAbort = () => perReqCtrl.abort();
    params.signal?.addEventListener("abort", onParentAbort, { once: true });

    let res: Response;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: perReqCtrl.signal,
      });
    } catch (err) {
      clearTimeout(reqTimer);
      params.signal?.removeEventListener("abort", onParentAbort);
      if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      retryCount++;
      lastError = new UpstreamHttpError(
        sanitizeVendorError(err instanceof Error ? err.message : "Network error."),
        503,
        "UPSTREAM_NETWORK"
      );
      const delay = Math.min(16_000, 1200 * Math.pow(1.8, attempt - 1)) + Math.floor(Math.random() * 500);
      if (attempt < maxAttempts && Date.now() + delay < params.deadlineMs) {
        lastStatusNote = `Connection interrupted — retrying (${attempt}/${maxAttempts - 1})…`;
        params.callbacks?.onStatus?.(lastStatusNote, { model: params.model, retryCount });
        await sleep(delay, params.signal);
        continue;
      }
      throw lastError;
    }

    if (res.status === 202) {
      const reqId = res.headers.get("nvcf-reqid") || res.headers.get("x-request-id");
      await res.text().catch(() => "");
      clearTimeout(reqTimer);
      params.signal?.removeEventListener("abort", onParentAbort);

      if (reqId && !directStatusEndpointUnsupported) {
        try {
          const probe = await fetch(`${baseUrl}/status/${encodeURIComponent(reqId)}`, {
            headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
            signal: params.signal,
          });
          if (probe.status === 404) {
            directStatusEndpointUnsupported = true;
          } else if (probe.ok) {
            const outcome = await consumeChatResponse(probe, params.callbacks, params.signal);
            return { outcome, retryCount, statusNote: lastStatusNote };
          }
        } catch {
          directStatusEndpointUnsupported = true;
        }
      }

      retryCount++;
      const delay = Math.min(16_000, 1500 * Math.pow(1.7, attempt - 1)) + Math.floor(Math.random() * 600);
      lastStatusNote = `Model queued — retrying (${attempt}/${maxAttempts - 1})…`;
      params.callbacks?.onStatus?.(lastStatusNote, { model: params.model, retryCount });
      if (attempt < maxAttempts && Date.now() + delay < params.deadlineMs) {
        await sleep(delay, params.signal);
        continue;
      }
      throw new UpstreamHttpError(
        "The model is queued under heavy load. Try again shortly or switch to max.",
        503,
        "QUEUE_TIMEOUT"
      );
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      clearTimeout(reqTimer);
      params.signal?.removeEventListener("abort", onParentAbort);

      if ((res.status === 400 || res.status === 422) && !stripped) {
        stripped = true;
        retryCount++;
        continue;
      }

      const isTransient = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
      const isExhausted = /resource.?exhausted|capacity|overloaded/i.test(text);
      const friendly =
        res.status === 503 && isExhausted
          ? "Shared model capacity is temporarily full. Switch to max or retry in a moment."
          : res.status === 429
          ? "Rate limit reached for this model. Switch to max or retry shortly."
          : sanitizeVendorError(text, `Upstream returned HTTP ${res.status}.`);

      lastError = new UpstreamHttpError(
        friendly,
        res.status,
        res.status === 429 ? "RATE_LIMITED" : isExhausted ? "CAPACITY_EXHAUSTED" : "UPSTREAM_ERROR",
        text
      );

      if (isTransient && attempt < maxAttempts) {
        retryCount++;
        const ra = parseRetryAfterMs(res);
        const backoff = Math.min(16_000, 1200 * Math.pow(1.85, attempt - 1)) + Math.floor(Math.random() * 600);
        const delay = ra ?? backoff;
        if (Date.now() + delay < params.deadlineMs) {
          lastStatusNote = `Model busy (${res.status}) — retrying (${attempt}/${maxAttempts - 1})…`;
          params.callbacks?.onStatus?.(lastStatusNote, { model: params.model, retryCount });
          await sleep(delay, params.signal);
          continue;
        }
      }
      throw lastError;
    }

    try {
      const outcome = await consumeChatResponse(res, params.callbacks, perReqCtrl.signal);
      clearTimeout(reqTimer);
      params.signal?.removeEventListener("abort", onParentAbort);
      return { outcome, retryCount, statusNote: lastStatusNote };
    } catch (err) {
      clearTimeout(reqTimer);
      params.signal?.removeEventListener("abort", onParentAbort);
      if (params.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (
        err instanceof Error &&
        /stopped responding/i.test(err.message) &&
        attempt < maxAttempts &&
        Date.now() + 20_000 < params.deadlineMs
      ) {
        retryCount++;
        lastStatusNote = `Model stalled - retrying (${attempt}/${maxAttempts - 1})...`;
        params.callbacks?.onResetTurn?.();
        params.callbacks?.onStatus?.(lastStatusNote, { model: params.model, retryCount });
        continue;
      }
      throw new UpstreamHttpError(
        sanitizeVendorError(err instanceof Error ? err.message : "Response stream interrupted."),
        502,
        "STREAM_INTERRUPTED"
      );
    }
  }

  throw (
    lastError ||
    new UpstreamHttpError("Model did not respond in time. Please try again or switch to max.", 504, "TIMEOUT")
  );
}

async function dispatchSingleModel(params: {
  targetModel: string;
  messages: Array<Record<string, unknown>>;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  tools?: unknown[];
  toolChoice?: unknown;
  signal?: AbortSignal;
  deadlineMs: number;
  referer: string;
  callbacks?: UpstreamCallbacks;
}): Promise<{ outcome: ParsedStreamOutcome; retryCount: number; statusNote: string | null }> {
  const provider = resolveProvider(params.targetModel);
  const publicModel = toPublicModelId(params.targetModel);
  const upstreamModel = resolveUpstreamModelId(params.targetModel);

  if (provider === "orcarouter" || isOrcaRouterModel(params.targetModel)) {
    const baseUrl = (process.env.ORCAROUTER_BASE_URL || "https://api.orcarouter.ai/v1").trim();
    return callPooledGatewayModel({
      provider: "orcarouter",
      publicModel,
      upstreamModel,
      baseUrl,
      keySlots: getOrcaRouterKeySlots(),
      cooldownMap: orcaRouterKeyCooldownUntil,
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      reasoningEffort: params.reasoningEffort,
      tools: params.tools,
      toolChoice: params.toolChoice,
      signal: params.signal,
      deadlineMs: params.deadlineMs,
      callbacks: params.callbacks,
    });
  }

  if (provider === "openrouter" || isOpenRouterModel(params.targetModel)) {
    const baseUrl = (process.env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").trim();
    return callPooledGatewayModel({
      provider: "openrouter",
      publicModel,
      upstreamModel,
      baseUrl,
      keySlots: getOpenRouterKeySlots(),
      cooldownMap: openRouterKeyCooldownUntil,
      extraHeaders: {
        "HTTP-Referer": params.referer,
        "X-Title": "Cortex",
      },
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      reasoningEffort: params.reasoningEffort,
      tools: params.tools,
      toolChoice: params.toolChoice,
      signal: params.signal,
      deadlineMs: params.deadlineMs,
      callbacks: params.callbacks,
    });
  }

  return callDirectModel({
    model: upstreamModel,
    messages: params.messages,
    temperature: params.temperature,
    maxTokens: params.maxTokens,
    reasoningEffort: params.reasoningEffort,
    tools: params.tools,
    toolChoice: params.toolChoice,
    signal: params.signal,
    deadlineMs: params.deadlineMs,
    callbacks: params.callbacks,
  });
}

export async function runUpstreamTurnWithRecovery(options: RunUpstreamOptions): Promise<UpstreamTurnResult> {
  const requestedModel = (options.model || DEFAULT_CORTEX_MODEL).trim() || DEFAULT_CORTEX_MODEL;
  const deadlineMs = options.deadlineMs ?? Date.now() + 260_000;
  const referer = options.referer || "https://www.askcortex.cyou";

  const providers = {
    orcarouter: getOrcaRouterKeySlots().length > 0,
    openrouter: getOpenRouterKeySlots().length > 0,
    direct: Boolean((process.env.NVIDIA_API_KEY || "").trim()),
  };

  const { hasImages } = normalizeMessagesAndDetectImages(options.messages, options.systemPrompt);
  const { latestText, totalChars } = extractLatestUserPromptText(options.messages);
  const hasTools = Array.isArray(options.tools) && options.tools.length > 0;

  let routedToVision = false;
  let routedByMax = false;
  let maxIntentLabel = "";
  let candidateModels: string[] = [requestedModel];
  let routeNote: string | null = null;

  if (isCortexMaxModel(requestedModel)) {
    routedByMax = true;
    routedToVision = hasImages;
    const plan = selectMaxCandidates({
      promptText: latestText,
      hasImages,
      hasTools,
      reasoningEffort: options.reasoningEffort,
      messageCount: options.messages.length,
      totalChars,
      providers,
    });
    maxIntentLabel = plan.intentLabel;
    candidateModels = plan.candidates;
    if (candidateModels.length > 0) {
      routeNote = `max → ${getModelDisplayLabel(candidateModels[0])} (${maxIntentLabel})`;
      options.callbacks?.onModelResolved?.(toPublicModelId(candidateModels[0]), routeNote);
      options.callbacks?.onStatus?.(routeNote, { model: toPublicModelId(candidateModels[0]) });
    }
  } else if (hasImages && !isVisionCapableModel(requestedModel)) {
    routedToVision = true;
    const visionList = VISION_FALLBACK_CHAIN.filter((id) => {
      const p = resolveProvider(id);
      if (p === "openrouter") return providers.openrouter;
      if (p === "direct") return providers.direct;
      return false;
    });
    candidateModels = visionList.length > 0 ? visionList : [requestedModel];
    const first = candidateModels[0] || PREFERRED_VISION_MODEL;
    routeNote = `Image attached → ${getModelDisplayLabel(first)}`;
    options.callbacks?.onModelResolved?.(toPublicModelId(first), routeNote);
    options.callbacks?.onStatus?.(routeNote, { model: toPublicModelId(first) });
  } else if (hasImages && requestedModel === "openrouter/free" && providers.openrouter) {
    candidateModels = ["openrouter/free", ...VISION_FALLBACK_CHAIN.filter((m) => m !== "openrouter/free")];
  } else if (hasImages && isOpenRouterModel(requestedModel) && providers.openrouter) {
    candidateModels = [requestedModel, ...VISION_FALLBACK_CHAIN.filter((m) => m !== requestedModel)];
  }

  let totalRetries = 0;
  let lastErr: unknown = null;

  for (let cIdx = 0; cIdx < candidateModels.length; cIdx++) {
    const targetModel = candidateModels[cIdx];
    const publicTarget = toPublicModelId(targetModel);
    const { normalized: modelMessages } = normalizeMessagesAndDetectImages(
      options.messages,
      options.systemPrompt,
      { replayReasoningContent: isKimiK31(targetModel) }
    );

    // Give each fallback candidate a fair time cap when multiple candidates remain
    const remainingTotal = Math.max(10_000, deadlineMs - Date.now());
    const candidateDeadline =
      cIdx + 1 < candidateModels.length
        ? Date.now() + Math.min(remainingTotal, routedByMax ? 90_000 : 110_000)
        : deadlineMs;

    if (cIdx > 0) {
      const fbNote = routedByMax
        ? `max → ${getModelDisplayLabel(publicTarget)} (${maxIntentLabel})`
        : hasImages
        ? `Vision route → ${getModelDisplayLabel(publicTarget)}`
        : `Switching to ${getModelDisplayLabel(publicTarget)}…`;
      routeNote = fbNote;
      options.callbacks?.onModelResolved?.(publicTarget, fbNote);
      options.callbacks?.onStatus?.(fbNote, { model: publicTarget, retryCount: totalRetries });
    }

    let streamedAnything = false;
    const wrappedCallbacks: UpstreamCallbacks = {
      onContentDelta: (d) => {
        streamedAnything = true;
        options.callbacks?.onContentDelta?.(d);
      },
      onReasoningDelta: (d) => {
        streamedAnything = true;
        options.callbacks?.onReasoningDelta?.(d);
      },
      onStatus: options.callbacks?.onStatus,
      onModelResolved: options.callbacks?.onModelResolved,
    };

    try {
      const callResult = await dispatchSingleModel({
        targetModel,
        messages: modelMessages,
        temperature: options.temperature,
        maxTokens: options.maxTokens,
        reasoningEffort: options.reasoningEffort,
        tools: options.tools,
        toolChoice: options.toolChoice,
        signal: options.signal,
        deadlineMs: candidateDeadline,
        referer,
        callbacks: wrappedCallbacks,
      });

      totalRetries += callResult.retryCount;
      let { content, reasoning, toolCalls, usage, finishReason, thinkingDurationMs } = callResult.outcome;
      let finalNote = routeNote || callResult.statusNote;

      const resolvedPublic =
        targetModel === "openrouter/free" && callResult.outcome.resolvedModel
          ? toPublicModelId(callResult.outcome.resolvedModel)
          : publicTarget;

      if (targetModel === "openrouter/free" && callResult.outcome.resolvedModel && !finalNote) {
        finalNote = `max-auto → ${getModelDisplayLabel(resolvedPublic)}`;
      }

      // Automatic blank-output continuation pass when reasoning consumed all tokens
      if (
        !content.trim() &&
        reasoning.trim().length > 0 &&
        toolCalls.length === 0 &&
        Date.now() + 12_000 < deadlineMs &&
        !options.signal?.aborted
      ) {
        const contNote = "Finalizing answer from reasoning…";
        finalNote = contNote;
        options.callbacks?.onStatus?.(contNote, { model: resolvedPublic, retryCount: totalRetries });

        const trimmedReasoning = reasoning.length > 6000 ? reasoning.slice(-6000) : reasoning;
        const recoveryMessages: Array<Record<string, unknown>> = [
          ...modelMessages,
          { role: "assistant", content: `[Internal reasoning summary]\n${trimmedReasoning}` },
          {
            role: "user",
            content: "Please provide the final concise, complete answer directly now without repeating your reasoning.",
          },
        ];

        try {
          const contRes = await dispatchSingleModel({
            targetModel,
            messages: recoveryMessages,
            temperature: options.temperature,
            maxTokens: isKimiK31(targetModel)
              ? 16384
              : Math.min(options.maxTokens || 8192, getModelMaxOutputTokens(targetModel) || 8192),
            reasoningEffort: "low",
            signal: options.signal,
            deadlineMs,
            referer,
            callbacks: {
              onContentDelta: options.callbacks?.onContentDelta,
            },
          });

          totalRetries += contRes.retryCount;
          if (contRes.outcome.content.trim()) {
            content = contRes.outcome.content;
            finishReason = contRes.outcome.finishReason || finishReason;
            if (contRes.outcome.usage) {
              usage = usage
                ? {
                    promptTokens: usage.promptTokens + contRes.outcome.usage.promptTokens,
                    completionTokens: usage.completionTokens + contRes.outcome.usage.completionTokens,
                    totalTokens: usage.totalTokens + contRes.outcome.usage.totalTokens,
                  }
                : contRes.outcome.usage;
            }
          }
        } catch {
          // Keep original reasoning if recovery pass fails
        }
      }

      // If this candidate still produced empty visible text with no tool calls,
      // seamlessly fall back to the next candidate model with a clean slate.
      if (
        !content.trim() &&
        toolCalls.length === 0 &&
        cIdx + 1 < candidateModels.length &&
        Date.now() + 10_000 < deadlineMs &&
        !options.signal?.aborted
      ) {
        totalRetries += 1;
        options.callbacks?.onResetTurn?.();
        continue;
      }

      return {
        content,
        reasoning,
        toolCalls,
        usage,
        finishReason,
        model: resolvedPublic,
        requestedModel: toPublicModelId(requestedModel),
        routedToVision,
        retryCount: totalRetries,
        thinkingDurationMs,
        statusNote: finalNote,
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      lastErr = err;
      // Only cascade to the next candidate if we haven't already streamed partial output to the user
      if (!streamedAnything && cIdx + 1 < candidateModels.length && Date.now() + 5_000 < deadlineMs) {
        totalRetries++;
        continue;
      }
      throw err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error("Failed to complete request. Please try again.");
}
