import { NextRequest } from "next/server";
import {
  Sandbox,
  CommandExitError,
  NotFoundError,
  type CommandHandle,
} from "e2b";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Server-side proxy to E2B cloud sandboxes for Cortex's terminal tools
 * (`run_terminal_command`, `send_terminal_input`, `write_file`).
 *
 * The E2B API key never reaches the browser: this route holds it in
 * `E2B_API_KEY`. Commands run inside the user's E2B sandbox, never on the
 * Vercel host itself. `run`/`send` stream NDJSON events:
 *   {type:"started", pid, sandboxId}   command began (pid = session guard)
 *   {type:"output",  data}             raw stdout/stderr delta
 *   {type:"waiting"}                   process alive but silent → waitingForInput
 *   {type:"result",  exitCode, timedOut, aborted, alreadyFinished?}
 *   {type:"error",   error, kind:"runtime"|"setup", code?}
 */

const HOME_DIR = "/home/user";
const SANDBOX_TIMEOUT_MS = 30 * 60_000; // keep sandboxes alive for interactive sessions
const COMMAND_HARD_TIMEOUT_MS = 15 * 60_000; // E2B-side cap; our own per-call deadline is shorter
const DEFAULT_CALL_TIMEOUT_MS = 90_000;
const DEFAULT_IDLE_TIMEOUT_MS = 3_000;
const MAX_COMMAND_LENGTH = 8_000;
const MAX_TEXT_LENGTH = 4_000;
const MAX_PATH_LENGTH = 500;
const MAX_CONTENT_BYTES = 500_000;

class SetupError extends Error {}
class ValidationError extends Error {}

type Emit = (event: Record<string, unknown>) => void;

function getApiKey(): string {
  const key = process.env.E2B_API_KEY?.trim();
  if (!key) {
    throw new SetupError("E2B_API_KEY is not configured on the server.");
  }
  return key;
}

/**
 * Distinguish backend/infra failures (missing key, network, E2B API down —
 * callers may fall back to the in-browser sandbox) from command-level errors.
 */
function classifyError(err: unknown): "setup" | "runtime" {
  if (err instanceof SetupError) return "setup";
  if (err instanceof ValidationError) return "runtime";
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (
    [
      "TypeError",
      "AuthenticationError",
      "RateLimitError",
      "ServiceBusyError",
      "SandboxUnreachableError",
      "TimeoutError",
      "ConnectionError",
    ].includes(name)
  ) {
    return "setup";
  }
  if (
    /fetch failed|network|econn|etimedout|enotfound|getaddrinfo|socket hang up|unable to connect|timeout while (connecting|waiting)/i.test(
      msg
    )
  ) {
    return "setup";
  }
  return "runtime";
}

