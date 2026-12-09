import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'crypto';
import { DEFAULT_CORTEX_MODEL, toPublicModelId } from '@/lib/model-catalog';
import { createChatJob, isJobStoreConfigured } from '@/lib/chat-jobs-store';
import { UpstreamMessage, sanitizeVendorError } from '@/lib/llm-upstream';
import { runChatJob } from '@/lib/chat-job-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const PROXY_PREFIX = '/api/images/proxy?t=';

function sanitizeImageContext(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as Record<string, unknown>;
  const proxyRefs = Array.isArray(src.proxyRefs)
    ? src.proxyRefs
        .filter((u): u is string => typeof u === 'string' && u.startsWith(PROXY_PREFIX))
        .slice(0, 5)
    : [];
  const previous =
    typeof src.previousImageUrl === 'string' && src.previousImageUrl.startsWith(PROXY_PREFIX)
      ? src.previousImageUrl
      : undefined;
  return {
    proxyRefs,
    useMessageImages: src.useMessageImages === true,
    previousImageUrl: previous,
    ratioOverride: typeof src.ratioOverride === 'string' ? src.ratioOverride : undefined,
    sizeOverride: typeof src.sizeOverride === 'string' ? src.sizeOverride : undefined,
    forceEditAttached: src.forceEditAttached === true,
  };
}

export async function POST(req: NextRequest) {
  if (!isJobStoreConfigured()) {
    return NextResponse.json(
      { error: 'Background jobs are not configured; use direct streaming.' },
      { status: 501 }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const messages = Array.isArray(body.messages) ? (body.messages as UpstreamMessage[]) : [];
  if (messages.length === 0) {
    return NextResponse.json({ error: 'Messages array is required.' }, { status: 400 });
  }

  const requestedModel =
    (typeof body.model === 'string' ? body.model.trim() : '') || DEFAULT_CORTEX_MODEL;
  const publicRequestedModel = toPublicModelId(requestedModel);
  const origin = req.nextUrl.origin || req.headers.get('origin') || 'https://www.askcortex.cyou';

  // Only these fields are persisted, so a job can be resumed by any worker later.
  const payload = {
    model: requestedModel,
    messages,
    systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : undefined,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
    maxTokens: typeof body.maxTokens === 'number' ? body.maxTokens : undefined,
    reasoningEffort: typeof body.reasoningEffort === 'string' ? body.reasoningEffort : undefined,
    tools: Array.isArray(body.tools) ? body.tools : undefined,
    toolChoice: body.toolChoice,
    imageContext: sanitizeImageContext(body.imageContext),
  };

  const workerId = crypto.randomUUID();
  let created: { id: string; token: string; existing: boolean };
  try {
    created = await createChatJob({
      model: publicRequestedModel,
      payload,
      workerId,
      id: typeof body.jobId === 'string' ? body.jobId : undefined,
      token: typeof body.token === 'string' ? body.token : undefined,
    });
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
    if (code === 'JOB_CONFLICT') {
      return NextResponse.json({ error: 'Job id is already in use.' }, { status: 409 });
    }
    return NextResponse.json(
      { error: sanitizeVendorError(err instanceof Error ? err.message : 'Could not enqueue job.') },
      { status: 500 }
    );
  }

  const jobId = created.id;
  if (!created.existing) {
    after(async () => {
      try {
        await runChatJob({ jobId, workerId, origin });
      } catch {
        // The database sweeper revives the job if this worker dies.
      }
    });
  }

  return NextResponse.json(
    {
      id: created.id,
      token: created.token,
      status: 'queued',
      model: publicRequestedModel,
    },
    {
      status: 202,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    }
  );
}
