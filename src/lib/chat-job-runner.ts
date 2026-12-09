import crypto from 'crypto';
import { after } from 'next/server';
import { DEFAULT_CORTEX_MODEL, toPublicModelId } from '@/lib/model-catalog';
import {
  createInternalCreditHeaders,
  creditsForTokens,
  IMAGE_GENERATION_CREDITS,
  releaseCreditReservation,
  settleCreditReservation,
} from '@/lib/credits';
import {
  EPOCH_ISO,
  JOB_STALE_MS,
  JobPatch,
  claimStaleJob,
  finalizeJobUnowned,
  getChatJob,
  getInternalKey,
  isJobCancelRequested,
  patchJobOwned,
} from '@/lib/chat-jobs-store';
import {
  UpstreamMessage,
  UpstreamToolCall,
  runUpstreamTurnWithRecovery,
  sanitizeVendorError,
} from '@/lib/llm-upstream';
import {
  GeneratedImageItem,
  ImageRatio,
  ImageSize,
  isSafeLocalImageUrl,
  normalizeImageRatio,
  normalizeImageSize,
} from '@/lib/image-tools';
import type { WebSearchResult } from '@/lib/types';

// One worker invocation runs for at most this long (the function limit is 300s).
const WORKER_BUDGET_MS = 268_000;
// Between rounds: with less than this left, the job is handed to a fresh invocation.
const HANDOFF_MIN_REMAINING_MS = 60_000;
const HEARTBEAT_MS = 4_000;
const FLUSH_MS = 350;
const CANCEL_POLL_MS = 1_400;
const MAX_SERVER_ROUNDS = 5;
const MAX_IMAGES_PER_JOB = 4;
const IMAGE_CALL_MAX_MS = 200_000;
const MIN_IMAGE_TIME_MS = 40_000;
const WEB_TOOL_TIMEOUT_MS = 20_000;
const IMAGE_TOOL_NAME = 'generate_image';
const CANONICAL_ORIGIN = 'https://www.askcortex.cyou';
const NL = String.fromCharCode(10);
const PARA = NL + NL;

const SERVER_WEB_TOOL_NAMES = new Set([
  'web_search',
  'search_web',
  'fetch_website',
  'web_fetch',
  'fetch_url',
  'fetch_page',
  'read_url',
]);

interface ToolExecutionRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'success' | 'error';
  result?: string;
  output?: string;
  query?: string;
  url?: string;
  searchResults?: WebSearchResult[];
  fetchedTitle?: string;
  startedAt: number;
  finishedAt?: number;
  durationMs?: number;
}

interface ImageContext {
  proxyRefs?: string[];
  useMessageImages?: boolean;
  previousImageUrl?: string;
  ratioOverride?: string;
  sizeOverride?: string;
  forceEditAttached?: boolean;
}

interface ImageGenMeta {
  prompt: string;
  ratio: ImageRatio;
  size: ImageSize;
  referenceCount: number;
}

