import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "../../../../auth";
import {
  CreditServiceError,
  IMAGE_GENERATION_CREDITS,
  getCreditSnapshot,
  isValidCreditRequestId,
  readInternalCreditHeaders,
  releaseCreditReservation,
  reserveCredit,
  resolveCreditIdentity,
  settleCreditReservation,
  withCreditCookie,
  type CreditIdentity,
} from "@/lib/credits";
import {
  IMAGE_DIMENSION_MAP,
  IMAGE_RATIOS,
  IMAGE_SIZES,
  normalizeImageRatio,
  normalizeImageSize,
} from "@/lib/image-tools";
import {
  resolveProxyOrExternalImageUrl,
  sanitizeUpstreamImageError,
  sealImageProxyUrl,
} from "@/lib/image-proxy-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const DEFAULT_UPSTREAM_BASE = "https://apihub.agnes-ai.com/v1";
const MAX_REF_IMAGES = 5;
const REQUEST_BUDGET_MS = 260_000;
const PER_ATTEMPT_TIMEOUT_MS = 120_000;
const MIN_ATTEMPT_TIMEOUT_MS = 20_000;
const MAX_NUMBERED_KEY_SLOTS = 10;

const KEY_BUSY_COOLDOWN_MS = 45_000;
const KEY_TRANSIENT_COOLDOWN_MS = 15_000;
const KEY_AUTH_OR_QUOTA_COOLDOWN_MS = 600_000;
const RETRY_AFTER_MIN_MS = 5_000;
const RETRY_AFTER_MAX_MS = 120_000;

const MODEL_BUSY_COOLDOWN_MS = 15_000;
const MODEL_TRANSIENT_COOLDOWN_MS = 25_000;
const MODEL_MISSING_COOLDOWN_MS = 300_000;

const KEY_AUTH_OR_QUOTA_RE =
  /invalid\s+(?:api\s+)?(?:key|token)|unauthorized|token\s+(?:expired|disabled|revoked)|account\s+(?:disabled|suspended)|insufficient\s+(?:quota|balance|credit|funds)|quota\s+(?:exceeded|exhausted)|out\s+of\s+(?:quota|credit|balance)|billing/i;
const KEY_BUSY_RE =
  /rate[\s_-]?limit|too\s+many\s+requests|concurren(?:t|cy)\s+limit|requests?\s+per\s+(?:min|minute|sec|second|day)|temporarily\s+busy|server\s+(?:is\s+)?busy|overloaded|try\s+again\s+later|\b(?:qps|rpm|tpm)\b/i;

const INTERNAL_MODEL_CHAIN = [
  "agnes-image-2.5-flash",
  "agnes-image-2.1-flash",
  "agnes-image-2.0-flash",
] as const;
type InternalModelId = (typeof INTERNAL_MODEL_CHAIN)[number];

const PRIMARY_INTERNAL_MODEL: InternalModelId = INTERNAL_MODEL_CHAIN[0];
const PIXEL_ONLY_INTERNAL_MODEL: InternalModelId = "agnes-image-2.0-flash";

interface ImageKeySlot {
  slot: number;
  key: string;
}

type FailureKind =
  | "none"
  | "abort"
  | "key_auth_or_quota"
  | "key_busy"
  | "model_missing"
  | "client_error"
  | "transient";

// Warm-instance health cooldown & concurrency maps so routing prefers idle, healthy keys and tiers
const modelCooldownUntil = new Map<InternalModelId, number>();
const keyCooldownUntil = new Map<number, number>();
const keyInFlight = new Map<number, number>();

function getConfiguredImageKeySlots(): ImageKeySlot[] {
  const rawSlots: ImageKeySlot[] = [];
  const baseKey = (process.env.AGNES_API_KEY || "").trim();
  if (baseKey) {
    rawSlots.push({ slot: 0, key: baseKey });
  }

  for (let i = 1; i <= MAX_NUMBERED_KEY_SLOTS; i++) {
    const val = (process.env[`AGNES_API_KEY_${i}`] || "").trim();
    if (val) {
      rawSlots.push({ slot: i, key: val });
    }
  }

  const extraList = (process.env.AGNES_API_KEYS || "").trim();
  if (extraList) {
    const parts = extraList
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (let idx = 0; idx < parts.length; idx++) {
      rawSlots.push({ slot: MAX_NUMBERED_KEY_SLOTS + 1 + idx, key: parts[idx] });
    }
  }

  const seen = new Set<string>();
  const deduped: ImageKeySlot[] = [];
  for (const entry of rawSlots) {
    if (!entry.key || seen.has(entry.key)) continue;
    seen.add(entry.key);
    deduped.push(entry);
  }
  return deduped;
}

