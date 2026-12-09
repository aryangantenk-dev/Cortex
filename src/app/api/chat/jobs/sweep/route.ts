import { NextRequest, NextResponse, after } from 'next/server';
import {
  JOB_STALE_MS,
  getInternalKey,
  isJobStoreConfigured,
  isValidJobId,
  listStaleJobs,
  purgeExpiredJobs,
  safeEqual,
} from '@/lib/chat-jobs-store';
import { tryResumeJob } from '@/lib/chat-job-runner';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Revives orphaned background jobs. Called by the database sweeper (pg_cron + pg_net) and by
 * a worker that hands its job to a fresh invocation. Guarded by a shared secret.
 */
export async function POST(req: NextRequest) {
  if (!isJobStoreConfigured()) {
    return NextResponse.json({ error: 'Job store unavailable.' }, { status: 501 });
  }

  const provided = (req.headers.get('x-sweep-key') || '').trim();
  const expected = await getInternalKey();
  if (!expected || !provided || !safeEqual(provided, expected)) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  let body: { id?: unknown } = {};
  try {
    body = (await req.json()) as { id?: unknown };
  } catch {
    body = {};
  }

  const origin = req.nextUrl.origin;
  const ids =
    typeof body.id === 'string' && isValidJobId(body.id)
      ? [body.id]
      : await listStaleJobs(JOB_STALE_MS, 6);

  const results: Record<string, string> = {};
  for (const id of ids) {
    try {
      results[id] = await tryResumeJob(id, origin);
    } catch {
      results[id] = 'error';
    }
  }

  after(async () => {
    try {
      await purgeExpiredJobs();
    } catch {
      // best effort
    }
  });

  return NextResponse.json({ ok: true, results }, { status: 202, headers: { 'Cache-Control': 'no-store' } });
}
