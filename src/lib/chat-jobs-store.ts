import crypto from 'crypto';

export type ChatJobStatus =
  | 'queued'
  | 'running'
  | 'awaiting_tools'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface ChatJobRow {
  id: string;
  access_token_hash: string;
  model: string;
  status: ChatJobStatus;
  status_note: string | null;
  content: string;
  reasoning: string;
  thinking_duration_ms: number;
  tool_calls: unknown;
  tool_executions: unknown;
  usage: unknown;
  finish_reason: string | null;
  error: string | null;
  error_code: string | null;
  retry_count: number;
  cancel_requested: boolean;
  created_at: string;
  updated_at: string;
  expires_at: string;
  payload?: unknown;
  checkpoint?: unknown;
  generated_images?: unknown;
  image_gen?: unknown;
  heartbeat_at?: string | null;
  worker_id?: string | null;
  attempts?: number;
}

export interface JobPatch {
  model?: string;
  status?: ChatJobStatus;
  status_note?: string | null;
  content?: string;
  reasoning?: string;
  thinking_duration_ms?: number;
  tool_calls?: unknown;
  tool_executions?: unknown;
  usage?: unknown;
  finish_reason?: string | null;
  error?: string | null;
  error_code?: string | null;
  retry_count?: number;
  cancel_requested?: boolean;
  payload?: unknown;
  checkpoint?: unknown;
  generated_images?: unknown;
  image_gen?: unknown;
  heartbeat_at?: string;
  updated_at?: string;
  worker_id?: string | null;
  attempts?: number;
}

/** A queued/running job whose worker wrote nothing for this long is treated as orphaned. */
export const JOB_STALE_MS = 45_000;
/** How many times one job may be dispatched (first run plus resumes) before it fails for good. */
export const MAX_JOB_ATTEMPTS = 8;
export const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

const JOB_TTL_MS = 3 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

// Every column except the (potentially large) payload and checkpoint.
const LITE_COLUMNS = [
  'id',
  'access_token_hash',
  'model',
  'status',
  'status_note',
  'content',
  'reasoning',
  'thinking_duration_ms',
  'tool_calls',
  'tool_executions',
  'usage',
  'finish_reason',
  'error',
  'error_code',
  'retry_count',
  'cancel_requested',
  'created_at',
  'updated_at',
  'expires_at',
  'generated_images',
  'image_gen',
  'heartbeat_at',
  'worker_id',
  'attempts',
].join(',');

export function isValidJobId(id: string): boolean {
  return UUID_RE.test((id || '').trim());
}

export function isJobStoreConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

function getSupabaseConfig(): { url: string; key: string } {
  let url = (process.env.SUPABASE_URL || '').trim();
  while (url.endsWith('/')) url = url.slice(0, -1);
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) {
    throw new Error('Background job store is not configured.');
  }
  return { url, key };
}

export function hashAccessToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

export function verifyAccessToken(token: string, expectedHash: string): boolean {
  if (!token || !expectedHash) return false;
  return safeEqual(hashAccessToken(token), expectedHash);
}

export function generateJobToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function headers(key: string, extra?: Record<string, string>): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