function getUpstreamConfig() {
  const apiKeys = getConfiguredImageKeySlots();
  const baseUrl = (process.env.AGNES_BASE_URL || DEFAULT_UPSTREAM_BASE)
    .trim()
    .replace(/\/+$/, "");
  return { apiKeys, baseUrl };
}

function markKeyCooldown(slot: number, ms: number) {
  const until = Date.now() + Math.max(RETRY_AFTER_MIN_MS, ms);
  const existing = keyCooldownUntil.get(slot) ?? 0;
  if (until > existing) {
    keyCooldownUntil.set(slot, until);
  }
}

function markModelCooldown(model: InternalModelId, ms: number) {
  const until = Date.now() + Math.max(RETRY_AFTER_MIN_MS, ms);
  const existing = modelCooldownUntil.get(model) ?? 0;
  if (until > existing) {
    modelCooldownUntil.set(model, until);
  }
}

function buildOrderedKeySlots(
  slots: ImageKeySlot[],
  excludeSlots?: ReadonlySet<number>
): ImageKeySlot[] {
  const now = Date.now();
  const ready: ImageKeySlot[] = [];
  const cooling: Array<{ entry: ImageKeySlot; until: number }> = [];

  for (const entry of slots) {
    if (excludeSlots?.has(entry.slot)) continue;
    const until = keyCooldownUntil.get(entry.slot) ?? 0;
    if (until > now) {
      cooling.push({ entry, until });
    } else {
      if (until > 0) keyCooldownUntil.delete(entry.slot);
      ready.push(entry);
    }
  }

  // Prefer idle keys first so concurrent requests automatically spread across the pool
  ready.sort((a, b) => {
    const busyDiff = (keyInFlight.get(a.slot) ?? 0) - (keyInFlight.get(b.slot) ?? 0);
    return busyDiff !== 0 ? busyDiff : a.slot - b.slot;
  });

  cooling.sort((a, b) => {
    if (a.until !== b.until) return a.until - b.until;
    const busyDiff =
      (keyInFlight.get(a.entry.slot) ?? 0) - (keyInFlight.get(b.entry.slot) ?? 0);
    return busyDiff !== 0 ? busyDiff : a.entry.slot - b.entry.slot;
  });

  return [...ready, ...cooling.map((c) => c.entry)];
}

function buildOrderedModelChain(): InternalModelId[] {
  const now = Date.now();
  const ready: InternalModelId[] = [];
  const cooling: Array<{ id: InternalModelId; until: number }> = [];
  for (const id of INTERNAL_MODEL_CHAIN) {
    const until = modelCooldownUntil.get(id) ?? 0;
    if (until > now) {
      cooling.push({ id, until });
    } else {
      if (until > 0) modelCooldownUntil.delete(id);
      ready.push(id);
    }
  }
  cooling.sort((a, b) => a.until - b.until);
  return [...ready, ...cooling.map((c) => c.id)];
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (!Number.isFinite(secs) || secs <= 0) return null;
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, Math.round(secs * 1000)));
  }
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    const delta = ts - Date.now();
    if (delta <= 0) return null;
    return Math.min(RETRY_AFTER_MAX_MS, Math.max(RETRY_AFTER_MIN_MS, delta));
  }
  return null;
}