interface UsageSum {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

interface JobPayload {
  model?: string;
  messages: UpstreamMessage[];
  systemPrompt?: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  tools?: unknown[];
  toolChoice?: unknown;
  imageContext?: ImageContext;
  billingOwnerKey?: string;
  budgetMs?: number;
  handoffMinMs?: number;
}

interface Checkpoint {
  appended: UpstreamMessage[];
  round: number;
  content: string;
  reasoning: string;
  thinkingMs: number;
  usage: UsageSum | null;
  toolExecutions: ToolExecutionRecord[];
  generatedImages: GeneratedImageItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'AbortError';
}

function addUsage(
  prev: UsageSum | null,
  next: { promptTokens: number; completionTokens: number; totalTokens: number } | null | undefined
): UsageSum | null {
  if (!next) return prev;
  return {
    promptTokens: (prev ? prev.promptTokens : 0) + next.promptTokens,
    completionTokens: (prev ? prev.completionTokens : 0) + next.completionTokens,
    totalTokens: (prev ? prev.totalTokens : 0) + next.totalTokens,
  };
}

// Self calls must go to the public domain: *.vercel.app aliases sit behind SSO protection.
function resolveSelfOrigin(origin: string): string {
  const trimmed = (origin || '').trim();
  if (!trimmed) return CANONICAL_ORIGIN;
  try {
    const host = new URL(trimmed).hostname;
    if (host.endsWith('.vercel.app')) return CANONICAL_ORIGIN;
  } catch {
    return CANONICAL_ORIGIN;
  }
  return trimmed;
}

function parsePayload(raw: unknown): JobPayload | null {
  if (!isRecord(raw)) return null;
  const messages = raw.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  return {
    model: typeof raw.model === 'string' ? raw.model : undefined,
    messages: messages as UpstreamMessage[],
    systemPrompt: typeof raw.systemPrompt === 'string' ? raw.systemPrompt : undefined,
    temperature: typeof raw.temperature === 'number' ? raw.temperature : undefined,
    maxTokens: typeof raw.maxTokens === 'number' ? raw.maxTokens : undefined,
    reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : undefined,
    tools: Array.isArray(raw.tools) ? raw.tools : undefined,
    toolChoice: raw.toolChoice,
    imageContext: isRecord(raw.imageContext) ? (raw.imageContext as ImageContext) : undefined,
    billingOwnerKey:
      typeof raw.billingOwnerKey === "string" && /^(?:user|guest):[a-f0-9]{64}$/.test(raw.billingOwnerKey)
        ? raw.billingOwnerKey
        : undefined,
    // Test-only knobs: the public create route never persists these, only direct DB writes can.
    budgetMs: typeof raw._budgetMs === 'number' ? raw._budgetMs : undefined,
    handoffMinMs: typeof raw._handoffMinMs === 'number' ? raw._handoffMinMs : undefined,
  };
}

function parseCheckpoint(raw: unknown): Checkpoint | null {
  if (!isRecord(raw)) return null;
  if (!Array.isArray(raw.appended)) return null;
  const u = raw.usage;
  const usage: UsageSum | null = isRecord(u)
    ? {
        promptTokens: Number(u.promptTokens) || 0,
        completionTokens: Number(u.completionTokens) || 0,
        totalTokens: Number(u.totalTokens) || 0,
      }
    : null;
  return {
    appended: raw.appended as UpstreamMessage[],
    round: typeof raw.round === 'number' ? raw.round : 0,
    content: typeof raw.content === 'string' ? raw.content : '',
    reasoning: typeof raw.reasoning === 'string' ? raw.reasoning : '',
    thinkingMs: typeof raw.thinkingMs === 'number' ? raw.thinkingMs : 0,
    usage,
    toolExecutions: asArray(raw.toolExecutions) as ToolExecutionRecord[],
    generatedImages: asArray(raw.generatedImages) as GeneratedImageItem[],
  };
}

// Data-URL images attached to the latest user message (they travel inside the chat messages).
function collectMessageImages(messages: UpstreamMessage[]): string[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (m.role !== 'user') continue;
    const out: string[] = [];
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (!isRecord(part) || part.type !== 'image_url') continue;
        const iu = part.image_url;
        const u = typeof iu === 'string' ? iu : isRecord(iu) && typeof iu.url === 'string' ? iu.url : '';
        if (u.startsWith('data:image/')) out.push(u);
      }
    }
    return out;
  }
  return [];
}

function resolveImageRefs(params: {
  ctx: ImageContext;
  messages: UpstreamMessage[];
  generated: GeneratedImageItem[];
  wantsEditPrev: boolean;
}): string[] {
  const attached: string[] = [];
  if (Array.isArray(params.ctx.proxyRefs)) {
    for (const u of params.ctx.proxyRefs) {
      if (typeof u === 'string') attached.push(u);
    }
  }
  if (params.ctx.useMessageImages) attached.push(...collectMessageImages(params.messages));
  let refs = attached;
  if (refs.length === 0 && params.wantsEditPrev) {
    const latest =
      params.generated.length > 0
        ? params.generated[params.generated.length - 1].url
        : params.ctx.previousImageUrl;
    if (latest) refs = [latest];
  }
  return refs.filter((u) => isSafeLocalImageUrl(u)).slice(0, 5);
}

interface ServerWebToolResult {
  ok: boolean;
  /** Tool result fed back to the model (same JSON shapes the browser uses). */
  text: string;
  /** Human-readable output for the chat tool card. */
  display: string;
  searchResults?: WebSearchResult[];
  fetchedTitle?: string;
}

