/**
 * Browser client for Cortex's E2B terminal proxy (`/api/tools/terminal`).
 *
 * Mirrors the in-browser WebContainer terminal API (`runWorkspaceCommand`,
 * `sendTerminalInput`, `writeWorkspaceFile`) so the chat executor can run the
 * same tool contracts against a cloud sandbox: raw output deltas stream over
 * NDJSON, an idle process resolves `waitingForInput` while staying alive, and
 * `sendTerminalInput` writes to the running command's stdin.
 *
 * Session state (sandboxId + waiting pid) lives in this module for the tab's
 * lifetime; the server is stateless and re-attaches to the E2B sandbox by id.
 */

import type { CommandResult, WriteFileResult } from "@/lib/webcontainer";

/** Thrown when the E2B backend itself is unreachable/misconfigured — callers may fall back. */
export class E2BInfraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "E2BInfraError";
  }
}

export interface E2BRunOptions {
  onChunk?: (chunk: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  idleTimeoutMs?: number;
}

export interface E2BSendOptions extends E2BRunOptions {
  text?: string;
  kill?: boolean;
}

let sandboxId: string | null = null;
let waitingPid: number | null = null;

export function getE2BTerminalSession(): {
  sandboxId: string | null;
  waitingPid: number | null;
} {
  return { sandboxId, waitingPid };
}

function resetSession(): void {
  sandboxId = null;
  waitingPid = null;
}

interface StreamCallbacks {
  onOutput?: (data: string) => void;
  onStarted?: (pid: number, id: string) => void;
}

/**
 * Read an NDJSON event stream until it closes or `handleEvent` asks to stop.
 * Returns once the server closes the response.
 */
async function readEventStream(
  res: Response,
  handleEvent: (event: Record<string, unknown>) => "stop" | void,
  cb: StreamCallbacks
): Promise<void> {
  if (!res.body) throw new E2BInfraError("Empty response from terminal service.");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }
        const type = String(event.type ?? "");
        if (type === "output" && typeof event.data === "string") {
          cb.onOutput?.(event.data);
        } else if (type === "started") {
          if (typeof event.sandboxId === "string" && event.sandboxId) {
            sandboxId = event.sandboxId;
          }
          if (typeof event.pid === "number") waitingPid = event.pid;
          cb.onStarted?.(Number(event.pid), String(event.sandboxId ?? ""));
        } else if (handleEvent(event) === "stop") {
          return;
        }
      }
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof DOMException
      ? err.name === "AbortError"
      : Boolean(
          err &&
            typeof err === "object" &&
            (err as { name?: string }).name === "AbortError"
        )
  );
}

function infraErrorFromStatus(status: number, message: string): Error {
  if (status === 503 || status >= 500) return new E2BInfraError(message);
  return new Error(message);
}

async function throwResponseError(res: Response): Promise<never> {
  let message = `Terminal request failed (${res.status}).`;
  try {
    const data = (await res.json()) as { error?: string; kind?: string };
    if (data.error) message = data.error;
    if (data.kind === "setup") throw new E2BInfraError(message);
  } catch (err) {
    if (err instanceof E2BInfraError) throw err;
  }
  throw infraErrorFromStatus(res.status, message);
}

function abortedResult(output: string): CommandResult {
  return {
    output,
    exitCode: 130,
    timedOut: false,
    aborted: true,
    truncated: false,
    durationMs: 0,
  };
}

function timedOutSuffix(timeoutMs: number): string {
  return `[Command timed out after ${Math.round(timeoutMs / 1000)}s]`;
}

const STOPPED_SUFFIX = "[Command stopped]";

async function streamCall(
  body: Record<string, unknown>,
  opts: E2BRunOptions
): Promise<
  | { kind: "waiting" }
  | { kind: "result"; result: CommandResult; alreadyFinished?: boolean }