function classifyHttpFailure(status: number, rawErrMsg: string): FailureKind {
  if (status === 401 || status === 402 || status === 403) {
    return "key_auth_or_quota";
  }
  if (status === 429) {
    return "key_busy";
  }
  if (KEY_AUTH_OR_QUOTA_RE.test(rawErrMsg)) {
    return "key_auth_or_quota";
  }
  if (KEY_BUSY_RE.test(rawErrMsg)) {
    return "key_busy";
  }
  if (status === 404) {
    return "model_missing";
  }
  if (status === 408 || status >= 500) {
    return "transient";
  }
  return "client_error";
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function inlineRemoteImageAsDataUri(
  url: string,
  signal: AbortSignal
): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method: "GET",
      signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    const rawCt = (res.headers.get("content-type") || "image/png")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const ct = rawCt.startsWith("image/") ? rawCt : "image/png";
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 10 * 1024 * 1024) return null;
    return `data:${ct};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

interface UpstreamImageAttempt {
  ok: boolean;
  status: number;
  url?: string;
  dataUrl?: string;
  revisedPrompt?: string;
  error?: string;
  failureKind: FailureKind;
  retryAfterMs?: number | null;
}

async function callUpstreamImageEndpoint(opts: {
  baseUrl: string;
  apiKey: string;
  model: InternalModelId;
  prompt: string;
  sizeParam: string;
  ratio?: string;
  referenceImages: string[];
  returnBase64: boolean;
  timeoutMs: number;
  signal: AbortSignal;
}): Promise<UpstreamImageAttempt> {
  const hasRefs = opts.referenceImages.length > 0;
  const body: Record<string, unknown> = {
    model: opts.model,
    prompt: opts.prompt,
    size: opts.sizeParam,
  };

  if (opts.ratio && /^(1K|2K|3K|4K)$/.test(opts.sizeParam)) {
    body.ratio = opts.ratio;
  }

  // Upstream contract: keep response_format inside extra_body (never top-level).
  if (hasRefs) {
    body.extra_body = {
      image: opts.referenceImages,
      response_format: opts.returnBase64 ? "b64_json" : "url",
    };
  } else if (opts.returnBase64) {
    body.return_base64 = true;
  } else {
    body.extra_body = {
      response_format: "url",
    };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  const onCallerAbort = () => ctrl.abort();
  opts.signal.addEventListener("abort", onCallerAbort, { once: true });

  try {
    const res = await fetch(`${opts.baseUrl}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
      cache: "no-store",
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errObj = parsed?.error as Record<string, unknown> | string | undefined;
      const errMsg =
        (typeof errObj === "string" && errObj) ||
        (errObj && typeof errObj === "object" && typeof errObj.message === "string"
          ? errObj.message
          : "") ||
        (typeof parsed?.message === "string" && parsed.message) ||
        rawText.slice(0, 260) ||
        `Image generation failed (HTTP ${res.status}).`;

      const failureKind = classifyHttpFailure(res.status, errMsg);
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));

      return {
        ok: false,
        status: res.status,
        error: sanitizeUpstreamImageError(errMsg),
        failureKind,
        retryAfterMs,
      };
    }

    const dataArr = Array.isArray(parsed?.data)
      ? (parsed.data as Array<Record<string, unknown>>)
      : [];
    const first = dataArr[0];
    const url =
      typeof first?.url === "string" && first.url.trim()
        ? first.url.trim()
        : undefined;
    const b64 =
      typeof first?.b64_json === "string" && first.b64_json.trim()
        ? first.b64_json.trim()
        : undefined;
    const revisedPrompt =
      typeof first?.revised_prompt === "string" && first.revised_prompt.trim()
        ? first.revised_prompt.trim()
        : undefined;

    if (!url && !b64) {
      return {
        ok: false,
        status: 502,
        error: "Image service returned an empty result.",
        failureKind: "transient",
      };
    }

    const dataUrl = b64
      ? b64.startsWith("data:")
        ? b64
        : `data:image/png;base64,${b64}`
      : undefined;

    return {
      ok: true,
      status: 200,
      url,
      dataUrl,
      revisedPrompt,
      failureKind: "none",
    };
  } catch (err) {
    if (opts.signal.aborted) {
      return {
        ok: false,
        status: 499,
        error: "Image generation cancelled.",
        failureKind: "abort",
      };
    }
    const isTimeout = err instanceof DOMException && err.name === "AbortError";
    return {
      ok: false,
      status: isTimeout ? 504 : 502,
      error: isTimeout
        ? "Image generation timed out. Try 1K resolution or a shorter prompt."
        : sanitizeUpstreamImageError(
            err instanceof Error ? err.message : "Network error calling image service."
          ),
      failureKind: "transient",
    };
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onCallerAbort);
  }
}