function parseJsonBody(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function hostnameFromUrl(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function extractToolErrorMessage(
  data: Record<string, unknown> | null,
  fallback: string
): string {
  if (data && typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  return fallback;
}

async function executeServerWebTool(
  origin: string,
  tc: UpstreamToolCall,
  signal: AbortSignal
): Promise<ServerWebToolResult> {
  const name = tc.function.name;
  const args = safeParseArgs(tc.function.arguments);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), WEB_TOOL_TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    if (name === 'web_search' || name === 'search_web') {
      const query = String(args.query || args.q || '').trim();
      if (!query) {
        return {
          ok: false,
          text: JSON.stringify({ error: 'Missing search query.' }),
          display: 'Missing search query.',
        };
      }
      const res = await fetch(`${origin}/api/tools/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, maxResults: args.maxResults ?? 5 }),
        signal: ctrl.signal,
      });
      const text = await res.text();
      const data = parseJsonBody(text);
      if (!res.ok) {
        const msg = extractToolErrorMessage(
          data,
          `Search failed (HTTP ${res.status}).`
        );
        return { ok: false, text: JSON.stringify({ error: msg }), display: msg };
      }

      const list: WebSearchResult[] = [];
      const rawResults = data && Array.isArray(data.results) ? data.results : [];
      for (const item of rawResults) {
        if (!isRecord(item)) continue;
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        if (!url || !title) continue;
        const host =
          (typeof item.hostname === 'string' && item.hostname.trim()) ||
          hostnameFromUrl(url) ||
          'web';
        list.push({
          title: title.slice(0, 180),
          url,
          snippet:
            typeof item.snippet === 'string'
              ? item.snippet.replace(/\s+/g, ' ').trim().slice(0, 420)
              : '',
          hostname: host,
        });
      }

      return {
        ok: true,
        text: text.slice(0, 12_000),
        display: list.length > 0 ? '' : 'No results found.',
        searchResults: list,
      };
    }

    const url = String(args.url || '').trim();
    if (!url) {
      return {
        ok: false,
        text: JSON.stringify({ error: 'Missing URL to fetch.' }),
        display: 'Missing URL to fetch.',
      };
    }
    const res = await fetch(`${origin}/api/tools/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    const data = parseJsonBody(text);
    if (!res.ok) {
      const msg = extractToolErrorMessage(
        data,
        `Fetch failed (HTTP ${res.status}).`
      );
      return { ok: false, text: JSON.stringify({ error: msg }), display: msg };
    }

    const title =
      data && typeof data.title === 'string' ? data.title.trim().slice(0, 200) : '';
    const content =
      data && typeof data.content === 'string' ? data.content : '';
    return {
      ok: true,
      text: text.slice(0, 16_000),
      display: content.replace(/\s+/g, ' ').trim().slice(0, 1_200),
      ...(title ? { fetchedTitle: title } : {}),
    };
  } catch (err) {
    if (signal.aborted) throw err;
    const msg = err instanceof Error ? err.message : 'Tool execution failed.';
    return { ok: false, text: JSON.stringify({ error: msg }), display: msg };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

// Runs the image generator on the server so the browser is not needed while it works.
async function executeImageTool(params: {
  origin: string;
  prompt: string;
  ratio: ImageRatio;
  size: ImageSize;
  refs: string[];
  signal: AbortSignal;
  timeoutMs: number;
  billingOwnerKey: string;
  operationId: string;
}): Promise<
  | { ok: true; item: GeneratedImageItem }
  | { ok: false; error: string; creditRequired?: boolean }
> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), params.timeoutMs);
  const onAbort = () => ctrl.abort();
  params.signal.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetch(`${params.origin}/api/images`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...createInternalCreditHeaders(params.billingOwnerKey, params.operationId),
      },
      body: JSON.stringify({
        prompt: params.prompt,
        size: params.size,
        ratio: params.ratio,
        images: params.refs.length > 0 ? params.refs : undefined,
        creditRequestId: params.operationId,
      }),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(text);
      if (isRecord(parsed)) data = parsed;
    } catch {
      data = {};
    }

    const url = data.url;
    if (!res.ok || typeof url !== 'string' || !isSafeLocalImageUrl(url)) {
      const reason =
        typeof data.error === 'string' && data.error
          ? data.error
          : `Image generation failed (HTTP ${res.status}).`;
      return {
        ok: false,
        error: reason,
        ...(data.code === "CREDITS_INSUFFICIENT" ? { creditRequired: true } : {}),
      };
    }

    const rawMode = data.mode;
    const mode: GeneratedImageItem['mode'] =
      rawMode === 'img2img' || rawMode === 'compose' || rawMode === 'text2img'
        ? rawMode
        : params.refs.length === 0
          ? 'text2img'
          : params.refs.length === 1
            ? 'img2img'
            : 'compose';
    const item: GeneratedImageItem = {
      id: `img_${crypto.randomUUID().slice(0, 12)}`,
      url,
      prompt: params.prompt,
      size: normalizeImageSize(typeof data.size === 'string' ? data.size : params.size),
      ratio: normalizeImageRatio(typeof data.ratio === 'string' ? data.ratio : params.ratio),
      dimensions: typeof data.dimensions === 'string' ? data.dimensions : '',
      durationMs: typeof data.durationMs === 'number' ? data.durationMs : undefined,
      revisedPrompt:
        typeof data.revisedPrompt === 'string' && data.revisedPrompt ? data.revisedPrompt : undefined,
      mode,
      referenceCount:
        typeof data.referenceCount === 'number' ? data.referenceCount : params.refs.length,
      autoRouted: false,
    };
    return { ok: true, item };
  } catch (err) {
    if (params.signal.aborted) throw err;
    if (isAbortError(err)) {
      return { ok: false, error: 'Image generation timed out. Please try again.' };
    }
    return {
      ok: false,
      error: err instanceof Error ? sanitizeVendorError(err.message) : 'Image generation failed.',
    };
  } finally {
    clearTimeout(timer);
    params.signal.removeEventListener('abort', onAbort);
  }
}

