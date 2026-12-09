import { NextRequest } from "next/server";
import { DEFAULT_CORTEX_MODEL } from "@/lib/model-catalog";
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

      try {
        const result = await runUpstreamTurnWithRecovery({
          model: requestedModel,
          messages,
          systemPrompt: payload.systemPrompt,
          temperature: payload.temperature,
          maxTokens: payload.maxTokens ?? 16384,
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

        if (result.toolCalls.length > 0) {
          send({ type: "tool_calls", tool_calls: result.toolCalls, toolCalls: result.toolCalls });
        }
        if (result.usage) {
          send({ type: "usage", usage: result.usage });
        }
        send({
          type: "done",
          model: result.model,
          requestedModel: result.requestedModel,
          routedToVision: result.routedToVision,
          finishReason: result.finishReason,
          thinkingDurationMs: result.thinkingDurationMs,
          statusNote: result.statusNote,
          usage: result.usage,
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

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