async function buildSafeClientResponse(params: {
  attempt: UpstreamImageAttempt;
  size: string;
  ratio: string;
  dimensions: string;
  startedAt: number;
  mode: "text2img" | "img2img" | "compose";
  referenceCount: number;
  signal: AbortSignal;
}): Promise<NextResponse | null> {
  const { attempt, size, ratio, dimensions, startedAt, mode, referenceCount, signal } =
    params;

  let clientUrl: string | null = null;
  let isBase64 = false;

  if (attempt.dataUrl) {
    clientUrl = attempt.dataUrl;
    isBase64 = true;
  } else if (attempt.url) {
    const sealed = sealImageProxyUrl(attempt.url);
    if (sealed) {
      clientUrl = sealed;
    } else {
      // Host not in proxy allowlist: inline safely as data URI so no external URL leaks
      const inlined = await inlineRemoteImageAsDataUri(attempt.url, signal);
      if (inlined) {
        clientUrl = inlined;
        isBase64 = true;
      }
    }
  }

  if (!clientUrl) return null;

  return NextResponse.json({
    url: clientUrl,
    isBase64,
    size,
    ratio,
    dimensions,
    revisedPrompt: attempt.revisedPrompt || null,
    durationMs: Date.now() - startedAt,
    mode,
    referenceCount,
    creditsCharged: IMAGE_GENERATION_CREDITS,
  });
}

export async function GET() {
  const { apiKeys } = getUpstreamConfig();
  return NextResponse.json({
    enabled: apiKeys.length > 0,
    routing: "auto",
    sizes: IMAGE_SIZES,
    ratios: IMAGE_RATIOS,
  });
}

