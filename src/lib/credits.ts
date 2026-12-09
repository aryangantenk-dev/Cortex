import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";

export const CREDIT_GUEST_COOKIE = "cortex_guest_id";
export const TOKENS_PER_CREDIT = 3_000;
export const IMAGE_GENERATION_CREDITS = 5;
export const GUEST_STARTING_CREDITS = 2;
export const USER_STARTING_CREDITS = 500;

export interface CreditSnapshot {
  balance: number;
  available: number;
  held: number;
  ownerType: "user" | "guest";
  bonusGrantedAt?: string | null;
}

export interface CreditIdentity {
  ownerKey: string;
  ownerType: "user" | "guest";
  isGuest: boolean;
  email?: string;
  guestCookie?: string;
  shouldSetGuestCookie: boolean;
  snapshot: CreditSnapshot;
}

export interface CreditReservationResult {
  ok: boolean;
  code?: string;
  existing?: boolean;
  status?: "reserved" | "settled" | "released";
  reservationKey?: string;
  reservedAmount?: number;
  requestedAmount?: number;
  chargedAmount?: number;
  balance?: number;
  available?: number;
  held?: number;
  result?: unknown;
  limited?: boolean;
}

export class CreditServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreditServiceError";
  }
}

function getSupabaseConfig(): { url: string; key: string } {
  let url = (process.env.SUPABASE_URL || "").trim();
  while (url.endsWith("/")) url = url.slice(0, -1);
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) {
    throw new CreditServiceError("Credit storage is not configured.");
  }
  return { url, key };
}

async function callCreditRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { url, key } = getSupabaseConfig();
  let response: Response;
  try {
    response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
    });
  } catch {
    throw new CreditServiceError("Credit storage is temporarily unavailable.");
  }

  const raw = await response.text();
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const message =
      parsed && typeof parsed === "object" && "message" in parsed &&
      typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : "Credit storage is temporarily unavailable.";
    throw new CreditServiceError(message.slice(0, 240));
  }
  return parsed as T;
}

function readNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeSnapshot(raw: unknown, ownerType: "user" | "guest"): CreditSnapshot {
  const data = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    balance: Math.max(0, readNumber(data.balance)),
    available: Math.max(0, readNumber(data.available)),
    held: Math.max(0, readNumber(data.held)),
    ownerType,
    bonusGrantedAt: typeof data.bonusGrantedAt === "string" ? data.bonusGrantedAt : null,
  };
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function normalizeCreditEmail(email: string | null | undefined): string | null {
  if (typeof email !== "string") return null;
  const value = email.trim().toLowerCase();
  return value && value.length <= 320 ? value : null;
}

export function userCreditOwnerKey(email: string): string {
  return `user:${sha256(email.trim().toLowerCase())}`;
}

export function guestCreditOwnerKey(cookieValue: string): string {
  return `guest:${sha256(cookieValue)}`;
}

function isValidGuestCookie(value: string | undefined): value is string {
  return Boolean(value && /^[A-Za-z0-9_-]{40,80}$/.test(value));
}

export async function ensureCreditAccount(params: {
  ownerKey: string;
  ownerType: "user" | "guest";
  email?: string | null;
}): Promise<CreditSnapshot> {
  const normalizedEmail = normalizeCreditEmail(params.email);
  const raw = await callCreditRpc<unknown>("cortex_credit_ensure_account", {
    p_owner_key: params.ownerKey,
    p_owner_type: params.ownerType,
    p_email: normalizedEmail,
  });
  return normalizeSnapshot(raw, params.ownerType);
}

export async function getCreditSnapshot(
  ownerKey: string,
  ownerType: "user" | "guest"
): Promise<CreditSnapshot> {
  const raw = await callCreditRpc<unknown>("cortex_credit_get_snapshot", {
    p_owner_key: ownerKey,
  });
  return normalizeSnapshot(raw, ownerType);
}

export async function resolveCreditIdentity(
  req: NextRequest,
  sessionEmail?: string | null
): Promise<CreditIdentity> {
  const email = normalizeCreditEmail(sessionEmail);
  if (email) {
    const ownerKey = userCreditOwnerKey(email);
    const snapshot = await ensureCreditAccount({ ownerKey, ownerType: "user", email });
    return {
      ownerKey,
      ownerType: "user",
      isGuest: false,
      email,
      shouldSetGuestCookie: false,
      snapshot,
    };
  }

  const storedCookie = req.cookies.get(CREDIT_GUEST_COOKIE)?.value;
  const guestCookie = isValidGuestCookie(storedCookie)
    ? storedCookie
    : randomBytes(32).toString("base64url");
  const ownerKey = guestCreditOwnerKey(guestCookie);
  const snapshot = await ensureCreditAccount({ ownerKey, ownerType: "guest" });
  return {
    ownerKey,
    ownerType: "guest",
    isGuest: true,
    guestCookie,
    shouldSetGuestCookie: guestCookie !== storedCookie,
    snapshot,
  };
}