function jsonError(message: string, status: number, kind: string): Response {
  return Response.json(
    { error: message, kind },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

function clampTimeout(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  // Stay under maxDuration (120s) so the function is never killed mid-wait.
  return Math.min(Math.max(n, 1_000), 100_000);
}

function clampIdle(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.max(n, 500), 60_000);
}

function resolveSandboxPath(input: string): string {
  const p = input.trim().replace(/^\.\/+/, "");
  if (!p) throw new ValidationError("Missing file path.");
  if (p.length > MAX_PATH_LENGTH) {
    throw new ValidationError(`Path exceeds ${MAX_PATH_LENGTH} characters.`);
  }
  if (p.split("/").includes("..")) {
    throw new ValidationError("Parent traversal (`..`) is not allowed.");
  }
  if (p.startsWith("/")) return p;
  return `${HOME_DIR}/${p}`;
}

async function ensureSandbox(sandboxId?: string): Promise<Sandbox> {
  const apiKey = getApiKey();
  if (sandboxId) {
    try {
      return await Sandbox.connect(sandboxId, { apiKey });
    } catch {
      // Expired or killed sandbox — fall through and create a fresh one.
    }
  }
  return Sandbox.create({
    apiKey,
    timeoutMs: SANDBOX_TIMEOUT_MS,
    metadata: { origin: "cortex-web" },
  });
}

interface WaitOutcome {
  kind: "exit" | "idle" | "timeout" | "aborted";
  exitCode?: number;
  error?: string;
}

/**
 * Wait until the command exits, goes silent for `idleTimeoutMs`, hits the
 * per-call deadline, or the client disconnects — mirroring the in-browser
 * terminal's waitingForInput semantics.
 */
function waitForCommand<Output extends string | undefined>(
  handle: CommandHandle<Output>,
  opts: {
    idleTimeoutMs: number;
    timeoutMs: number;
    touch: () => number;
    signal: AbortSignal;
  }
): Promise<WaitOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: WaitOutcome) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(deadlineTimer);
      opts.signal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };

    const onAbort = () => finish({ kind: "aborted" });

    const exitPromise = handle
      .wait()
      .then((r) => finish({ kind: "exit", exitCode: r.exitCode }))
      .catch((err: unknown) => {
        if (err instanceof CommandExitError) {
          finish({ kind: "exit", exitCode: err.exitCode, error: err.error });
        } else if (!settled) {
          finish({ kind: "exit", exitCode: 1, error: String(err) });
        }
      });

    const deadlineAt = Date.now() + opts.timeoutMs;
    const deadlineTimer = setTimeout(
      () => finish({ kind: "timeout" }),
      opts.timeoutMs + 50
    );

    const poll = setInterval(() => {
      const now = Date.now();
      if (now - opts.touch() >= opts.idleTimeoutMs) {
        finish({ kind: "idle" });
      } else if (now >= deadlineAt) {
        finish({ kind: "timeout" });
      }
    }, 250);

    if (opts.signal.aborted) {
      finish({ kind: "aborted" });
    } else {
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    // Keep the promise alive for unhandled-rejection safety.
    void exitPromise;
  });
}

function ndjsonResponse(
  run: (emit: Emit, signal: AbortSignal) => Promise<void>,
  signal: AbortSignal
): Response {
  const encoder = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit: Emit = (event) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          closed = true;
        }
      };
      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Already closed/canceled.
        }
      };
      try {
        await run(emit, signal);
      } catch (err) {
        emit({
          type: "error",
          error:
            err instanceof Error ? err.message : "E2B command failed.",
          kind: classifyError(err),
        });
      } finally {
        close();
      }
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

async function handleRun(
  params: Record<string, unknown>,
  signal: AbortSignal
): Promise<Response> {
  const command = String(params.command ?? "").trim();
  if (!command) {
    return jsonError("Missing required parameter: 'command'.", 400, "runtime");
  }
  if (command.length > MAX_COMMAND_LENGTH) {
    return jsonError(
      `Command exceeds ${MAX_COMMAND_LENGTH} characters.`,
      400,
      "runtime"
    );
  }
  const sandboxId =
    typeof params.sandboxId === "string" && params.sandboxId
      ? params.sandboxId
      : undefined;
  const waitingPid =
    typeof params.waitingPid === "number" && Number.isInteger(params.waitingPid)
      ? params.waitingPid
      : undefined;
  const idleTimeoutMs = clampIdle(params.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS);
  const timeoutMs = clampTimeout(params.timeoutMs, DEFAULT_CALL_TIMEOUT_MS);

  return ndjsonResponse(async (emit) => {
    let sandbox = await ensureSandbox(sandboxId);
    let created = !sandboxId;

    // Client-side session guard: if the pid it believes is waiting is gone,
    // silently proceed (stale state after a reload); if it is still alive,
    // refuse to start a second interactive command.
    if (waitingPid) {
      try {
        const procs = await sandbox.commands.list();
        if (procs.some((p) => p.pid === waitingPid)) {
          emit({
            type: "error",
            kind: "runtime",
            error:
              "A command is already running in the terminal. Answer its prompt with send_terminal_input (or stop it with kill:true) before starting another command.",
          });
          return;
        }
      } catch {
        // If the list call fails, let the run attempt proceed.
      }
    }

    let lastOutputAt = Date.now();
    const touch = () => lastOutputAt;

    const handle = await sandbox.commands.run(command, {
      background: true,
      stdin: true,
      retainOutput: false,
      timeoutMs: COMMAND_HARD_TIMEOUT_MS,
      onStdout: (data) => {
        lastOutputAt = Date.now();
        emit({ type: "output", data });
      },
      onStderr: (data) => {
        lastOutputAt = Date.now();
        emit({ type: "output", data });
      },
    });

    emit({
      type: "started",
      pid: handle.pid,
      sandboxId: sandbox.sandboxId,
      created,
    });

    const outcome = await waitForCommand(handle, {
      idleTimeoutMs,
      timeoutMs,
      touch,
      signal,
    });

    if (outcome.kind === "idle") {
      // Process is alive and waiting at a prompt — detach; send_terminal_input
      // will re-attach later.
      await handle.disconnect().catch(() => undefined);
      emit({ type: "waiting" });
      return;
    }

    if (outcome.kind === "aborted") {
      await handle.kill().catch(() => undefined);
      emit({ type: "result", exitCode: 130, timedOut: false, aborted: true });
      return;
    }

    if (outcome.kind === "timeout") {
      await handle.kill().catch(() => undefined);
      await handle
        .wait()
        .catch(() => undefined);
      emit({ type: "result", exitCode: 124, timedOut: true, aborted: false });
      return;
    }

    emit({
      type: "result",
      exitCode: outcome.exitCode ?? 1,
      timedOut: false,
      aborted: false,
      error: outcome.error,
    });
  }, signal);
}