export async function POST(req: NextRequest) {
  const { apiKeys, baseUrl } = getUpstreamConfig();
  if (apiKeys.length === 0) {
    return NextResponse.json(
      { error: "Image generation is not configured on the server." },
      { status: 503 }
    );
  }

  let payload: {
    prompt?: unknown;
    size?: unknown;
    ratio?: unknown;
    images?: unknown;
    returnBase64?: unknown;
    creditRequestId?: unknown;
  };

  try {
    payload = (await req.json()) as typeof payload;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const prompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
  if (!prompt) {
    return NextResponse.json(
      { error: "Please provide an image prompt." },
      { status: 400 }
    );
  }
  if (prompt.length > 4000) {
    return NextResponse.json(
      { error: "Image prompt is too long (max 4,000 characters)." },
      { status: 400 }
    );
  }

  const size = normalizeImageSize(
    typeof payload.size === "string" ? payload.size : null
  );
  const ratio = normalizeImageRatio(
    typeof payload.ratio === "string" ? payload.ratio : null
  );
  const dimensions = IMAGE_DIMENSION_MAP[ratio][size];
  const returnBase64 = Boolean(payload.returnBase64);

  const referenceImages: string[] = [];
  if (Array.isArray(payload.images)) {
    for (const entry of payload.images) {
      if (referenceImages.length >= MAX_REF_IMAGES) break;
      const resolved = resolveProxyOrExternalImageUrl(entry);
      if (resolved) referenceImages.push(resolved);
    }
  }

  const mode: "text2img" | "img2img" | "compose" =
    referenceImages.length === 0
      ? "text2img"
      : referenceImages.length === 1
        ? "img2img"
        : "compose";

  const internalCreditContext = readInternalCreditHeaders(req.headers);
  let identity: CreditIdentity | null = null;
  let ownerKey: string;
  let isGuest: boolean;
  let requestId: string;
  try {
    if (internalCreditContext) {
      ownerKey = internalCreditContext.ownerKey;
      isGuest = ownerKey.startsWith("guest:");
      requestId = internalCreditContext.operationId;
      await getCreditSnapshot(ownerKey, isGuest ? "guest" : "user");
    } else {
      let sessionEmail: string | null = null;
      try {
        sessionEmail = (await auth())?.user?.email ?? null;
      } catch {
        // Guest image generation remains available if optional OAuth configuration is absent.
      }
      identity = await resolveCreditIdentity(req, sessionEmail);
      ownerKey = identity.ownerKey;
      isGuest = identity.isGuest;
      const suppliedId = typeof payload.creditRequestId === "string" ? payload.creditRequestId : "";
      requestId = isValidCreditRequestId(suppliedId) ? suppliedId : crypto.randomUUID();
    }
  } catch (error) {
    const message = error instanceof CreditServiceError
      ? error.message
      : "Credit service is temporarily unavailable.";
    return NextResponse.json(
      { error: message, code: "CREDIT_SERVICE_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  const creditReservationKey = `image:${requestId}`;
  const applyCreditCookie = (response: NextResponse) =>
    identity
      ? withCreditCookie(
          response,
          identity,
          req.nextUrl.protocol === "https:" || process.env.NODE_ENV === "production"
        )
      : response;

  let reservation;
  try {
    reservation = await reserveCredit({
      ownerKey,
      reservationKey: creditReservationKey,
      kind: "image",
      amount: IMAGE_GENERATION_CREDITS,
      expiresInSeconds: 15 * 60,
      metadata: { size, ratio, mode, referenceCount: referenceImages.length },
    });
  } catch (error) {
    const message = error instanceof CreditServiceError
      ? error.message
      : "Credit service is temporarily unavailable.";
    return applyCreditCookie(
      NextResponse.json(
        { error: message, code: "CREDIT_SERVICE_UNAVAILABLE" },
        { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
      )
    );
  }

  if (!reservation.ok) {
    const status = reservation.code === "CREDITS_INSUFFICIENT" ? 402 : 409;
    return applyCreditCookie(
      NextResponse.json(
        {
          error: reservation.code === "CREDITS_INSUFFICIENT"
            ? "Image generation requires 5 credits."
            : "This image credit request could not be started. Please retry.",
          code: reservation.code || "CREDIT_RESERVATION_FAILED",
          requiresSignIn: isGuest,
          available: reservation.available,
        },
        { status, headers: { "Cache-Control": "no-store, max-age=0" } }
      )
    );
  }

  if (reservation.status === "settled" && reservation.result && typeof reservation.result === "object") {
    return applyCreditCookie(
      NextResponse.json(reservation.result, { headers: { "Cache-Control": "no-store, max-age=0" } })
    );
  }
  if (reservation.existing && reservation.status === "reserved") {
    return applyCreditCookie(
      NextResponse.json(
        { error: "Image generation for this request is already in progress.", code: "IMAGE_REQUEST_IN_PROGRESS" },
        { status: 409, headers: { "Cache-Control": "no-store, max-age=0" } }
      )
    );
  }

  let settlementAttempted = false;
  try {
    const modelChain = buildOrderedModelChain();
  const startedAt = Date.now();
  const maxTotalAttempts = Math.min(
    10,
    Math.max(4, apiKeys.length + INTERNAL_MODEL_CHAIN.length + 1)
  );
  const maxTransientKeysPerModel = Math.min(2, apiKeys.length);

  const deadKeySlots = new Set<number>();
  let busyAllOnPrimary = false;
  let totalAttempts = 0;
  let lastError: UpstreamImageAttempt | null = null;
  let stopAll = false;

  const getNextTimeoutMs = (): number | null => {
    const remaining = REQUEST_BUDGET_MS - (Date.now() - startedAt);
    if (totalAttempts > 0 && remaining < MIN_ATTEMPT_TIMEOUT_MS) {
      return null;
    }
    return Math.min(PER_ATTEMPT_TIMEOUT_MS, Math.max(MIN_ATTEMPT_TIMEOUT_MS, remaining));
  };

  const tryWithKeyAndModel = async (
    keySlot: ImageKeySlot,
    candidateModel: InternalModelId,
    timeoutMs: number
  ): Promise<UpstreamImageAttempt> => {
    keyInFlight.set(keySlot.slot, (keyInFlight.get(keySlot.slot) ?? 0) + 1);
    try {
      let attempt = await callUpstreamImageEndpoint({
        baseUrl,
        apiKey: keySlot.key,
        model: candidateModel,
        prompt,
        sizeParam: candidateModel === PIXEL_ONLY_INTERNAL_MODEL ? dimensions : size,
        ratio: candidateModel === PIXEL_ONLY_INTERNAL_MODEL ? undefined : ratio,
        referenceImages,
        returnBase64,
        timeoutMs,
        signal: req.signal,
      });

      if (
        !attempt.ok &&
        attempt.status === 400 &&
        attempt.failureKind === "client_error" &&
        candidateModel !== PIXEL_ONLY_INTERNAL_MODEL &&
        !req.signal.aborted
      ) {
        const fallbackTimeout = getNextTimeoutMs();
        if (fallbackTimeout !== null) {
          attempt = await callUpstreamImageEndpoint({
            baseUrl,
            apiKey: keySlot.key,
            model: candidateModel,
            prompt,
            sizeParam: dimensions,
            referenceImages,
            returnBase64,
            timeoutMs: fallbackTimeout,
            signal: req.signal,
          });
        }
      }

      return attempt;
    } finally {
      const nextCount = (keyInFlight.get(keySlot.slot) ?? 1) - 1;
      if (nextCount <= 0) {
        keyInFlight.delete(keySlot.slot);
      } else {
        keyInFlight.set(keySlot.slot, nextCount);
      }
    }
  };

  for (let mIdx = 0; mIdx < modelChain.length && !stopAll; mIdx++) {
    const candidateModel = modelChain[mIdx];
    const orderedKeys = buildOrderedKeySlots(apiKeys, deadKeySlots);
    if (orderedKeys.length === 0) break;

    // On fallback tiers after every key hit 429 on the primary tier, probe one key per tier first
    const keysToTry =
      mIdx > 0 && busyAllOnPrimary ? orderedKeys.slice(0, 1) : orderedKeys;

    let busyHitsOnModel = 0;
    let transientHitsOnModel = 0;

    for (const keySlot of keysToTry) {
      if (req.signal.aborted) {
        return applyCreditCookie(NextResponse.json({ error: "Cancelled." }, { status: 499 }));
      }
      if (totalAttempts >= maxTotalAttempts) {
        stopAll = true;
        break;
      }
      const timeoutMs = getNextTimeoutMs();
      if (timeoutMs === null) {
        stopAll = true;
        break;
      }

      totalAttempts += 1;
      const attempt = await tryWithKeyAndModel(keySlot, candidateModel, timeoutMs);

      if (attempt.failureKind === "abort" || req.signal.aborted) {
        return applyCreditCookie(NextResponse.json({ error: "Cancelled." }, { status: 499 }));
      }

      if (attempt.ok && (attempt.url || attempt.dataUrl)) {
        const safeRes = await buildSafeClientResponse({
          attempt,
          size,
          ratio,
          dimensions,
          startedAt,
          mode,
          referenceCount: referenceImages.length,
          signal: req.signal,
        });
        if (safeRes) {
          keyCooldownUntil.delete(keySlot.slot);
          modelCooldownUntil.delete(candidateModel);
          const resultBody = {
            ...((await safeRes.clone().json()) as Record<string, unknown>),
            creditsCharged: IMAGE_GENERATION_CREDITS,
          };
          settlementAttempted = true;
          const settlement = await settleCreditReservation({
            reservationKey: creditReservationKey,
            actualAmount: IMAGE_GENERATION_CREDITS,
            result: resultBody,
            metadata: { size, ratio, mode, referenceCount: referenceImages.length },
          });
          if (!settlement.ok || settlement.chargedAmount === undefined) {
            return applyCreditCookie(
              NextResponse.json(
                { error: "Credit settlement could not be completed. Please retry shortly.", code: "CREDIT_SETTLEMENT_FAILED" },
                { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
              )
            );
          }
          return applyCreditCookie(
            NextResponse.json(
              { ...resultBody, creditsCharged: settlement.chargedAmount },
              { headers: { "Cache-Control": "no-store, max-age=0" } }
            )
          );
        }
        lastError = {
          ok: false,
          status: 502,
          error: "Could not deliver generated image.",
          failureKind: "transient",
        };
        transientHitsOnModel += 1;
        if (transientHitsOnModel >= maxTransientKeysPerModel) break;
        continue;
      }

      lastError = attempt;

      if (attempt.failureKind === "key_auth_or_quota") {
        // Key-specific auth/quota error: cool down & skip this key for the rest of the request, keep best model
        deadKeySlots.add(keySlot.slot);
        markKeyCooldown(keySlot.slot, KEY_AUTH_OR_QUOTA_COOLDOWN_MS);
        continue;
      }

      if (attempt.failureKind === "key_busy") {
        // Key is rate-limited/busy: cool down this key and switch immediately to the next key on the same model
        markKeyCooldown(keySlot.slot, attempt.retryAfterMs ?? KEY_BUSY_COOLDOWN_MS);
        busyHitsOnModel += 1;
        continue;
      }

      if (attempt.failureKind === "model_missing") {
        // Model-level 404: cool down model and switch tier immediately without penalizing the key
        markModelCooldown(candidateModel, MODEL_MISSING_COOLDOWN_MS);
        break;
      }

      if (attempt.failureKind === "client_error") {
        // Invalid prompt or policy rejection: do not retry other keys or models
        stopAll = true;
        break;
      }

      // Transient 5xx / timeout / network error: short key cooldown, try another key, then next model tier
      markKeyCooldown(keySlot.slot, KEY_TRANSIENT_COOLDOWN_MS);
      transientHitsOnModel += 1;
      if (transientHitsOnModel >= maxTransientKeysPerModel) {
        markModelCooldown(candidateModel, MODEL_TRANSIENT_COOLDOWN_MS);
        break;
      }
    }

    if (busyHitsOnModel > 0 && busyHitsOnModel === keysToTry.length) {
      markModelCooldown(candidateModel, MODEL_BUSY_COOLDOWN_MS);
      if (mIdx === 0) {
        busyAllOnPrimary = true;
      }
    }
  }

  // One quick backoff retry on the primary tier if all attempts hit a fast transient/429 burst
  const retryableBurst =
    lastError &&
    (lastError.failureKind === "key_busy" || lastError.failureKind === "transient");
  const survivingKeys = buildOrderedKeySlots(apiKeys, deadKeySlots);

  if (
    retryableBurst &&
    survivingKeys.length > 0 &&
    !req.signal.aborted &&
    Date.now() - startedAt < 25_000
  ) {
    await sleep(1200, req.signal);
    const retryTimeout = getNextTimeoutMs();
    if (!req.signal.aborted && retryTimeout !== null) {
      const retryKey = survivingKeys[0];
      const retryAttempt = await tryWithKeyAndModel(
        retryKey,
        PRIMARY_INTERNAL_MODEL,
        retryTimeout
      );
      if (retryAttempt.failureKind === "abort" || req.signal.aborted) {
        return applyCreditCookie(NextResponse.json({ error: "Cancelled." }, { status: 499 }));
      }
      if (retryAttempt.ok && (retryAttempt.url || retryAttempt.dataUrl)) {
        const safeRes = await buildSafeClientResponse({
          attempt: retryAttempt,
          size,
          ratio,
          dimensions,
          startedAt,
          mode,
          referenceCount: referenceImages.length,
          signal: req.signal,
        });
        if (safeRes) {
          keyCooldownUntil.delete(retryKey.slot);
          modelCooldownUntil.delete(PRIMARY_INTERNAL_MODEL);
          const resultBody = {
            ...((await safeRes.clone().json()) as Record<string, unknown>),
            creditsCharged: IMAGE_GENERATION_CREDITS,
          };
          settlementAttempted = true;
          const settlement = await settleCreditReservation({
            reservationKey: creditReservationKey,
            actualAmount: IMAGE_GENERATION_CREDITS,
            result: resultBody,
            metadata: { size, ratio, mode, referenceCount: referenceImages.length },
          });
          if (!settlement.ok || settlement.chargedAmount === undefined) {
            return applyCreditCookie(
              NextResponse.json(
                { error: "Credit settlement could not be completed. Please retry shortly.", code: "CREDIT_SETTLEMENT_FAILED" },
                { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
              )
            );
          }
          return applyCreditCookie(
            NextResponse.json(
              { ...resultBody, creditsCharged: settlement.chargedAmount },
              { headers: { "Cache-Control": "no-store, max-age=0" } }
            )
          );
        }
      }
      lastError = retryAttempt;
    }
  }

  const statusCode =
    lastError && lastError.status >= 400 && lastError.status < 600
      ? lastError.status
      : 502;
  const friendlyError =
    statusCode === 401
      ? "Image service authentication failed. Please check server configuration."
      : statusCode === 402
        ? "Image generation quota has been reached. Please try again later."
        : statusCode === 403 && lastError?.failureKind === "key_auth_or_quota"
          ? "Image service access denied. Please check server configuration."
          : statusCode === 429 || lastError?.failureKind === "key_busy"
            ? "Image generation is temporarily busy. Please wait a few seconds and try again."
            : sanitizeUpstreamImageError(
                lastError?.error || "Image generation failed. Please try again."
              );

  return applyCreditCookie(
    NextResponse.json(
      { error: friendlyError, code: "IMAGE_GENERATION_FAILED" },
      { status: statusCode }
    )
  );
  } finally {
    if (!settlementAttempted) {
      await releaseCreditReservation(creditReservationKey, "image_generation_failed")
        .catch(() => undefined);
    }
  }
}