export function withCreditCookie<T extends Response>(
  response: T,
  identity: CreditIdentity,
  secure = process.env.NODE_ENV === "production"
): T {
  if (!identity.shouldSetGuestCookie || !identity.guestCookie) return response;
  const parts = [
    `${CREDIT_GUEST_COOKIE}=${encodeURIComponent(identity.guestCookie)}`,
    "Path=/",
    "Max-Age=31536000",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (secure) parts.push("Secure");
  response.headers.append("Set-Cookie", parts.join("; "));
  return response;
}

export function creditsForTokens(totalTokens: number | null | undefined): number {
  const tokens = Number.isFinite(totalTokens) ? Math.max(0, Math.floor(totalTokens || 0)) : 0;
  return Math.round((tokens / TOKENS_PER_CREDIT) * 1_000) / 1_000;
}

function estimateTextTokens(value: string): number {
  let latinChars = 0;
  let cjkChars = 0;
  for (const char of value) {
    if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u3100-\u312f]/u.test(char)) {
      cjkChars += 1;
    } else {
      latinChars += 1;
    }
  }
  return Math.ceil(latinChars / 3) + cjkChars;
}

function estimateInputTokens(messages: unknown, systemPrompt?: string, tools?: unknown): number {
  let rawTokens = 0;
  if (typeof systemPrompt === "string") rawTokens += estimateTextTokens(systemPrompt);
  if (Array.isArray(messages)) {
    for (const message of messages) {
      if (!message || typeof message !== "object") continue;
      const record = message as Record<string, unknown>;
      rawTokens += 8; // role/message framing
      if (typeof record.content === "string") {
        rawTokens += estimateTextTokens(record.content);
      } else if (Array.isArray(record.content)) {
        for (const part of record.content) {
          if (!part || typeof part !== "object") continue;
          const piece = part as Record<string, unknown>;
          if (typeof piece.text === "string") rawTokens += estimateTextTokens(piece.text);
          if (piece.type === "image_url") rawTokens += 4_096;
        }
      }
      if (Array.isArray(record.tool_calls)) {
        rawTokens += estimateTextTokens(JSON.stringify(record.tool_calls));
      }
    }
  }
  if (tools !== undefined) {
    try {
      rawTokens += estimateTextTokens(JSON.stringify(tools));
    } catch {
      rawTokens += 512;
    }
  }
  // 25% headroom plus room for provider-side system framing and tokenization variance.
  return Math.max(256, Math.ceil(rawTokens * 1.25) + 512);
}

function ceilMilli(value: number): number {
  return Math.ceil(Math.max(0, value) * 1_000 - 1e-8) / 1_000;
}

export interface ChatReservationPlan {
  ok: boolean;
  code?: string;
  requiresSignIn?: boolean;
  maxTokens?: number;
  reservedAmount?: number;
  reservationKey?: string;
  snapshot?: CreditSnapshot;
  alreadySettled?: boolean;
}

export async function reserveChatCredits(params: {
  ownerKey: string;
  ownerType: "user" | "guest";
  requestId: string;
  messages: unknown;
  systemPrompt?: string;
  tools?: unknown;
  requestedMaxTokens: number;
  expiresInSeconds: number;
  maxCalls?: number;
}): Promise<ChatReservationPlan> {
  const reservationKey = `chat:${params.requestId}`;
  const inputBudget = estimateInputTokens(params.messages, params.systemPrompt, params.tools);
  const requested = Math.max(64, Math.min(131_072, Math.floor(params.requestedMaxTokens || 16_384)));
  const maxCalls = Math.max(1, Math.min(8, Math.floor(params.maxCalls || 1)));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const snapshot = await getCreditSnapshot(params.ownerKey, params.ownerType);
    const availableTokens = Math.floor(snapshot.available * TOKENS_PER_CREDIT);
    const affordableOutput = Math.floor((availableTokens - inputBudget * maxCalls) / maxCalls);
    const effectiveMaxTokens = Math.min(requested, affordableOutput);
    if (effectiveMaxTokens < 64) {
      return {
        ok: false,
        code: "CREDITS_INSUFFICIENT",
        requiresSignIn: params.ownerType === "guest",
        snapshot,
      };
    }

    const reserveAmount = ceilMilli(((inputBudget + effectiveMaxTokens) * maxCalls) / TOKENS_PER_CREDIT);
    const reserved = await reserveCredit({
      ownerKey: params.ownerKey,
      reservationKey,
      kind: "chat",
      amount: reserveAmount,
      expiresInSeconds: params.expiresInSeconds,
      metadata: { maxTokens: effectiveMaxTokens, inputBudgetTokens: inputBudget, maxCalls },
    });
    if (reserved.ok) {
      if (reserved.status === "settled") {
        return {
          ok: false,
          code: "CREDIT_REQUEST_ALREADY_SETTLED",
          requiresSignIn: params.ownerType === "guest",
          reservationKey,
          alreadySettled: true,
          snapshot,
        };
      }
      if (reserved.status === "released") {
        return { ok: false, code: "CREDIT_REQUEST_CLOSED", snapshot };
      }
      if (reserved.existing && reserved.status === "reserved") {
        return { ok: false, code: "CREDIT_REQUEST_IN_PROGRESS", snapshot };
      }
      return {
        ok: true,
        reservationKey,
        maxTokens: effectiveMaxTokens,
        reservedAmount: readNumber(reserved.reservedAmount, reserveAmount),
        snapshot: reserved.available === undefined
          ? snapshot
          : {
              ...snapshot,
              balance: readNumber(reserved.balance, snapshot.balance),
              available: readNumber(reserved.available, snapshot.available),
              held: readNumber(reserved.held, snapshot.held),
            },
      };
    }
    if (reserved.code !== "CREDITS_INSUFFICIENT" || attempt > 0) {
      return {
        ok: false,
        code: reserved.code || "CREDIT_RESERVATION_FAILED",
        requiresSignIn: reserved.code === "CREDITS_INSUFFICIENT" && params.ownerType === "guest",
        snapshot,
      };
    }
  }

  return { ok: false, code: "CREDITS_INSUFFICIENT", requiresSignIn: params.ownerType === "guest" };
}

