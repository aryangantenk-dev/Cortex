"use client";

import type { WebContainer } from "@webcontainer/api";
import type { SandboxStatus } from "@/lib/types";

export interface WebContainerSnapshot {
  status: SandboxStatus;
  error: string | null;
}

export type SandboxSnapshot = WebContainerSnapshot;

export interface RunCommandOptions {
  onOutput?: (output: string) => void;
  onChunk?: (chunk: string) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  cwd?: string;
}

export type CommandOptions = RunCommandOptions;
export type CommandRunOptions = RunCommandOptions;

export interface CommandResult {
  output: string;
  exitCode: number;
  timedOut: boolean;
  aborted: boolean;
  truncated: boolean;
  durationMs: number;
}

export type RunCommandResult = CommandResult;
export type CommandRunResult = CommandResult;

export interface WriteFileResult {
  path: string;
  bytes: number;
  lines: number;
}

export const DEFAULT_SPAWN_ENV: Record<string, string> = {
  CI: "true",
  npm_config_yes: "true",
  FORCE_COLOR: "0",
  NO_COLOR: "1",
  TERM: "dumb",
  npm_config_progress: "false",
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  DEBIAN_FRONTEND: "noninteractive",
};

const MAX_OUTPUT_CHARS = 32_000;
const MAX_BUFFER_LINES = 1_200;
const DEFAULT_TIMEOUT_MS = 90_000;
const STREAM_THROTTLE_MS = 100;
const GLOBAL_KEY = "__cortex_webcontainer_singleton_v1__";

const SERVER_SNAPSHOT: WebContainerSnapshot = Object.freeze({
  status: "idle" as SandboxStatus,
  error: null,
});

interface WebContainerGlobalState {
  instance: WebContainer | null;
  bootPromise: Promise<WebContainer> | null;
  snapshot: WebContainerSnapshot;
  listeners: Set<() => void>;
}

const OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const STRING_SEQ_RE = /\x1b[PX^_][\s\S]*?(?:\x1b\\|\x07)/g;
const CHARSET_RE = /\x1b[()#%*+\-./][0-9A-Za-z]/g;
const TWO_BYTE_ESC_RE = /\x1b[=><78cDEFHMNOZ\\^_~|{}]/g;
const CSI_ALL_RE = /\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g;
const TRAILING_ESC_RE = /\x1b(?:\[[\x30-\x3f]*[\x20-\x2f]*|\][^\x07\x1b]*)?$/;

const BRAILLE_SPINNER_RUN_RE = /[\u2800-\u28ff]+/g;
const ASCII_SPINNER_BURST_RE = /[-\\|/]{3,}/g;
const STANDALONE_SPINNER_LINE_RE = /^\s*[-\\|/\u2800-\u28ff]\s*$/;
const PROGRESS_LINE_RE =
  /(?:\.{3}|…|\b\d{1,3}(?:\.\d+)?%)|^(?:cloning|downloading|installing|resolving|fetching|building|compiling|unpacking|receiving|counting|compressing|reifying|idealTree|added \d+ packages|updating|checking|loading|waiting)/i;

function stripAsciiSpinnerBursts(line: string): string {
  return line.replace(ASCII_SPINNER_BURST_RE, (match) => {
    const distinct = new Set(match.split(""));
    // Preserve rules like ---, ///, ||; remove spinner trails (-\\|/-...)
    return distinct.size >= 3 ? "" : match;
  });
}

function cleanLineArtifacts(line: string): string {
  let cleaned = line;
  if (/[\u2800-\u28ff]/.test(cleaned)) {
    cleaned = cleaned.replace(BRAILLE_SPINNER_RUN_RE, "");
  }
  cleaned = stripAsciiSpinnerBursts(cleaned);
  cleaned = cleaned.replace(/^(\s*)[-\\|/]\s+(?=[A-Za-z0-9])/, "$1");
  return cleaned.replace(/[ \t]+$/, "");
}

export function stripAnsi(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(OSC_RE, "")
    .replace(STRING_SEQ_RE, "")
    .replace(CHARSET_RE, "")
    .replace(CSI_ALL_RE, "")
    .replace(TWO_BYTE_ESC_RE, "")
    .replace(TRAILING_ESC_RE, "");
}

/**
 * Virtual terminal line buffer: strips ANSI/VT escape sequences and emulates
 * bare carriage returns (`\r`), backspaces (`\x08`), and CSI cursor/erase ops
 * so CLI spinners and progress indicators overwrite the active line cleanly.
 */
export function applyCarriageReturns(raw: string): string {
  if (!raw) return "";

  const sanitized = raw
    .replace(OSC_RE, "")
    .replace(STRING_SEQ_RE, "")
    .replace(CHARSET_RE, "")
    .replace(TWO_BYTE_ESC_RE, "")
    .replace(TRAILING_ESC_RE, "");

  const lines: string[] = [""];
  let row = 0;
  let col = 0;
  let pendingCarriageOverwrite = false;

  const ensureRow = (targetRow: number) => {
    const clamped = Math.max(0, Math.min(targetRow, MAX_BUFFER_LINES - 1));
    while (lines.length <= clamped) {
      lines.push("");
    }
    row = clamped;
  };

  const writeChar = (ch: string) => {
    if (pendingCarriageOverwrite) {
      lines[row] = "";
      col = 0;
      pendingCarriageOverwrite = false;
    }
    const current = lines[row] ?? "";
    if (col >= current.length) {
      const pad = col > current.length ? " ".repeat(col - current.length) : "";
      lines[row] = current + pad + ch;
    } else {
      lines[row] = current.slice(0, col) + ch + current.slice(col + 1);
    }
    col += 1;
  };

  const len = sanitized.length;
  let i = 0;

  while (i < len) {
    const ch = sanitized[i];

    if (ch === "\x1b" && i + 1 < len && sanitized[i + 1] === "[") {
      let j = i + 2;
      while (j < len && sanitized.charCodeAt(j) >= 0x30 && sanitized.charCodeAt(j) <= 0x3f) {
        j += 1;
      }
      const paramsRaw = sanitized.slice(i + 2, j);
      while (j < len && sanitized.charCodeAt(j) >= 0x20 && sanitized.charCodeAt(j) <= 0x2f) {
        j += 1;
      }
      if (j < len && sanitized.charCodeAt(j) >= 0x40 && sanitized.charCodeAt(j) <= 0x7e) {
        const finalByte = sanitized[j];
        const isPrivate = paramsRaw.startsWith("?") || paramsRaw.startsWith(">");
        const cleanParams = isPrivate ? paramsRaw.slice(1) : paramsRaw;
        const parts = cleanParams.length > 0 ? cleanParams.split(";") : [];
        const p1 = Number.parseInt(parts[0] || "", 10);
        const p2 = Number.parseInt(parts[1] || "", 10);
        const n = Number.isFinite(p1) && p1 > 0 ? p1 : 1;

        if (!isPrivate) {
          switch (finalByte) {
            case "K": {
              const mode = Number.isFinite(p1) ? p1 : 0;
              const cur = lines[row] ?? "";
              if (mode === 0) {
                lines[row] = cur.slice(0, col);
              } else if (mode === 1) {
                lines[row] = " ".repeat(Math.min(col, cur.length)) + cur.slice(col);
              } else if (mode === 2) {
                lines[row] = "";
                col = 0;
              }
              pendingCarriageOverwrite = false;
              break;
            }
            case "J": {
              const mode = Number.isFinite(p1) ? p1 : 0;
              if (mode === 0) {
                lines[row] = (lines[row] ?? "").slice(0, col);
                lines.length = row + 1;
              } else if (mode === 1) {
                for (let r = 0; r < row; r += 1) lines[r] = "";
                const cur = lines[row] ?? "";
                lines[row] = " ".repeat(Math.min(col, cur.length)) + cur.slice(col);
              } else if (mode === 2 || mode === 3) {
                lines.length = 0;
                lines.push("");
                row = 0;
                col = 0;
              }
              pendingCarriageOverwrite = false;
              break;
            }
            case "G": {
              col = Math.max(0, n - 1);
              if (col === 0) pendingCarriageOverwrite = true;
              break;
            }
            case "D": {
              col = Math.max(0, col - n);
              pendingCarriageOverwrite = false;
              break;
            }
            case "C": {
              col += n;
              pendingCarriageOverwrite = false;
              break;
            }
            case "A": {
              row = Math.max(0, row - n);
              pendingCarriageOverwrite = false;
              break;
            }
            case "B": {
              ensureRow(row + n);
              pendingCarriageOverwrite = false;
              break;
            }
            case "E": {
              ensureRow(row + n);
              col = 0;
              pendingCarriageOverwrite = false;
              break;
            }
            case "F": {
              row = Math.max(0, row - n);
              col = 0;
              pendingCarriageOverwrite = false;
              break;
            }
            case "H":
            case "f": {
              const targetRow = Number.isFinite(p1) && p1 > 0 ? p1 - 1 : 0;
              const targetCol = Number.isFinite(p2) && p2 > 0 ? p2 - 1 : 0;
              ensureRow(targetRow);
              col = targetCol;
              pendingCarriageOverwrite = false;
              break;
            }
            default:
              break;
          }
        }
        i = j + 1;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === "\r") {
      if (i + 1 < len && sanitized[i + 1] === "\n") {
        pendingCarriageOverwrite = false;
        if (lines.length >= MAX_BUFFER_LINES && row === lines.length - 1) {
          lines.shift();
          lines.push("");
        } else {
          ensureRow(row + 1);
        }
        col = 0;
        i += 2;
      } else {
        col = 0;
        pendingCarriageOverwrite = true;
        i += 1;
      }
      continue;
    }

    if (ch === "\n") {
      pendingCarriageOverwrite = false;
      if (lines.length >= MAX_BUFFER_LINES && row === lines.length - 1) {
        lines.shift();
        lines.push("");
      } else {
        ensureRow(row + 1);
      }
      col = 0;
      i += 1;
      continue;
    }

    if (ch === "\x08") {
      pendingCarriageOverwrite = false;
      if (col > 0) {
        col -= 1;
        const cur = lines[row] ?? "";
        if (col === cur.length - 1) {
          lines[row] = cur.slice(0, col);
        }
      }
      i += 1;
      continue;
    }

    if (ch === "\t") {
      const spaces = 4 - (col % 4);
      for (let s = 0; s < spaces; s += 1) writeChar(" ");
      i += 1;
      continue;
    }

    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) {
      i += 1;
      continue;
    }

    writeChar(ch);
    i += 1;
  }

  const normalized: string[] = [];
  let consecutiveBlanks = 0;

  for (const rawLine of lines) {
    if (STANDALONE_SPINNER_LINE_RE.test(rawLine)) {
      continue;
    }
    const cleaned = cleanLineArtifacts(rawLine);

    if (cleaned.length === 0) {
      if (rawLine.trim().length > 0) continue;
      consecutiveBlanks += 1;
      if (consecutiveBlanks <= 1 && normalized.length > 0) {
        normalized.push("");
      }
      continue;
    }

    consecutiveBlanks = 0;

    const prev = normalized[normalized.length - 1];
    if (prev !== undefined) {
      const prevTrim = prev.trim();
      const curTrim = cleaned.trim();
      if (prevTrim === curTrim && PROGRESS_LINE_RE.test(curTrim)) {
        continue;
      }
    }

    normalized.push(cleaned);
  }

  while (normalized.length > 0 && normalized[normalized.length - 1] === "") {
    normalized.pop();
  }

  const joined = normalized.join("\n");
  if (joined.length > MAX_OUTPUT_CHARS) {
    return `… (earlier output truncated)\n${joined.slice(-MAX_OUTPUT_CHARS)}`;
  }
  return joined;
}

export const formatTerminalOutput = applyCarriageReturns;

export function normalizeSandboxPath(inputPath: string): string {
  const cleaned = inputPath
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "");

  if (!cleaned) {
    throw new Error("File path must not be empty.");
  }

  const segments = cleaned.split("/").filter(Boolean);
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`Invalid file path "${inputPath}": parent traversal is not allowed.`);
  }

  return segments.join("/");
}