// Asks a fresh invocation to continue a job this worker could not finish in time.
async function triggerResume(origin: string, jobId: string): Promise<void> {
  try {
    const key = await getInternalKey();
    if (!key) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8_000);
    try {
      await fetch(`${origin}/api/chat/jobs/sweep`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-sweep-key': key },
        body: JSON.stringify({ id: jobId }),
        signal: ctrl.signal,
        cache: 'no-store',
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // The database sweeper (or the next poll) picks the job up.
  }
}

/**
 * Takes over an orphaned job and continues it in the background of this request.
 * Called by the poll route, the sweeper route and the hand-off request.
 */
export async function tryResumeJob(
  jobId: string,
  origin: string
): Promise<'claimed' | 'busy' | 'exhausted' | 'gone'> {
  const workerId = crypto.randomUUID();
  const claim = await claimStaleJob(jobId, workerId, JOB_STALE_MS);
  if (claim.result === 'claimed') {
    after(async () => {
      try {
        await runChatJob({ jobId, workerId, origin });
      } catch {
        // The sweeper retries.
      }
    });
  } else if (claim.result === 'exhausted') {
    await finalizeJobUnowned(jobId, {
      status: 'error',
      status_note: null,
      error: 'The background worker stopped responding. Please retry or switch to max.',
      error_code: 'JOB_STALE',
      payload: null,
      checkpoint: null,
      image_gen: null,
    });
    await releaseCreditReservation(`chat:${jobId}`, "job_worker_exhausted").catch(() => undefined);
  }
  return claim.result;
}

/**
 * The background worker. It owns one job (worker id), keeps a heartbeat, runs the whole tool
 * loop (web tools and image generation) on the server, checkpoints after every tool round and
 * can hand the job to a fresh invocation, so nothing depends on the user's browser or on a
 * single 300s function run.
 */
export async function runChatJob(params: {
  jobId: string;
  workerId: string;
  origin: string;
}): Promise<void> {
  const jobId = params.jobId;
  const workerId = params.workerId;
  const origin = resolveSelfOrigin(params.origin);

  const row = await getChatJob(jobId);
  if (!row) return;
  if (row.status !== 'queued' && row.status !== 'running') return;
  if ((row.worker_id || '') !== workerId) return;

  const payload = parsePayload(row.payload);
  if (!payload) {
    const hasPartial = (row.content || '').trim().length > 0;
    await patchJobOwned(
      jobId,
      workerId,
      hasPartial
        ? { status: 'completed', status_note: null, finish_reason: 'timeout_partial', image_gen: null }
        : {
            status: 'error',
            status_note: null,
            error: 'This request was interrupted and could not be resumed. Please retry.',
            error_code: 'WORKER_LOST',
            image_gen: null,
          },
      true
    );
    await releaseCreditReservation(`chat:${jobId}`, "invalid_job_payload").catch(() => undefined);
    return;
  }

  const startedAt = Date.now();
  const budgetMs =
    payload.budgetMs && payload.budgetMs >= 10_000
      ? Math.min(payload.budgetMs, WORKER_BUDGET_MS)
      : WORKER_BUDGET_MS;
  const handoffMinMs =
    typeof payload.handoffMinMs === 'number' ? payload.handoffMinMs : HANDOFF_MIN_REMAINING_MS;
  const deadlineMs = startedAt + budgetMs;

  const requestedModel = (payload.model || DEFAULT_CORTEX_MODEL).trim() || DEFAULT_CORTEX_MODEL;
  const billingOwnerKey =
    typeof payload.billingOwnerKey === "string" &&
    /^(?:user|guest):[a-f0-9]{64}$/.test(payload.billingOwnerKey)
      ? payload.billingOwnerKey
      : null;
  const checkpoint = parseCheckpoint(row.checkpoint);
  const initialCount = payload.messages.length;
  const loopMessages: UpstreamMessage[] = [
    ...payload.messages,
    ...(checkpoint ? checkpoint.appended : []),
  ];
  const toolExecutions: ToolExecutionRecord[] = checkpoint ? checkpoint.toolExecutions : [];
  const generatedImages: GeneratedImageItem[] = checkpoint ? checkpoint.generatedImages : [];

  let round = checkpoint ? checkpoint.round : 0;
  let content = checkpoint ? checkpoint.content : '';
  let reasoning = checkpoint ? checkpoint.reasoning : '';
  let thinkingDurationMs = checkpoint ? checkpoint.thinkingMs : 0;
  let thinkingBaseMs = thinkingDurationMs;
  let usageSum: UsageSum | null = checkpoint ? checkpoint.usage : null;
  let currentModel = toPublicModelId(requestedModel);
  let statusNote: string | null = null;
  let retryCount = row.retry_count || 0;
  let imageGen: ImageGenMeta | null = null;
  let lastFinishReason: string | null = null;

  const ctrl = new AbortController();
  let cancelled = row.cancel_requested === true;
  let superseded = false;
  let finalized = false;
  let dirty = true;
  let imagesDirty = generatedImages.length > 0;
  let inFlight: Promise<void> | null = null;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let cancelTimer: ReturnType<typeof setInterval> | null = null;

  const stopTimers = () => {
    if (flushTimer) clearInterval(flushTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (cancelTimer) clearInterval(cancelTimer);
    flushTimer = null;
    heartbeatTimer = null;
    cancelTimer = null;
  };

  const livePatch = (includeImages: boolean): JobPatch => {
    const patch: JobPatch = {
      model: currentModel,
      status: 'running',
      status_note: statusNote,
      content,
      reasoning,
      thinking_duration_ms: thinkingDurationMs,
      tool_executions: toolExecutions,
      retry_count: retryCount,
      image_gen: imageGen,
    };
    if (includeImages) patch.generated_images = generatedImages;
    return patch;
  };

  const finalFields = (): JobPatch => ({
    model: currentModel,
    status_note: null,
    content,
    reasoning,
    thinking_duration_ms: thinkingDurationMs,
    tool_executions: toolExecutions,
    usage: usageSum,
    retry_count: retryCount,
  });

  const flush = async (force = false): Promise<void> => {
    if (finalized || cancelled || superseded) return;
    if (!dirty && !force) return;
    if (inFlight) {
      if (!force) return;
      await inFlight.catch(() => undefined);
      if (finalized || cancelled || superseded) return;
    }
    dirty = false;
    const includeImages = imagesDirty;
    imagesDirty = false;
    const task = (async () => {
      try {
        const result = await patchJobOwned(jobId, workerId, livePatch(includeImages));
        if (result === 'lost') {
          superseded = true;
          ctrl.abort();
        } else if (result === 'error') {
          dirty = true;
          if (includeImages) imagesDirty = true;
        }
      } catch {
        dirty = true;
        if (includeImages) imagesDirty = true;
      }
    })();
    inFlight = task;
    try {
      await task;
    } finally {
      if (inFlight === task) inFlight = null;
    }
  };

  const startTimers = () => {
    stopTimers();
    flushTimer = setInterval(() => {
      void flush(false).catch(() => undefined);
    }, FLUSH_MS);
    heartbeatTimer = setInterval(() => {
      if (finalized || cancelled || superseded) return;
      void patchJobOwned(jobId, workerId, {})
        .then((result) => {
          if (result === 'lost' && !finalized) {
            superseded = true;
            ctrl.abort();
          }
        })
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    cancelTimer = setInterval(() => {
      if (finalized || cancelled || superseded) return;
      void isJobCancelRequested(jobId)
        .then((requested) => {
          if (requested && !cancelled) {
            cancelled = true;
            ctrl.abort();
          }
        })
        .catch(() => undefined);
    }, CANCEL_POLL_MS);
  };

  const finalize = async (patch: JobPatch): Promise<void> => {
    if (finalized) return;
    stopTimers();
    if (inFlight) await inFlight.catch(() => undefined);
    if (superseded) return;

    const finalPatch: JobPatch = { ...patch };
    if (billingOwnerKey) {
      const measuredTokens = usageSum?.totalTokens ||
        (usageSum?.promptTokens ?? 0) + (usageSum?.completionTokens ?? 0);
      const tokenCharge = creditsForTokens(measuredTokens);
      const settlement = await settleCreditReservation({
        reservationKey: `chat:${jobId}`,
        actualAmount: tokenCharge,
        metadata: {
          totalTokens: measuredTokens,
          imageCount: generatedImages.length,
          status: patch.status || "completed",
        },
      });
      if (!settlement.ok || settlement.chargedAmount === undefined) {
        throw new Error("Credit settlement could not be completed.");
      }
      const imageCredits = generatedImages.length * IMAGE_GENERATION_CREDITS;
      const totalCredits = settlement.chargedAmount + imageCredits;
      finalPatch.usage = usageSum
        ? { ...usageSum, credits: totalCredits }
        : imageCredits > 0
          ? { promptTokens: 0, completionTokens: 0, totalTokens: 0, credits: imageCredits }
          : null;
    }

    finalized = true;
    await patchJobOwned(
      jobId,
      workerId,
      { ...finalPatch, generated_images: generatedImages, image_gen: null, payload: null, checkpoint: null },
      true
    );
  };

  const buildCheckpoint = (): Checkpoint => ({
    appended: loopMessages.slice(initialCount),
    round,
    content,
    reasoning,
    thinkingMs: thinkingDurationMs,
    usage: usageSum,
    toolExecutions,
    generatedImages,
  });

  const saveCheckpoint = async (): Promise<void> => {
    if (finalized || superseded) return;
    if (inFlight) await inFlight.catch(() => undefined);
    dirty = false;
    imagesDirty = false;
    const result = await patchJobOwned(jobId, workerId, {
      ...livePatch(true),
      checkpoint: buildCheckpoint(),
    });
    if (result === 'lost') {
      superseded = true;
      ctrl.abort();
    } else if (result === 'error') {
      dirty = true;
      imagesDirty = true;
    }
  };

  // Releases the job so a fresh invocation continues from the checkpoint.
  const handoff = async (): Promise<boolean> => {
    if (finalized || superseded || cancelled) return false;
    stopTimers();
    if (inFlight) await inFlight.catch(() => undefined);
    const result = await patchJobOwned(
      jobId,
      workerId,
      {
        ...livePatch(true),
        status_note: 'Continuing...',
        image_gen: null,
        checkpoint: buildCheckpoint(),
        worker_id: null,
        heartbeat_at: EPOCH_ISO,
        updated_at: EPOCH_ISO,
      },
      true
    );
    if (result !== 'ok') return false;
    finalized = true;
    await triggerResume(origin, jobId);
    return true;
  };

  startTimers();
  try {
    const marked = await patchJobOwned(jobId, workerId, { status: 'running', status_note: null });
    if (marked === 'lost') {
      superseded = true;
      return;
    }
    if (cancelled) {
      await finalize({ ...finalFields(), status: 'cancelled', status_note: 'Cancelled' });
      return;
    }

    while (round <= MAX_SERVER_ROUNDS) {
      if (cancelled || superseded) break;

      const remaining = deadlineMs - Date.now();
      if (round > 0 && remaining < handoffMinMs) {
        if (await handoff()) return;
        startTimers();
      }
      if (remaining < 8_000) break;

      const allowTools =
        round < MAX_SERVER_ROUNDS && Array.isArray(payload.tools) && payload.tools.length > 0;

      if (round > 0) {
        if (content.trim() && !content.endsWith(NL)) {
          content += PARA;
          dirty = true;
        }
        if (reasoning.trim() && !reasoning.endsWith(NL)) {
          reasoning += PARA;
          dirty = true;
        }
      }
      const roundContentStart = content.length;
      const roundReasoningStart = reasoning.length;
      let roundThinkStart: number | null = null;

      const turn = await runUpstreamTurnWithRecovery({
        model: requestedModel,
        messages: loopMessages,
        systemPrompt: payload.systemPrompt,
        temperature: payload.temperature,
        maxTokens: payload.maxTokens ?? 16384,
        reasoningEffort: payload.reasoningEffort,
        tools: allowTools ? payload.tools : undefined,
        toolChoice: allowTools ? payload.toolChoice : undefined,
        signal: ctrl.signal,
        deadlineMs,
        referer: origin,
        callbacks: {
          onContentDelta: (delta) => {
            content += delta;
            dirty = true;
          },
          onReasoningDelta: (delta) => {
            if (roundThinkStart === null) roundThinkStart = Date.now();
            thinkingDurationMs = thinkingBaseMs + (Date.now() - roundThinkStart);
            reasoning += delta;
            dirty = true;
          },
          onStatus: (note, meta) => {
            statusNote = note;
            if (meta && meta.model) currentModel = toPublicModelId(meta.model);
            if (meta && typeof meta.retryCount === 'number') {
              retryCount = Math.max(retryCount, meta.retryCount);
            }
            dirty = true;
          },
          onResetTurn: () => {
            if (content.length === roundContentStart) {
              reasoning = reasoning.slice(0, roundReasoningStart);
              roundThinkStart = null;
              thinkingDurationMs = thinkingBaseMs;
              dirty = true;
            }
          },
          onModelResolved: (effModel, note) => {
            currentModel = toPublicModelId(effModel);
            if (note) statusNote = note;
            dirty = true;
          },
        },
      });

      currentModel = toPublicModelId(turn.model || currentModel);
      retryCount = Math.max(retryCount, turn.retryCount);
      usageSum = addUsage(usageSum, turn.usage);
      lastFinishReason = turn.finishReason ?? lastFinishReason;
      if (turn.statusNote) statusNote = turn.statusNote;
      thinkingDurationMs = Math.max(thinkingDurationMs, thinkingBaseMs + turn.thinkingDurationMs);
      thinkingBaseMs = thinkingDurationMs;
      if (turn.content && content.length === roundContentStart) content += turn.content;
      if (turn.reasoning && reasoning.length === roundReasoningStart) reasoning += turn.reasoning;
      dirty = true;

      const calls = turn.toolCalls;
      if (calls.length === 0 || !allowTools) {
        if (!content.trim() && generatedImages.length === 0 && toolExecutions.length === 0) {
          await finalize({
            ...finalFields(),
            status: 'error',
            error: 'The model returned an empty response. Please retry or switch to max.',
            error_code: 'EMPTY_RESPONSE',
          });
        } else {
          await finalize({
            ...finalFields(),
            status: 'completed',
            finish_reason: lastFinishReason || 'stop',
            tool_calls: null,
          });
        }
        return;
      }

      const handledByServer = calls.every(
        (tc) =>
          SERVER_WEB_TOOL_NAMES.has(tc.function.name) ||
          (Boolean(payload.imageContext) && tc.function.name === IMAGE_TOOL_NAME)
      );
      if (!handledByServer) {
        // Interactive tools (questions, sandbox) are completed by the browser.
        await finalize({
          ...finalFields(),
          status: 'awaiting_tools',
          tool_calls: calls,
          finish_reason: 'tool_calls',
        });
        return;
      }

      loopMessages.push({
        role: 'assistant',
        content: turn.content || '',
        ...(turn.reasoning ? { reasoning_content: turn.reasoning } : {}),
        tool_calls: calls,
      });
      if (calls.some((tc) => tc.function.name === IMAGE_TOOL_NAME)) {
        // Drop the lead-in sentence; the model writes one after the image exists.
        content = content.slice(0, roundContentStart);
        dirty = true;
      }

      for (const tc of calls) {
        if (cancelled || superseded) break;
        const name = tc.function.name;
        const args = safeParseArgs(tc.function.arguments);

        if (name === IMAGE_TOOL_NAME) {
          const ctx: ImageContext = payload.imageContext || {};
          const prompt = String(args.prompt ?? '').trim();
          const ratio = normalizeImageRatio(
            ctx.ratioOverride || (typeof args.ratio === 'string' ? args.ratio : undefined)
          );
          const size = normalizeImageSize(
            ctx.sizeOverride || (typeof args.size === 'string' ? args.size : undefined)
          );
          const wantsEditPrev = Boolean(args.edit_previous) || Boolean(ctx.forceEditAttached);
          const refs = resolveImageRefs({
            ctx,
            messages: payload.messages,
            generated: generatedImages,
            wantsEditPrev,
          });

          imageGen = { prompt, ratio, size, referenceCount: refs.length };
          statusNote =
            refs.length > 1
              ? 'Composing images...'
              : refs.length === 1
                ? 'Editing image...'
                : 'Creating image...';
          dirty = true;
          await flush(true);

          const timeLeft = deadlineMs - Date.now();
          let toolResult: string;
          if (!prompt) {
            toolResult = JSON.stringify({ ok: false, error: 'Missing image prompt.' });
          } else if (generatedImages.length >= MAX_IMAGES_PER_JOB) {
            toolResult = JSON.stringify({
              ok: false,
              error: 'Image limit reached for this request.',
            });
          } else if (timeLeft < MIN_IMAGE_TIME_MS) {
            toolResult = JSON.stringify({
              ok: false,
              error: 'Not enough time left to generate an image in this request.',
            });
          } else if (!billingOwnerKey) {
            toolResult = JSON.stringify({
              ok: false,
              error: "Credit billing context is missing. Please retry the request.",
            });
          } else {
            const operationId = `job:${jobId}:${crypto
              .createHash("sha256")
              .update(tc.id)
              .digest("hex")
              .slice(0, 32)}`;
            const made = await executeImageTool({
              origin,
              prompt,
              ratio,
              size,
              refs,
              signal: ctrl.signal,
              timeoutMs: Math.min(IMAGE_CALL_MAX_MS, timeLeft - 15_000),
              billingOwnerKey,
              operationId,
            });
            if (made.ok) {
              generatedImages.push(made.item);
              imagesDirty = true;
              toolResult = JSON.stringify({
                ok: true,
                rendered_inline: true,
                prompt_used: made.item.prompt,
                size: made.item.size,
                ratio: made.item.ratio,
                dimensions: made.item.dimensions,
                mode: made.item.mode,
                note: 'The generated image is already displayed inline directly below your reply. Do not repeat raw URLs, image paths, or markdown image tags. Write one short, natural sentence introducing the image in the user language.',
              });
            } else if (made.creditRequired) {
              imageGen = null;
              statusNote = null;
              dirty = true;
              await finalize({
                ...finalFields(),
                status: "error",
                error: "Not enough credits to generate this image.",
                error_code: "CREDITS_INSUFFICIENT",
                tool_calls: null,
              });
              return;
            } else {
              toolResult = JSON.stringify({ ok: false, error: made.error });
            }
          }

          imageGen = null;
          statusNote = null;
          dirty = true;
          loopMessages.push({ role: 'tool', tool_call_id: tc.id, name, content: toolResult });
          await flush(true);
          continue;
        }

        const rec: ToolExecutionRecord = {
          id: tc.id,
          name,
          args,
          status: 'running',
          startedAt: Date.now(),
        };
        if (name === 'web_search' || name === 'search_web') {
          rec.query = String(args.query || args.q || '').trim();
        } else {
          rec.url = String(args.url || '').trim();
        }
        toolExecutions.push(rec);
        statusNote = name.includes('search') ? 'Searching the web...' : 'Reading web page...';
        dirty = true;
        await flush(true);

        const res = await executeServerWebTool(origin, tc, ctrl.signal);
        rec.status = res.ok ? 'success' : 'error';
        rec.result = res.text;
        rec.output = res.display.slice(0, 4000);
        if (res.searchResults && res.searchResults.length > 0) {
          rec.searchResults = res.searchResults;
        }
        if (res.fetchedTitle) rec.fetchedTitle = res.fetchedTitle;
        rec.finishedAt = Date.now();
        rec.durationMs = rec.finishedAt - rec.startedAt;
        dirty = true;
        await flush(true);

        loopMessages.push({ role: 'tool', tool_call_id: tc.id, name, content: res.text });
      }

      if (cancelled || superseded) break;
      imageGen = null;
      statusNote = null;
      round += 1;
      dirty = true;
      await saveCheckpoint();
    }

    if (superseded) return;
    if (cancelled) {
      await finalize({ ...finalFields(), status: 'cancelled', status_note: 'Cancelled' });
      return;
    }
    if (content.trim() || generatedImages.length > 0) {
      await finalize({
        ...finalFields(),
        status: 'completed',
        finish_reason: 'timeout_partial',
        tool_calls: null,
      });
    } else {
      await finalize({
        ...finalFields(),
        status: 'error',
        error: 'The model did not respond in time. Please retry or switch to max.',
        error_code: 'TIMEOUT',
      });
    }
  } catch (err) {
    if (superseded) return;
    if (cancelled || isAbortError(err)) {
      await finalize({ ...finalFields(), status: 'cancelled', status_note: 'Cancelled' });
      return;
    }
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code || 'UPSTREAM_ERROR')
        : 'UPSTREAM_ERROR';
    const message = sanitizeVendorError(
      err instanceof Error ? err.message : 'Failed to generate response.'
    );
    if (generatedImages.length > 0) {
      await finalize({
        ...finalFields(),
        status: 'completed',
        finish_reason: 'error_partial',
        tool_calls: null,
      });
    } else {
      await finalize({ ...finalFields(), status: 'error', error: message, error_code: code });
    }
  } finally {
    stopTimers();
  }
}