export async function reserveCredit(params: {
  ownerKey: string;
  reservationKey: string;
  kind: "chat" | "image";
  amount: number;
  expiresInSeconds: number;
  metadata?: Record<string, unknown>;
}): Promise<CreditReservationResult> {
  const raw = await callCreditRpc<unknown>("cortex_credit_reserve", {
    p_owner_key: params.ownerKey,
    p_reservation_key: params.reservationKey,
    p_kind: params.kind,
    p_amount: Number(params.amount.toFixed(3)),
    p_expires_seconds: params.expiresInSeconds,
    p_metadata: params.metadata || {},
  });
  return (raw && typeof raw === "object" ? raw : {}) as CreditReservationResult;
}

export async function settleCreditReservation(params: {
  reservationKey: string;
  actualAmount: number;
  result?: unknown;
  metadata?: Record<string, unknown>;
}): Promise<CreditReservationResult> {
  return callCreditRpc<CreditReservationResult>("cortex_credit_settle", {
    p_reservation_key: params.reservationKey,
    p_actual_amount: Number(Math.max(0, params.actualAmount).toFixed(3)),
    p_result: params.result ?? null,
    p_metadata: params.metadata || {},
  });
}

export async function releaseCreditReservation(
  reservationKey: string,
  reason = "request_failed"
): Promise<void> {
  await callCreditRpc<unknown>("cortex_credit_release", {
    p_reservation_key: reservationKey,
    p_reason: reason,
  });
}

export async function addAdminCredits(params: {
  ownerKey: string;
  amount: number;
  operationId: string;
  reason: string;
  adminEmail: string;
}): Promise<{ ok: boolean; existing?: boolean }> {
  const raw = await callCreditRpc<unknown>("cortex_credit_admin_adjust", {
    p_owner_key: params.ownerKey,
    p_amount: Number(params.amount.toFixed(3)),
    p_operation_id: params.operationId,
    p_reason: params.reason,
    p_admin_email: normalizeCreditEmail(params.adminEmail),
  });
  const data = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { ok: data.ok === true, existing: data.existing === true };
}

function internalSigningSecret(): string {
  return (
    process.env.CREDIT_SIGNING_SECRET?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.NEXTAUTH_SECRET?.trim() ||
    ""
  );
}

function isValidOwnerKey(value: string): boolean {
  return /^(?:user|guest):[a-f0-9]{64}$/.test(value);
}

function isValidOperationId(value: string): boolean {
  return /^[A-Za-z0-9:_-]{1,200}$/.test(value);
}

export function createInternalCreditHeaders(
  ownerKey: string,
  operationId: string
): Record<string, string> {
  const secret = internalSigningSecret();
  if (!secret || !isValidOwnerKey(ownerKey) || !isValidOperationId(operationId)) {
    throw new CreditServiceError("Internal credit context is not configured.");
  }
  const signature = createHmac("sha256", secret)
    .update(`${ownerKey}\n${operationId}`, "utf8")
    .digest("hex");
  return {
    "x-cortex-credit-owner": ownerKey,
    "x-cortex-credit-operation": operationId,
    "x-cortex-credit-signature": signature,
  };
}

export function readInternalCreditHeaders(
  headers: Headers
): { ownerKey: string; operationId: string } | null {
  const ownerKey = (headers.get("x-cortex-credit-owner") || "").trim();
  const operationId = (headers.get("x-cortex-credit-operation") || "").trim();
  const supplied = (headers.get("x-cortex-credit-signature") || "").trim();
  const secret = internalSigningSecret();
  if (!secret || !isValidOwnerKey(ownerKey) || !isValidOperationId(operationId) || !/^[a-f0-9]{64}$/.test(supplied)) {
    return null;
  }
  const expected = createHmac("sha256", secret)
    .update(`${ownerKey}\n${operationId}`, "utf8")
    .digest("hex");
  const left = Buffer.from(supplied, "hex");
  const right = Buffer.from(expected, "hex");
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  return { ownerKey, operationId };
}

export function isValidCreditRequestId(value: string): boolean {
  return /^[A-Za-z0-9:_-]{1,200}$/.test(value);
}
