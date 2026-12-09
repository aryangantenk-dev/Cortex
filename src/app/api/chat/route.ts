import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "../../../../auth";
import { DEFAULT_CORTEX_MODEL } from "@/lib/model-catalog";
import {
  CreditServiceError,
  creditsForTokens,
  releaseCreditReservation,
  reserveChatCredits,
  resolveCreditIdentity,
  settleCreditReservation,
  withCreditCookie,
} from "@/lib/credits";
import {
  UpstreamMessage,
  runUpstreamTurnWithRecovery,
  sanitizeVendorError,
} from "@/lib/llm-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  let payload: {
    model?: string;
    messages?: UpstreamMessage[];
    systemPrompt?: string;
    temperature?: number;
    maxTokens?: number;
    reasoningEffort?: string;
    tools?: unknown[];
    toolChoice?: unknown;
    creditRequestId?: string;
  };

  try {
    payload = (await req.json()) as typeof payload;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON request body." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  if (messages.length === 0) {
    return new Response(JSON.stringify({ error: "Messages array is required." }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  let sessionEmail: string | null = null;
  try {
    sessionEmail = (await auth())?.user?.email ?? null;
  } catch {
    // Guest requests remain available if optional OAuth configuration is absent.
  }

  let identity;
  let reservation;
  try {
    identity = await resolveCreditIdentity(req, sessionEmail);
    const requestId =
      typeof payload.creditRequestId === "string" &&
      /^[A-Za-z0-9:_-]{1,200}$/.test(payload.creditRequestId)
        ? payload.creditRequestId
        : crypto.randomUUID();
    reservation = await reserveChatCredits({
      ownerKey: identity.ownerKey,
      ownerType: identity.ownerType,
      requestId,
      messages,
      systemPrompt: payload.systemPrompt,
      tools: payload.tools,
      requestedMaxTokens:
        typeof payload.maxTokens === "number" && Number.isFinite(payload.maxTokens)
          ? payload.maxTokens
          : 16_384,
      expiresInSeconds: 20 * 60,
    });
  } catch (error) {
    const message = error instanceof CreditServiceError
      ? error.message
      : "Credit service is temporarily unavailable.";
    return NextResponse.json(
      { error: message, code: "CREDIT_SERVICE_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  if (!reservation.ok || !reservation.reservationKey || !reservation.maxTokens) {
    const status = reservation.code === "CREDITS_INSUFFICIENT" ? 402 : 409;
    const response = NextResponse.json(
      {
        error: reservation.code === "CREDITS_INSUFFICIENT"
          ? "Not enough credits to start this request."
          : "This credit request could not be started. Please retry.",
        code: reservation.code || "CREDIT_RESERVATION_FAILED",
        requiresSignIn: Boolean(reservation.requiresSignIn),
        available: reservation.snapshot?.available,
      },
      { status, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
    return withCreditCookie(
      response,
      identity,
      req.nextUrl.protocol === "https:" || process.env.NODE_ENV === "production"
    );
  }

  const creditReservationKey = reservation.reservationKey;
  const effectiveMaxTokens = reservation.maxTokens;
  const requestedModel = (payload.model || DEFAULT_CORTEX_MODEL).trim() || DEFAULT_CORTEX_MODEL;
  const referer = req.headers.get("origin") || "https://www.askcortex.cyou";
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (obj: Record<string, unknown>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          closed = true;
        }
      };

      const keepAlive = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: keepalive\n\n`));
        } catch {
          closed = true;
        }
      }, 12_000);

      let settlementAttempted = false;
      try {
        const result = await runUpstreamTurnWithRecovery({
          model: requestedModel,
          messages,
          systemPrompt: payload.systemPrompt,
          temperature: payload.temperature,
          maxTokens: effectiveMaxTokens,
          reasoningEffort: payload.reasoningEffort,
          tools: payload.tools,
          toolChoice: payload.toolChoice,
          signal: req.signal,
          deadlineMs: Date.now() + 270_000,
          referer,
          callbacks: {
            onContentDelta: (delta) => {
              send({ type: "content", content: delta, delta });
            },
            onReasoningDelta: (delta) => {
              send({ type: "reasoning", reasoning: delta, delta });
            },
            onStatus: (note, meta) => {
              send({ type: "status", note, statusNote: note, model: meta?.model, retryCount: meta?.retryCount });
            },
            onModelResolved: (effectiveModel, note) => {
              send({ type: "model", model: effectiveModel, note });
            },
          },
        });

        let usageWithCredits: (NonNullable<typeof result.usage> & { credits?: number }) | undefined = result.usage ?? undefined;
        if (result.usage) {
          const measuredTokens =
            result.usage.totalTokens || result.usage.promptTokens + result.usage.completionTokens;
          const tokenCharge = creditsForTokens(measuredTokens);
          settlementAttempted = true;
          const settlement = await settleCreditReservation({
            reservationKey: creditReservationKey,
            actualAmount: tokenCharge,
            metadata: { totalTokens: measuredTokens, model: result.model },
          });
          if (!settlement.ok || settlement.chargedAmount === undefined) {
            throw new CreditServiceError("Credit settlement could not be completed.");
          }
          usageWithCredits = { ...result.usage, credits: settlement.chargedAmount };
        }

        if (result.toolCalls.length > 0) {
          send({ type: "tool_calls", tool_calls: result.toolCalls, toolCalls: result.toolCalls });
        }
        if (usageWithCredits) {
          send({ type: "usage", usage: usageWithCredits });
        }
        send({
          type: "done",
          model: result.model,
          requestedModel: result.requestedModel,
          routedToVision: result.routedToVision,
          finishReason: result.finishReason,
          thinkingDurationMs: result.thinkingDurationMs,
          statusNote: result.statusNote,
          usage: usageWithCredits,
        });
        if (!closed) {
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        }
      } catch (err) {
        if (!(err instanceof DOMException && err.name === "AbortError")) {
          const code =
            err && typeof err === "object" && "code" in err
              ? String((err as { code?: unknown }).code || "UPSTREAM_ERROR")
              : "UPSTREAM_ERROR";
          const message = sanitizeVendorError(
            err instanceof Error ? err.message : "An unexpected error occurred."
          );
          send({ type: "error", error: message, code });
        }
      } finally {
        if (!settlementAttempted) {
          await releaseCreditReservation(creditReservationKey, "chat_no_usage_or_failed")
            .catch(() => undefined);
        }
        clearInterval(keepAlive);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
  });

  const response = new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
  return withCreditCookie(
    response,
    identity,
    req.nextUrl.protocol === "https:" || process.env.NODE_ENV === "production"
  );
}