async function handleSend(
  params: Record<string, unknown>,
  signal: AbortSignal
): Promise<Response> {
  const sandboxId =
    typeof params.sandboxId === "string" && params.sandboxId
      ? params.sandboxId
      : "";
  const pid =
    typeof params.pid === "number" && Number.isInteger(params.pid)
      ? params.pid
      : Number(typeof params.pid === "string" ? params.pid : NaN);
  if (!sandboxId) {
    return jsonError("Missing required parameter: 'sandboxId'.", 400, "runtime");
  }
  if (!Number.isInteger(pid) || pid <= 0) {
    return jsonError("Missing required parameter: 'pid'.", 400, "runtime");
  }
  const text = typeof params.text === "string" ? params.text : "";
  if (text.length > MAX_TEXT_LENGTH) {
    return jsonError(
      `Input text exceeds ${MAX_TEXT_LENGTH} characters.`,
      400,
      "runtime"
    );
  }
  const kill = params.kill === true || params.kill === "true";
  const idleTimeoutMs = clampIdle(params.idleTimeoutMs, DEFAULT_IDLE_TIMEOUT_MS);
  const timeoutMs = clampTimeout(params.timeoutMs, DEFAULT_CALL_TIMEOUT_MS);

  return ndjsonResponse(async (emit) => {
    let sandbox: Sandbox;
    try {
      sandbox = await Sandbox.connect(sandboxId, { apiKey: getApiKey() });
    } catch (err) {
      if (err instanceof SetupError) throw err;
      emit({
        type: "error",
        kind: "runtime",
        code: "sandbox_expired",
        error:
          "The sandbox session expired before input could be sent. Run the command again.",
      });
      return;
    }

    const procs = await sandbox.commands.list();
    if (!procs.some((p) => p.pid === pid)) {
      // The command finished while nobody was attached — its output and exit
      // code are no longer retrievable; the client keeps its own buffer.
      emit({ type: "result", alreadyFinished: true, exitCode: null });
      return;
    }

    let lastOutputAt = Date.now();
    const touch = () => lastOutputAt;

    let handle: CommandHandle<undefined>;
    try {
      handle = await sandbox.commands.connect(pid, {
        retainOutput: false,
        timeoutMs: COMMAND_HARD_TIMEOUT_MS,
        onStdout: (data) => {
          lastOutputAt = Date.now();
          emit({ type: "output", data });
        },
        onStderr: (data) => {
          lastOutputAt = Date.now();
          emit({ type: "output", data });
        },
      });
    } catch (err) {
      if (err instanceof NotFoundError) {
        // Exited between list() and connect — output is no longer retrievable.
        emit({ type: "result", alreadyFinished: true, exitCode: null });
        return;
      }
      throw err;
    }

    if (kill) {
      await handle.kill().catch(() => undefined);
      await handle.wait().catch(() => undefined);
      emit({ type: "result", exitCode: 130, timedOut: false, aborted: true });
      await handle.disconnect().catch(() => undefined);
      return;
    }

    if (text) {
      await sandbox.commands.sendStdin(pid, text);
      lastOutputAt = Date.now();
    }

    const outcome = await waitForCommand(handle, {
      idleTimeoutMs,
      timeoutMs,
      touch,
      signal,
    });

    if (outcome.kind === "idle") {
      await handle.disconnect().catch(() => undefined);
      emit({ type: "waiting" });
      return;
    }

    if (outcome.kind === "aborted") {
      await handle.kill().catch(() => undefined);
      emit({ type: "result", exitCode: 130, timedOut: false, aborted: true });
      return;
    }

    if (outcome.kind === "timeout") {
      await handle.kill().catch(() => undefined);
      await handle.wait().catch(() => undefined);
      emit({ type: "result", exitCode: 124, timedOut: true, aborted: false });
      return;
    }

    emit({
      type: "result",
      exitCode: outcome.exitCode ?? 1,
      timedOut: false,
      aborted: false,
      error: outcome.error,
    });
  }, signal);
}