function enc(value: string): string {
  return encodeURIComponent(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Inserts a new job. The client may supply its own id and token, which makes a retried
 * create request idempotent (same id + same token returns the existing job).
 */
export async function createChatJob(params: {
  model: string;
  payload: unknown;
  workerId: string;
  id?: string;
  token?: string;
}): Promise<{ id: string; token: string; existing: boolean }> {
  const { url, key } = getSupabaseConfig();
  const id =
    params.id && isValidJobId(params.id) ? params.id.trim().toLowerCase() : crypto.randomUUID();
  const token = params.token && TOKEN_RE.test(params.token) ? params.token : generateJobToken();
  const nowIso = new Date().toISOString();

  const row = {
    id,
    access_token_hash: hashAccessToken(token),
    model: params.model,
    status: 'queued',
    status_note: null,
    content: '',
    reasoning: '',
    thinking_duration_ms: 0,
    tool_calls: null,
    tool_executions: [],
    usage: null,
    finish_reason: null,
    error: null,
    error_code: null,
    retry_count: 0,
    cancel_requested: false,
    payload: params.payload,
    checkpoint: null,
    generated_images: [],
    image_gen: null,
    heartbeat_at: nowIso,
    worker_id: params.workerId,
    attempts: 1,
    updated_at: nowIso,
    expires_at: new Date(Date.now() + JOB_TTL_MS).toISOString(),
  };

  const res = await fetch(`${url}/rest/v1/cortex_chat_jobs?on_conflict=id&select=id`, {
    method: 'POST',
    headers: headers(key, { Prefer: 'return=representation,resolution=ignore-duplicates' }),
    body: JSON.stringify(row),
    cache: 'no-store',
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Failed to create job (${res.status}): ${txt.slice(0, 180)}`);
  }

  const created = (await res.json().catch(() => [])) as unknown;
  if (Array.isArray(created) && created.length > 0) {
    if (Math.random() < 0.25) {
      void purgeExpiredJobs().catch(() => {});
    }
    return { id, token, existing: false };
  }

  const existing = await getChatJobLite(id);
  if (existing && verifyAccessToken(token, existing.access_token_hash)) {
    return { id, token, existing: true };
  }
  throw Object.assign(new Error('Job id is already in use.'), { code: 'JOB_CONFLICT' });
}

/** Full row including payload and checkpoint (used by the worker). Throws when the store is unreachable. */
export async function getChatJob(id: string): Promise<ChatJobRow | null> {
  if (!isValidJobId(id)) return null;
  const { url, key } = getSupabaseConfig();
  const res = await fetch(`${url}/rest/v1/cortex_chat_jobs?id=eq.${enc(id)}&limit=1`, {
    method: 'GET',
    headers: headers(key),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`Job store read failed (${res.status}).`);
  const rows = (await res.json()) as ChatJobRow[];
  return rows[0] ?? null;
}

/** Row without payload/checkpoint (used for polling). Throws when the store is unreachable. */
export async function getChatJobLite(id: string): Promise<ChatJobRow | null> {
  if (!isValidJobId(id)) return null;
  const { url, key } = getSupabaseConfig();
  const res = await fetch(
    `${url}/rest/v1/cortex_chat_jobs?id=eq.${enc(id)}&select=${LITE_COLUMNS}&limit=1`,
    { method: 'GET', headers: headers(key), cache: 'no-store' }
  );
  if (!res.ok) throw new Error(`Job store read failed (${res.status}).`);
  const rows = (await res.json()) as ChatJobRow[];
  return rows[0] ?? null;
}

/** Unowned patch, used for cancel requests. */
export async function updateChatJob(id: string, patch: JobPatch): Promise<boolean> {
  if (!isValidJobId(id)) return false;
  const { url, key } = getSupabaseConfig();
  try {
    const res = await fetch(`${url}/rest/v1/cortex_chat_jobs?id=eq.${enc(id)}`, {
      method: 'PATCH',
      headers: headers(key, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      cache: 'no-store',
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Patch applied only while the job is still active (used to fail orphaned jobs). */
export async function finalizeJobUnowned(id: string, patch: JobPatch): Promise<void> {
  if (!isValidJobId(id)) return;
  const { url, key } = getSupabaseConfig();
  try {
    await fetch(`${url}/rest/v1/cortex_chat_jobs?id=eq.${enc(id)}&status=in.(queued,running)`, {
      method: 'PATCH',
      headers: headers(key, { Prefer: 'return=minimal' }),
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
      cache: 'no-store',
    });
  } catch {
    // best effort
  }
}

/**
 * Patch applied only if this worker still owns the job and the job is still active.
 * ok = written, lost = another worker owns it / job already finished, error = request failed.
 * Every successful write also refreshes the heartbeat.
 */
export async function patchJobOwned(
  id: string,
  workerId: string,
  patch: JobPatch,
  terminal = false
): Promise<'ok' | 'lost' | 'error'> {
  if (!isValidJobId(id)) return 'lost';
  const { url, key } = getSupabaseConfig();
  const nowIso = new Date().toISOString();
  const hasContentKeys = Object.keys(patch).some((k) => k !== 'heartbeat_at');
  const body: Record<string, unknown> = {
    heartbeat_at: nowIso,
    ...(hasContentKeys ? { updated_at: nowIso } : {}),
    ...patch,
  };
  const query = `id=eq.${enc(id)}&worker_id=eq.${enc(workerId)}&status=in.(queued,running)&select=id`;
  const maxAttempts = terminal ? 3 : 1;
  let last: 'ok' | 'lost' | 'error' = 'error';

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const res = await fetch(`${url}/rest/v1/cortex_chat_jobs?${query}`, {
        method: 'PATCH',
        headers: headers(key, { Prefer: 'return=representation' }),
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (res.ok) {
        const rows = (await res.json().catch(() => [])) as unknown;
        return Array.isArray(rows) && rows.length > 0 ? 'ok' : 'lost';
      }
      last = 'error';
    } catch {
      last = 'error';
    }
    if (attempt + 1 < maxAttempts) await sleep(150 * (attempt + 1));
  }
  return last;
}

/**
 * Atomically takes over an orphaned job (stale heartbeat). Only one caller can win.
 */
export async function claimStaleJob(
  id: string,
  newWorkerId: string,
  staleMs: number
): Promise<{ result: 'claimed' | 'busy' | 'exhausted' | 'gone'; attempts: number }> {
  const row = await getChatJobLite(id);
  if (!row) return { result: 'gone', attempts: 0 };
  const attempts = row.attempts ?? 0;
  if (row.status !== 'queued' && row.status !== 'running') return { result: 'gone', attempts };
  if (Date.parse(row.expires_at) < Date.now()) return { result: 'gone', attempts };

  const beat = Math.max(Date.parse(row.updated_at) || 0, Date.parse(row.heartbeat_at || '') || 0);
  if (Date.now() - beat <= staleMs) return { result: 'busy', attempts };
  if (attempts >= MAX_JOB_ATTEMPTS) return { result: 'exhausted', attempts };

  const { url, key } = getSupabaseConfig();
  const staleIso = new Date(Date.now() - staleMs).toISOString();
  const nowIso = new Date().toISOString();
  const query =
    `id=eq.${enc(id)}&status=in.(queued,running)&attempts=eq.${attempts}` +
    `&heartbeat_at=lt.${enc(staleIso)}&select=id`;
  try {
    const res = await fetch(`${url}/rest/v1/cortex_chat_jobs?${query}`, {
      method: 'PATCH',
      headers: headers(key, { Prefer: 'return=representation' }),
      body: JSON.stringify({
        attempts: attempts + 1,
        worker_id: newWorkerId,
        heartbeat_at: nowIso,
        updated_at: nowIso,
        status: 'running',
        status_note: 'Resuming...',
      }),
      cache: 'no-store',
    });
    if (!res.ok) return { result: 'busy', attempts };
    const rows = (await res.json().catch(() => [])) as unknown;
    return Array.isArray(rows) && rows.length > 0
      ? { result: 'claimed', attempts: attempts + 1 }
      : { result: 'busy', attempts };
  } catch {
    return { result: 'busy', attempts };
  }
}

/** Ids of active jobs whose worker stopped writing. */
export async function listStaleJobs(staleMs: number, limit: number): Promise<string[]> {
  const { url, key } = getSupabaseConfig();
  const staleIso = new Date(Date.now() - staleMs).toISOString();
  const nowIso = new Date().toISOString();
  const query =
    `status=in.(queued,running)&heartbeat_at=lt.${enc(staleIso)}&updated_at=lt.${enc(staleIso)}` +
    `&expires_at=gt.${enc(nowIso)}&select=id&order=heartbeat_at.asc&limit=${Math.max(1, Math.floor(limit))}`;
  try {
    const res = await fetch(`${url}/rest/v1/cortex_chat_jobs?${query}`, {
      method: 'GET',
      headers: headers(key),
      cache: 'no-store',
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{ id?: string }>;
    return rows.map((r) => String(r.id || '')).filter((v) => isValidJobId(v));
  } catch {
    return [];
  }
}

export async function isJobCancelRequested(id: string): Promise<boolean> {
  if (!isValidJobId(id)) return false;
  const { url, key } = getSupabaseConfig();
  try {
    const res = await fetch(
      `${url}/rest/v1/cortex_chat_jobs?id=eq.${enc(id)}&select=cancel_requested,status&limit=1`,
      { method: 'GET', headers: headers(key), cache: 'no-store' }
    );
    if (!res.ok) return false;
    const rows = (await res.json()) as Array<{ cancel_requested?: boolean; status?: string }>;
    const row = rows[0];
    return Boolean(row?.cancel_requested || row?.status === 'cancelled');
  } catch {
    return false;
  }
}

let cachedInternalKey: { value: string; at: number } | null = null;

/** Shared secret for the sweeper endpoint, stored in public.cortex_internal. */
export async function getInternalKey(): Promise<string | null> {
  if (cachedInternalKey && Date.now() - cachedInternalKey.at < 10 * 60 * 1000) {
    return cachedInternalKey.value;
  }
  try {
    const { url, key } = getSupabaseConfig();
    const res = await fetch(
      `${url}/rest/v1/cortex_internal?key=eq.sweep_key&select=value&limit=1`,
      { method: 'GET', headers: headers(key), cache: 'no-store' }
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as Array<{ value?: string }>;
    const value = rows[0]?.value;
    if (!value) return null;
    cachedInternalKey = { value, at: Date.now() };
    return value;
  } catch {
    return null;
  }
}

export async function purgeExpiredJobs(): Promise<void> {
  const { url, key } = getSupabaseConfig();
  const nowIso = new Date().toISOString();
  await fetch(`${url}/rest/v1/cortex_chat_jobs?expires_at=lt.${enc(nowIso)}`, {
    method: 'DELETE',
    headers: headers(key, { Prefer: 'return=minimal' }),
    cache: 'no-store',
  });
}