function getGlobalState(): WebContainerGlobalState {
  const g = globalThis as unknown as Record<string, WebContainerGlobalState | undefined>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = {
      instance: null,
      bootPromise: null,
      snapshot: {
        status: "idle",
        error: null,
      },
      listeners: new Set(),
    };
  }
  return g[GLOBAL_KEY];
}

function setSnapshot(status: SandboxStatus, error: string | null) {
  const state = getGlobalState();
  if (state.snapshot.status === status && state.snapshot.error === error) return;
  state.snapshot = { status, error };
  for (const listener of state.listeners) {
    listener();
  }
}

export function getWebContainerSnapshot(): WebContainerSnapshot {
  if (typeof window === "undefined") return SERVER_SNAPSHOT;
  return getGlobalState().snapshot;
}

export const getSandboxSnapshot = getWebContainerSnapshot;

export function getServerWebContainerSnapshot(): WebContainerSnapshot {
  return SERVER_SNAPSHOT;
}

export const getServerSandboxSnapshot = getServerWebContainerSnapshot;

export function subscribeWebContainer(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const state = getGlobalState();
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

export const subscribeSandbox = subscribeWebContainer;

export async function bootWebContainer(): Promise<WebContainer> {
  if (typeof window === "undefined") {
    throw new Error("WebContainer can only run in the browser.");
  }

  if (!window.crossOriginIsolated) {
    const message =
      "Browser sandbox requires cross-origin isolation (COOP/COEP headers). Reload the page or open Cortex directly in a Chromium, Firefox, or Safari tab.";
    setSnapshot("error", message);
    throw new Error(message);
  }

  const state = getGlobalState();
  if (state.instance) {
    setSnapshot("ready", null);
    return state.instance;
  }

  if (state.bootPromise) {
    return state.bootPromise;
  }

  setSnapshot("booting", null);

  state.bootPromise = (async () => {
    try {
      const { WebContainer: WC } = await import("@webcontainer/api");
      const instance = await WC.boot({ coep: "credentialless" });
      state.instance = instance;
      setSnapshot("ready", null);
      return instance;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to initialize browser sandbox.";
      state.bootPromise = null;
      setSnapshot("error", message);
      throw err instanceof Error ? err : new Error(message);
    }
  })();

  return state.bootPromise;
}

export async function writeWorkspaceFile(
  filePath: string,
  content: string
): Promise<WriteFileResult> {
  const normalized = normalizeSandboxPath(filePath);
  const container = await bootWebContainer();

  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash > 0) {
    const dir = normalized.slice(0, lastSlash);
    await container.fs.mkdir(dir, { recursive: true });
  }

  await container.fs.writeFile(normalized, content, "utf-8");
  const bytes = new TextEncoder().encode(content).byteLength;
  const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length;
  return { path: normalized, bytes, lines };
}