async function handleWrite(
  params: Record<string, unknown>
): Promise<Response> {
  const path = resolveSandboxPath(String(params.path ?? ""));
  const content = String(params.content ?? "");
  if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES) {
    return jsonError(
      `File content exceeds ${MAX_CONTENT_BYTES} bytes.`,
      400,
      "runtime"
    );
  }

  try {
    const sandbox = await ensureSandbox(
      typeof params.sandboxId === "string" && params.sandboxId
        ? params.sandboxId
        : undefined
    );
    await sandbox.files.write(path, content);
    const bytes = Buffer.byteLength(content, "utf8");
    const lines = content ? content.split("\n").length : 0;
    return Response.json(
      {
        ok: true,
        sandboxId: sandbox.sandboxId,
        path,
        bytes,
        lines,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const kind = classifyError(err);
    const message = err instanceof Error ? err.message : "Failed to write file.";
    return jsonError(message, kind === "setup" ? 503 : 502, kind);
  }
}

async function parseParams(req: NextRequest): Promise<Record<string, unknown>> {
  if (req.method === "GET") {
    const sp = req.nextUrl.searchParams;
    const out: Record<string, unknown> = {};
    sp.forEach((value, key) => {
      out[key] = value;
    });
    if (typeof out.waitingPid === "string") out.waitingPid = Number(out.waitingPid);
    if (typeof out.pid === "string") out.pid = Number(out.pid);
    if (typeof out.timeoutMs === "string") out.timeoutMs = Number(out.timeoutMs);
    if (typeof out.idleTimeoutMs === "string")
      out.idleTimeoutMs = Number(out.idleTimeoutMs);
    if (out.kill === "1" || out.kill === "true") out.kill = true;
    return out;
  }
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

async function dispatch(req: NextRequest): Promise<Response> {
  const params = await parseParams(req);
  const action = String(params.action ?? "");
  const signal = req.signal;

  if (action === "run") return handleRun(params, signal);
  if (action === "send") return handleSend(params, signal);
  if (action === "write") return handleWrite(params);

  return jsonError(
    "Missing or invalid parameter: 'action' (expected run|send|write).",
    400,
    "runtime"
  );
}

export async function GET(req: NextRequest) {
  try {
    return await dispatch(req);
  } catch (err) {
    if (err instanceof SetupError) return jsonError(err.message, 503, "setup");
    if (err instanceof ValidationError)
      return jsonError(err.message, 400, "runtime");
    return jsonError(
      err instanceof Error ? err.message : "Terminal request failed.",
      500,
      "runtime"
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    return await dispatch(req);
  } catch (err) {
    if (err instanceof SetupError) return jsonError(err.message, 503, "setup");
    if (err instanceof ValidationError)
      return jsonError(err.message, 400, "runtime");
    return jsonError(
      err instanceof Error ? err.message : "Terminal request failed.",
      500,
      "runtime"
    );
  }
}
