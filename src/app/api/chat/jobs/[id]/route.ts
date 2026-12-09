import { NextRequest, NextResponse } from 'next/server';
import {
  ChatJobRow,
  JOB_STALE_MS,
  getChatJobLite,
  isJobStoreConfigured,
  isValidJobId,
  updateChatJob,
  verifyAccessToken,
} from '@/lib/chat-jobs-store';
import { tryResumeJob } from '@/lib/chat-job-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' };

function extractToken(req: NextRequest): string {
  return (req.headers.get('x-job-token') || req.nextUrl.searchParams.get('token') || '').trim();
}

function parseOffset(raw: string | null): number {
  const n = Number(raw ?? '0');
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isJobStoreConfigured()) {
    return NextResponse.json({ error: 'Job store unavailable.' }, { status: 501 });
  }

  const { id } = await context.params;
  if (!isValidJobId(id)) {
    return NextResponse.json({ error: 'Invalid job ID.' }, { status: 400 });
  }

  const token = extractToken(req);
  if (!token) {
    return NextResponse.json({ error: 'Missing job token.' }, { status: 401 });
  }

  let job: ChatJobRow | null;
  try {
    job = await getChatJobLite(id);
  } catch {
    // Transient store problem: the client keeps polling instead of giving up.
    return NextResponse.json({ error: 'Job store temporarily unavailable.' }, { status: 503 });
  }
  if (!job) {
    return NextResponse.json({ error: 'Job not found.' }, { status: 404 });
  }
  if (!verifyAccessToken(token, job.access_token_hash)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 });
  }

  let status = job.status;
  let error = job.error;
  let errorCode = job.error_code;
  let statusNote = job.status_note;

  // An active job whose worker stopped writing is revived, never reported as failed.
  if (status === 'queued' || status === 'running') {
    const beat = Math.max(Date.parse(job.updated_at) || 0, Date.parse(job.heartbeat_at || '') || 0);
    if (Date.now() - beat > JOB_STALE_MS) {
      try {
        const outcome = await tryResumeJob(job.id, req.nextUrl.origin);
        if (outcome === 'exhausted') {
          status = 'error';
          error = 'The background worker stopped responding. Please retry or switch to max.';
          errorCode = 'JOB_STALE';
        } else if (outcome === 'claimed') {
          statusNote = 'Resuming...';
        }
      } catch {
        // The next poll (or the sweeper) tries again.
      }
    }
  }

  const fullContent = job.content || '';
  const fullReasoning = job.reasoning || '';
  const images = Array.isArray(job.generated_images) ? (job.generated_images as unknown[]) : [];
  const cOffRaw = parseOffset(req.nextUrl.searchParams.get('cOff'));
  const rOffRaw = parseOffset(req.nextUrl.searchParams.get('rOff'));
  const iOffRaw = parseOffset(req.nextUrl.searchParams.get('iOff'));

  // A client that is ahead of the server (text was rewound) gets the full text again.
  const contentReset = cOffRaw > fullContent.length;
  const reasoningReset = rOffRaw > fullReasoning.length;
  const imagesReset = iOffRaw > images.length;
  const cOff = contentReset ? 0 : cOffRaw;
  const rOff = reasoningReset ? 0 : rOffRaw;
  const iOff = imagesReset ? 0 : iOffRaw;
  const isActive = status === 'queued' || status === 'running';

  return NextResponse.json(
    {
      id: job.id,
      status,
      model: job.model,
      statusNote,
      contentDelta: fullContent.slice(cOff),
      contentReset,
      contentLength: fullContent.length,
      reasoningDelta: fullReasoning.slice(rOff),
      reasoningReset,
      reasoningLength: fullReasoning.length,
      thinkingDurationMs: job.thinking_duration_ms || 0,
      toolCalls: job.tool_calls ?? null,
      toolExecutions: Array.isArray(job.tool_executions) ? job.tool_executions : [],
      generatedImages: images.slice(iOff),
      imagesReset,
      imageGen: isActive ? job.image_gen ?? null : null,
      usage: job.usage ?? null,
      finishReason: job.finish_reason,
      error,
      errorCode,
      retryCount: job.retry_count || 0,
      attempts: job.attempts ?? 0,
      updatedAt: job.updated_at,
    },
    { headers: NO_STORE }
  );
}

export async function DELETE(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isJobStoreConfigured()) {
    return NextResponse.json({ error: 'Job store unavailable.' }, { status: 501 });
  }

  const { id } = await context.params;
  if (!isValidJobId(id)) {
    return NextResponse.json({ error: 'Invalid job ID.' }, { status: 400 });
  }

  const token = extractToken(req);
  if (!token) {
    return NextResponse.json({ error: 'Missing job token.' }, { status: 401 });
  }

  let job: ChatJobRow | null;
  try {
    job = await getChatJobLite(id);
  } catch {
    return NextResponse.json({ error: 'Job store temporarily unavailable.' }, { status: 503 });
  }
  if (!job) {
    return NextResponse.json({ error: 'Job not found.' }, { status: 404 });
  }
  if (!verifyAccessToken(token, job.access_token_hash)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 403 });
  }

  await updateChatJob(job.id, { cancel_requested: true });

  return NextResponse.json({ id: job.id, cancelled: true }, { headers: NO_STORE });
}
