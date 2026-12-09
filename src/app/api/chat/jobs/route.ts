import { NextRequest, NextResponse, after } from "next/server";
import crypto from "node:crypto";
import { auth } from "../../../../../auth";
import { DEFAULT_CORTEX_MODEL, toPublicModelId } from "@/lib/model-catalog";
import {
  CreditServiceError,
  releaseCreditReservation,
  reserveChatCredits,
  resolveCreditIdentity,
  withCreditCookie,
} from "@/lib/credits";
import {
  createChatJob,
  getChatJobLite,
  isJobStoreConfigured,
  isValidJobId,
  verifyAccessToken,
} from "@/lib/chat-jobs-store";
import { UpstreamMessage, sanitizeVendorError } from "@/lib/llm-upstream";
import { runChatJob } from "@/lib/chat-job-runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const PROXY_PREFIX = "/api/images/proxy?t=";

function sanitizeImageContext(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const src = raw as Record<string, unknown>;
  const proxyRefs = Array.isArray(src.proxyRefs)
    ? src.proxyRefs
        .filter((u): u is string => typeof u === "string" && u.startsWith(PROXY_PREFIX))
        .slice(0, 5)
    : [];
  const previous =
    typeof src.previousImageUrl === "string" && src.previousImageUrl.startsWith(PROXY_PREFIX)
      ? src.previousImageUrl
      : undefined;
  return {
    proxyRefs,
    useMessageImages: src.useMessageImages === true,
    previousImageUrl: previous,
    ratioOverride: typeof src.ratioOverride === "string" ? src.ratioOverride : undefined,
    sizeOverride: typeof src.sizeOverride === "string" ? src.sizeOverride : undefined,
    forceEditAttached: src.forceEditAttached === true,
  };
}

function withNoStore(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "no-store, max-age=0");
  return response;
}

export async function POST(req: NextRequest) {
  if (!isJobStoreConfigured()) {
    return NextResponse.json(
      { error: "Background jobs are not configured; use direct streaming." },
      { status: 501 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const messages = Array.isArray(body.messages) ? (body.messages as UpstreamMessage[]) : [];
  if (messages.length === 0) {
    return NextResponse.json({ error: "Messages array is required." }, { status: 400 });
  }

  const requestedId = typeof body.jobId === "string" && isValidJobId(body.jobId)
    ? body.jobId.trim().toLowerCase()
    : undefined;
  const suppliedToken = typeof body.token === "string" ? body.token.trim() : "";

  // A retried create request with the same opaque job token returns the existing job and
  // must not reserve or charge credits a second time.
  if (requestedId) {
    try {
      const existing = await getChatJobLite(requestedId);
      if (existing) {
        if (!suppliedToken || !verifyAccessToken(suppliedToken, existing.access_token_hash)) {
          return NextResponse.json({ error: "Job id is already in use." }, { status: 409 });
        }
        return withNoStore(
          NextResponse.json(
            {
              id: existing.id,
              token: suppliedToken,
              status: existing.status,
              model: existing.model,
            },
            { status: 202 }
          )
        );
      }
    } catch {
      return NextResponse.json(
        { error: "Job store temporarily unavailable." },
        { status: 503 }
      );
    }
  }

  const requestedModel =
    (typeof body.model === "string" ? body.model.trim() : "") || DEFAULT_CORTEX_MODEL;
  const publicRequestedModel = toPublicModelId(requestedModel);
  const origin = req.nextUrl.origin || req.headers.get("origin") || "https://www.askcortex.cyou";
  const jobId = requestedId || crypto.randomUUID();

  let sessionEmail: string | null = null;
  try {
    sessionEmail = (await auth())?.user?.email ?? null;
  } catch {
    // Guest requests remain available if optional OAuth configuration is absent.
  }

  let identity;
  let plan;
  try {
    identity = await resolveCreditIdentity(req, sessionEmail);
    plan = await reserveChatCredits({
      ownerKey: identity.ownerKey,
      ownerType: identity.ownerType,
      requestId: jobId,
      messages,
      systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt : undefined,
      tools: Array.isArray(body.tools) ? body.tools : undefined,
      requestedMaxTokens:
        typeof body.maxTokens === "number" && Number.isFinite(body.maxTokens)
          ? body.maxTokens
          : 16_384,
      expiresInSeconds: 3 * 60 * 60,
      maxCalls: 6,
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

  if (!plan.ok || !plan.reservationKey || !plan.maxTokens) {
    const status = plan.code === "CREDITS_INSUFFICIENT" ? 402 : 409;
    const response = NextResponse.json(
      {
        error: plan.code === "CREDITS_INSUFFICIENT"
          ? "Not enough credits to start this request."
          : "This credit request could not be started. Please retry.",
        code: plan.code || "CREDIT_RESERVATION_FAILED",
        requiresSignIn: Boolean(plan.requiresSignIn),
        available: plan.snapshot?.available,
      },
      { status, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
    return withCreditCookie(
      response,
      identity,
      req.nextUrl.protocol === "https:" || process.env.NODE_ENV === "production"
    );
  }

  const creditReservationKey = plan.reservationKey;
  const workerId = crypto.randomUUID();
  const payload = {
    model: requestedModel,
    messages,
    systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt : undefined,
    temperature: typeof body.temperature === "number" ? body.temperature : undefined,
    maxTokens: plan.maxTokens,
    reasoningEffort: typeof body.reasoningEffort === "string" ? body.reasoningEffort : undefined,
    tools: Array.isArray(body.tools) ? body.tools : undefined,
    toolChoice: body.toolChoice,
    imageContext: sanitizeImageContext(body.imageContext),
    // Added only by this authenticated server route; never accept a client-supplied owner.
    billingOwnerKey: identity.ownerKey,
  };

  let created: { id: string; token: string; existing: boolean };
  try {
    created = await createChatJob({
      model: publicRequestedModel,
      payload,
      workerId,
      id: jobId,
      token: suppliedToken || undefined,
    });
  } catch (err) {
    await releaseCreditReservation(creditReservationKey, "job_create_failed").catch(() => undefined);
    const code = err && typeof err === "object" && "code" in err
      ? String((err as { code?: unknown }).code)
      : "";
    if (code === "JOB_CONFLICT") {
      return NextResponse.json({ error: "Job id is already in use." }, { status: 409 });
    }
    return NextResponse.json(
      { error: sanitizeVendorError(err instanceof Error ? err.message : "Could not enqueue job.") },
      { status: 500 }
    );
  }

  if (!created.existing) {
    after(async () => {
      try {
        await runChatJob({ jobId: created.id, workerId, origin });
      } catch {
        // The database sweeper revives the job if this worker dies.
      }
    });
  }

  const response = NextResponse.json(
    {
      id: created.id,
      token: created.token,
      status: "queued",
      model: publicRequestedModel,
    },
    { status: 202, headers: { "Cache-Control": "no-store, max-age=0" } }
  );
  return withCreditCookie(
    response,
    identity,
    req.nextUrl.protocol === "https:" || process.env.NODE_ENV === "production"
  );
}