export const writeSandboxFile = writeWorkspaceFile;

export async function readWorkspaceFile(filePath: string): Promise<string> {
  const normalized = normalizeSandboxPath(filePath);
  const container = await bootWebContainer();
  return container.fs.readFile(normalized, "utf-8");
}

export const readSandboxFile = readWorkspaceFile;

/**
 * Execute a shell command inside WebContainer with non-interactive CI defaults,
 * real-time ANSI stripping, `\r` carriage-return overwriting, and spinner cleanup.
 *
 * Accepts either `(command, onChunk, options)` or `(command, options)`.
 * Live `onChunk` emissions are prefixed with CSI `2J` when replacing prior text so
 * both append-style and replace-style UI callers render identical de-duplicated
 * output when rendered through `applyCarriageReturns`. The resolved `output` is
 * always plain normalized text with zero escape sequences.
 */
export async function runWorkspaceCommand(
  command: string,
  onChunkOrOptions?: ((chunk: string) => void) | RunCommandOptions,
  maybeOptions?: RunCommandOptions
): Promise<CommandResult> {
  const startedAt = Date.now();
  const positionalCallback =
    typeof onChunkOrOptions === "function" ? onChunkOrOptions : undefined;
  const options: RunCommandOptions =
    typeof onChunkOrOptions === "object" && onChunkOrOptions !== null
      ? onChunkOrOptions
      : maybeOptions ?? {};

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

  const container = await bootWebContainer();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const mergedEnv: Record<string, string> = {
    ...DEFAULT_SPAWN_ENV,
    ...(options.env ?? {}),
  };

  const spawnOptions = options.cwd
    ? { env: mergedEnv, cwd: normalizeSandboxPath(options.cwd) }
    : { env: mergedEnv };

  const proc = await container.spawn("jsh", ["-c", trimmed], spawnOptions);

  let rawBuffer = "";
  let lastEmitted = "";
  let timedOut = false;
  let aborted = false;
  let truncated = false;

  const notifyLive = (formatted: string) => {
    options.onOutput?.(formatted);
    if (positionalCallback || options.onChunk) {
      // Prefix with CSI 2J when we have previously emitted so both append-based
      // (prev + chunk) and replace-based (chunk) consumers converge to `formatted`
      // after `applyCarriageReturns`.
      const payload = lastEmitted.length > 0 ? `\x1b[2J${formatted}` : formatted;
      positionalCallback?.(payload);
      options.onChunk?.(payload);
    }
  };

  const emitCleaned = () => {
    const formatted = applyCarriageReturns(rawBuffer);
    if (formatted !== lastEmitted) {
      notifyLive(formatted);
      lastEmitted = formatted;
    }
  };

  let throttleTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleEmit = () => {
    if (throttleTimer !== null) return;
    throttleTimer = setTimeout(() => {
      throttleTimer = null;
      emitCleaned();
    }, STREAM_THROTTLE_MS);
  };

  const handleAbort = () => {
    aborted = true;
    try {
      proc.kill();
    } catch {
      // Ignore kill errors if process already exited
    }
  };

  if (options.signal) {
    if (options.signal.aborted) {
      handleAbort();
    } else {
      options.signal.addEventListener("abort", handleAbort, { once: true });
    }
  }

  const timeoutHandle =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          try {
            proc.kill();
          } catch {
            // Ignore
          }
        }, timeoutMs)
      : null;

  const streamPromise = proc.output
    .pipeTo(
      new WritableStream<string>({
        write(chunk) {
          rawBuffer += chunk;
          if (rawBuffer.length > 200_000) {
            truncated = true;
            rawBuffer = `${applyCarriageReturns(rawBuffer)}\n`;
          }
          scheduleEmit();
        },
      })
    )
    .catch(() => {
      // Stream may cancel cleanly when killed via abort/timeout
    });

  let exitCode = 1;
  try {
    exitCode = await proc.exit;
  } catch {
    exitCode = 1;
  } finally {
    if (timeoutHandle !== null) clearTimeout(timeoutHandle);
    if (throttleTimer !== null) {
      clearTimeout(throttleTimer);
      throttleTimer = null;
    }
    if (options.signal) {
      options.signal.removeEventListener("abort", handleAbort);
    }
  }

  await streamPromise;

  let finalOutput = applyCarriageReturns(rawBuffer);
  if (finalOutput.startsWith("… (earlier output truncated)")) {
    truncated = true;
  }
  if (timedOut) {
    finalOutput = finalOutput
      ? `${finalOutput}\n\n[Command timed out after ${Math.round(timeoutMs / 1000)}s]`
      : `[Command timed out after ${Math.round(timeoutMs / 1000)}s]`;
    exitCode = 124;
  } else if (aborted) {
    finalOutput = finalOutput ? `${finalOutput}\n\n[Command stopped]` : "[Command stopped]";
    exitCode = 130;
  }

  if (finalOutput !== lastEmitted) {
    notifyLive(finalOutput);
    lastEmitted = finalOutput;
  }

  return {
    output: finalOutput,
    exitCode,
    timedOut,
    aborted,
    truncated,
    durationMs: Date.now() - startedAt,
  };
}

export const runSandboxCommand = runWorkspaceCommand;