> {
  const onOutput = opts.onChunk;
  let res: Response;
  try {
    res = await fetch("/api/tools/terminal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: opts.signal,
    });
  } catch (err) {
    if (isAbortError(err)) {
      onOutput?.(`\n\n${STOPPED_SUFFIX}`);
      return {
        kind: "result",
        result: {
          output: "",
          exitCode: 130,
          timedOut: false,
          aborted: true,
          truncated: false,
          durationMs: 0,
        },
      };
    }
    throw new E2BInfraError(
      err instanceof Error ? err.message : "Terminal service unreachable."
    );
  }

  if (!res.ok) await throwResponseError(res);

  const timeoutMs =
    typeof body.timeoutMs === "number" ? body.timeoutMs : 90_000;

  type Settle =
    | { kind: "waiting" }
    | { kind: "result"; result: CommandResult; alreadyFinished?: boolean };
  let settled: Settle | null = null;
  let lateError: Error | null = null;

  try {
    await readEventStream(
      res,
      (event) => {
        const type = String(event.type ?? "");
        if (type === "waiting") {
          settled = { kind: "waiting" };
          return "stop";
        }
        if (type === "result") {
          const alreadyFinished = event.alreadyFinished === true;
          const exitCode =
            typeof event.exitCode === "number" ? event.exitCode : null;
          const timedOut = event.timedOut === true;
          const aborted = event.aborted === true;
          if (timedOut) onOutput?.(`\n\n${timedOutSuffix(timeoutMs)}`);
          else if (aborted && !alreadyFinished)
            onOutput?.(`\n\n${STOPPED_SUFFIX}`);
          waitingPid = null;
          settled = {
            kind: "result",
            alreadyFinished,
            result: {
              output: "",
              exitCode,
              timedOut,
              aborted,
              truncated: false,
              durationMs: 0,
            },
          };
          return "stop";
        }
        if (type === "error") {
          const message = String(event.error ?? "Terminal command failed.");
          const kind = String(event.kind ?? "runtime");
          const code = String(event.code ?? "");
          if (code === "sandbox_expired") resetSession();
          const err =
            kind === "setup" ? new E2BInfraError(message) : new Error(message);
          lateError = err;
          if (err instanceof E2BInfraError) return "stop";
          throw err;
        }
        return undefined;
      },
      { onOutput }
    );
  } catch (err) {
    if (lateError) throw lateError;
    if (isAbortError(err)) {
      onOutput?.(`\n\n${STOPPED_SUFFIX}`);
      waitingPid = null;
      return {
        kind: "result",
        result: {
          output: "",
          exitCode: 130,
          timedOut: false,
          aborted: true,
          truncated: false,
          durationMs: 0,
        },
      };
    }
    throw err;
  }

  if (lateError) throw lateError;
  const result = settled;
  if (result) return result;

  // Stream closed without a terminal event (network drop mid-stream).
  throw new E2BInfraError("Terminal stream closed unexpectedly.");
}

/**
 * Run a shell command in the E2B cloud sandbox. Resolves early with
 * `waitingForInput: true` when the process goes silent while still running.
 */
export async function runE2BTerminalCommand(
  command: string,
  opts: E2BRunOptions = {}
): Promise<CommandResult> {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      output: "",
      exitCode: 0,
      timedOut: false,
      aborted: false,
      truncated: false,
      durationMs: 0,
    };
  }

  const body: Record<string, unknown> = {
    action: "run",
    command: trimmed,
    sandboxId,
    waitingPid,
    timeoutMs: opts.timeoutMs ?? 90_000,
    idleTimeoutMs: opts.idleTimeoutMs ?? 3_000,
  };

  // Never re-run a command that already produced output (retry would repeat
  // its side effects) — only infra failures before any output may retry.
  let streamed = false;
  const trackedOpts: E2BRunOptions = {
    ...opts,
    onChunk: (chunk) => {
      streamed = true;
      opts.onChunk?.(chunk);
    },
  };

  let outcome: Awaited<ReturnType<typeof streamCall>>;
  try {
    outcome = await streamCall(body, trackedOpts);
  } catch (err) {
    if (err instanceof E2BInfraError && !streamed) {
      // The stored sandbox may have expired in a way the server could not
      // recover from — retry once with a fresh sandbox.
      resetSession();
      outcome = await streamCall(
        { ...body, sandboxId: null, waitingPid: null },
        trackedOpts
      );
    } else {
      throw err;
    }
  }

  if (outcome.kind === "waiting") {
    return {
      output: "",
      exitCode: null,
      timedOut: false,
      aborted: false,
      truncated: false,
      durationMs: 0,
      waitingForInput: true,
    };
  }
  return outcome.result;
}

/**
 * Send input (or kill) to the command currently waiting in the terminal.
 */
export async function sendE2BTerminalInput(
  opts: E2BSendOptions = {}
): Promise<CommandResult> {
  if (!sandboxId || waitingPid === null) {
    throw new Error(
      "No command is currently waiting in the terminal. Run a command first."
    );
  }

  const outcome = await streamCall(
    {
      action: "send",
      sandboxId,
      pid: waitingPid,
      text: opts.text ?? "",
      kill: Boolean(opts.kill),
      timeoutMs: opts.timeoutMs ?? 90_000,
      idleTimeoutMs: opts.idleTimeoutMs ?? 3_000,
    },
    opts
  );

  if (outcome.kind === "waiting") {
    return {
      output: "",
      exitCode: null,
      timedOut: false,
      aborted: false,
      truncated: false,
      durationMs: 0,
      waitingForInput: true,
    };
  }
  if (outcome.alreadyFinished) {
    waitingPid = null;
  }
  return outcome.result;
}

/** Create/overwrite a file in the E2B sandbox workspace. */
export async function writeE2BFile(
  path: string,
  content: string
): Promise<WriteFileResult> {
  let res: Response;
  try {
    res = await fetch("/api/tools/terminal", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "write", path, content, sandboxId }),
    });
  } catch (err) {
    throw new E2BInfraError(
      err instanceof Error ? err.message : "Terminal service unreachable."
    );
  }
  if (!res.ok) await throwResponseError(res);
  const data = (await res.json()) as {
    sandboxId?: string;
    path?: string;
    bytes?: number;
    lines?: number;
  };
  if (data.sandboxId) sandboxId = data.sandboxId;
  return {
    path: data.path ?? path,
    bytes: data.bytes ?? content.length,
    lines: data.lines ?? content.split("\n").length,
  };
}
