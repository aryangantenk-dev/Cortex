"use client";

import { useI18n } from "@/components/LocaleProvider";

import {
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import {
  Check,
  Copy,
  Download,
  Maximize2,
  Minimize2,
  Play,
  RotateCcw,
  Square,
  X,
} from "lucide-react";
import type { Artifact } from "@/lib/types";
import {
  applyCarriageReturns,
  runWorkspaceCommand,
  writeWorkspaceFile,
} from "@/lib/webcontainer";

interface MarkdownRendererProps {
  content: string;
  isStreaming?: boolean;
  onOpenArtifact?: (artifact: Artifact) => void;
  onNotify?: (message: string) => void;
}

type PreviewKind = "html" | "svg" | null;
type RunnableKind = "js" | "ts" | "shell" | null;

function extractPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractPlainText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractPlainText(node.props.children);
  }
  return "";
}

function getPreviewKind(lang: string, code: string): PreviewKind {
  const l = lang.toLowerCase();
  const trimmed = code.trim();
  if (l === "svg" || /^<svg[\s>]/i.test(trimmed)) return "svg";
  if (l === "html" || l === "htm") {
    if (trimmed.length >= 16) return "html";
  }
  if (
    /^(?:<!doctype\s+html|<html[\s>])/i.test(trimmed) &&
    trimmed.includes("<") &&
    trimmed.includes(">")
  ) {
    return "html";
  }
  return null;
}

function getRunnableKind(lang: string): RunnableKind {
  const l = lang.toLowerCase();
  if (l === "js" || l === "javascript" || l === "mjs" || l === "cjs") return "js";
  if (l === "ts" || l === "typescript") return "ts";
  if (l === "bash" || l === "sh" || l === "shell" || l === "zsh") return "shell";
  return null;
}

function inferFilename(lang: string, meta: string, code: string, previewKind: PreviewKind): string {
  // 1. Check fence metadata: ```html title="clock.html" | filename=clock.html | clock.html
  if (meta) {
    const quoted = meta.match(/(?:title|filename|file|name)=["']([^"']+)["']/i);
    if (quoted?.[1]) return quoted[1].trim();
    const unquoted = meta.match(/(?:title|filename|file|name)=([^\s]+)/i);
    if (unquoted?.[1]) return unquoted[1].trim();
    const bareFile = meta.match(/\b([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})\b/);
    if (bareFile?.[1]) return bareFile[1].trim();
  }

  // 2. Check first line comment for an explicit filename
  const firstLine = (code.split("\n")[0] || "").trim();
  const htmlComment = firstLine.match(/^<!--\s*([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})\s*-->$/);
  if (htmlComment?.[1]) return htmlComment[1];
  const slashComment = firstLine.match(
    /^(?:\/\/|#|\/\*)\s*(?:file:\s*)?([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})\s*(?:\*\/)?$/i
  );
  if (slashComment?.[1]) return slashComment[1];

  // 3. For HTML documents, derive clean slug from <title>...</title>
  if (previewKind === "html") {
    const titleMatch = code.match(/<title[^>]*>([^<]{1,40})<\/title>/i);
    if (titleMatch?.[1]) {
      const words = titleMatch[1]
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const slug = words.slice(-2).join("-") || words[0];
      if (slug && slug.length >= 2) return `${slug}.html`;
    }
    return "index.html";
  }

  if (previewKind === "svg") return "graphic.svg";

  // 4. Clean language label
  const normalized = lang.toLowerCase();
  const labels: Record<string, string> = {
    js: "javascript",
    javascript: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    jsx: "jsx",
    ts: "typescript",
    typescript: "typescript",
    tsx: "tsx",
    sh: "bash",
    bash: "bash",
    shell: "shell",
    zsh: "zsh",
    py: "python",
    python: "python",
    json: "json",
    css: "css",
    scss: "scss",
    sql: "sql",
    md: "markdown",
    markdown: "markdown",
    yml: "yaml",
    yaml: "yaml",
    rs: "rust",
    go: "go",
  };
  return labels[normalized] || normalized || "code";
}

function buildPreviewSrcDoc(kind: PreviewKind, code: string): string {
  if (kind === "svg") {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  *,*::before,*::after{box-sizing:border-box}
  html,body{margin:0;padding:16px;width:100%;height:100%;background:#18181B;color:#F4F4F5;display:flex;align-items:center;justify-content:center;overflow:hidden;font-family:"IBM Plex Sans",system-ui,-apple-system,sans-serif}
  svg{max-width:100%;max-height:100%;height:auto;width:auto}
</style>
</head>
<body>${code}</body>
</html>`;
  }

  const trimmed = code.trim();
  const isFullDoc = /<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed);
  if (isFullDoc) {
    return trimmed;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  *,*::before,*::after{box-sizing:border-box}
  html,body{margin:0;padding:16px;min-height:100%;background:#18181B;color:#F4F4F5;font-family:"IBM Plex Sans",system-ui,-apple-system,sans-serif}
</style>
</head>
<body>${trimmed}</body>
</html>`;
}

function simpleHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).slice(0, 8);
}

function getDefaultExtension(lang: string, previewKind: PreviewKind): string {
  if (previewKind === "html") return "html";
  if (previewKind === "svg") return "svg";
  const map: Record<string, string> = {
    javascript: "js",
    js: "js",
    typescript: "ts",
    ts: "ts",
    jsx: "jsx",
    tsx: "tsx",
    python: "py",
    py: "py",
    bash: "sh",
    sh: "sh",
    shell: "sh",
    css: "css",
    json: "json",
    sql: "sql",
    markdown: "md",
  };
  return map[lang.toLowerCase()] || "txt";
}

interface InlineCodeCardProps {
  lang: string;
  meta: string;
  rawCode: string;
  highlightedNode: ReactNode;
  isStreaming: boolean;
}

function InlineCodeCard({
  lang,
  meta,
  rawCode,
  highlightedNode,
  isStreaming,
}: InlineCodeCardProps) {
  const previewKind = useMemo(() => getPreviewKind(lang, rawCode), [lang, rawCode]);
  const runnableKind = useMemo(() => getRunnableKind(lang), [lang]);
  const title = useMemo(
    () => inferFilename(lang, meta, rawCode, previewKind),
    [lang, meta, rawCode, previewKind]
  );

  const isCompletePreview = useMemo(() => {
    if (!previewKind) return false;
    if (previewKind === "svg") return /<\/svg>\s*$/i.test(rawCode.trim());
    return rawCode.trim().length >= 40;
  }, [previewKind, rawCode]);

  const [mode, setMode] = useState<"code" | "preview">(() =>
    previewKind && !isStreaming && isCompletePreview ? "preview" : "code"
  );
  const userToggledRef = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  // Inline WebContainer execution state (for JS / TS / Shell blocks)
  const [runStatus, setRunStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [runOutput, setRunOutput] = useState("");
  const [runExitCode, setRunExitCode] = useState<number | null>(null);
  const [copiedOut, setCopiedOut] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const consoleRef = useRef<HTMLDivElement | null>(null);

  // Switch completed HTML/SVG blocks to live Preview automatically once stream ends
  useEffect(() => {
    if (previewKind && !isStreaming && isCompletePreview && !userToggledRef.current) {
      setMode("preview");
    }
  }, [previewKind, isStreaming, isCompletePreview]);

  // Dismiss fullscreen preview with Escape
  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  // Auto-scroll inline runner console while running
  useEffect(() => {
    if (runStatus === "running" && consoleRef.current) {
      consoleRef.current.scrollTop = consoleRef.current.scrollHeight;
    }
  }, [runOutput, runStatus]);

  // Cleanup active run on unmount
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const srcDoc = useMemo(() => {
    if (!previewKind || (mode !== "preview" && !fullscreen)) return "";
    return buildPreviewSrcDoc(previewKind, rawCode);
  }, [previewKind, rawCode, mode, fullscreen]);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleCopyOutput = async () => {
    try {
      await navigator.clipboard.writeText(applyCarriageReturns(runOutput));
      setCopiedOut(true);
      setTimeout(() => setCopiedOut(false), 1600);
    } catch {
      // Ignore
    }
  };

  const handleDownload = () => {
    const filename = title.includes(".")
      ? title
      : `snippet.${getDefaultExtension(lang, previewKind)}`;
    const blob = new Blob([rawCode], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleRun = useCallback(async () => {
    if (!runnableKind || isStreaming) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setRunStatus("running");
    setRunExitCode(null);
    setRunOutput("");

    try {
      let command = "";
      const hash = simpleHash(rawCode);

      if (runnableKind === "shell") {
        // Strip leading `$ ` prompt prefixes on lines if the model included them
        command = rawCode
          .split("\n")
          .map((line) => line.replace(/^\s*\$\s+/, ""))
          .join("\n")
          .trim();
      } else if (runnableKind === "js") {
        const looksEsm =
          /\b(?:import\s+[\s\S]+?\s+from\s+|export\s+(?:default|const|let|var|function|class|async)\b)/.test(
            rawCode
          ) || lang.toLowerCase() === "mjs";
        const ext = lang.toLowerCase() === "cjs" ? "cjs" : looksEsm ? "mjs" : "js";
        const filePath = `.cortex-run/snippet-${hash}.${ext}`;
        await writeWorkspaceFile(filePath, rawCode);
        command = `node ${filePath}`;
      } else if (runnableKind === "ts") {
        const filePath = `.cortex-run/snippet-${hash}.ts`;
        await writeWorkspaceFile(filePath, rawCode);
        command = `npx --yes tsx ${filePath}`;
      }

      if (!command) {
        setRunStatus("done");
        setRunExitCode(0);
        return;
      }

      const result = await runWorkspaceCommand(
        command,
        (chunk) => {
          setRunOutput((prev) => applyCarriageReturns(prev + chunk));
        },
        { signal: controller.signal, timeoutMs: 60_000 }
      );

      setRunOutput(result.output);
      setRunExitCode(result.exitCode);
      setRunStatus(result.exitCode === 0 ? "done" : "error");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to run snippet in browser sandbox.";
      setRunOutput(message);
      setRunExitCode(1);
      setRunStatus("error");
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }, [isStreaming, lang, rawCode, runnableKind]);

  const handleStopRun = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const cleanConsoleOutput = useMemo(
    () => (runOutput ? applyCarriageReturns(runOutput) : ""),
    [runOutput]
  );

  const renderHeaderControls = (inFullscreen: boolean) => (
    <div className="flex shrink-0 items-center gap-1.5">
      {/* Segmented Code | Preview pill toggle for HTML & SVG */}
      {previewKind && (
        <div
          role="tablist"
          aria-label="View mode"
          className="inline-flex items-center rounded-full border border-zinc-200 bg-zinc-100 p-0.5 text-[12px] font-medium dark:border-zinc-800 dark:bg-[#0A0A0B]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "code"}
            onClick={() => {
              userToggledRef.current = true;
              setMode("code");
            }}
            className={`rounded-full px-2.5 py-0.5 transition-colors ${
              mode === "code"
                ? "bg-white text-zinc-900 shadow-2xs dark:bg-[#222226] dark:text-zinc-100"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
          >
            {t("markdown.code")}
          </button>
          <span
            className="mx-0.5 h-3 w-px bg-zinc-300 dark:bg-zinc-800"
            aria-hidden="true"
          />
          <button
            type="button"
            role="tab"
            aria-selected={mode === "preview"}
            onClick={() => {
              userToggledRef.current = true;
              setMode("preview");
            }}
            className={`rounded-full px-2.5 py-0.5 transition-colors ${
              mode === "preview"
                ? "bg-white text-zinc-900 shadow-2xs dark:bg-[#222226] dark:text-zinc-100"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
          >
            {t("markdown.preview")}
          </button>
        </div>
      )}

      {/* Run / Stop button for JS / TS / Shell */}
      {runnableKind && !inFullscreen && (
        runStatus === "running" ? (
          <button
            type="button"
            onClick={handleStopRun}
            aria-label={t("markdown.stopSnippetAria")}
            className="pressable inline-flex h-7 items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-200/80 px-2.5 text-[11.5px] font-medium text-zinc-900 transition-colors hover:bg-zinc-300 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
          >
            <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
            <span>{t("common.stop")}</span>
          </button>
        ) : (
          <button
            type="button"
            disabled={isStreaming}
            onClick={() => void handleRun()}
            aria-label={t("markdown.runInSandboxAria", { title })}
            className="pressable inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 px-2.5 text-[11.5px] font-medium text-zinc-900 transition-colors hover:border-zinc-300 hover:bg-zinc-200/70 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-800 dark:bg-[#18181B] dark:text-zinc-100 dark:hover:border-zinc-700 dark:hover:bg-zinc-800"
          >
            <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
            <span>{t("markdown.run")}</span>
          </button>
        )
      )}

      {/* Reload iframe button inside fullscreen preview */}
      {inFullscreen && previewKind && mode === "preview" && (
        <button
          type="button"
          onClick={() => setIframeKey((k) => k + 1)}
          aria-label={t("markdown.reloadPreview")}
          title={t("markdown.reloadPreview")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        >
          <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.7} />
        </button>
      )}

      {/* Copy code button on all blocks */}
      <button
        type="button"
        onClick={() => void handleCopyCode()}
        aria-label={t("markdown.copyCode")}
        title={copied ? t("common.copied") : t("markdown.copyCode")}
        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
      >
        {copied ? (
          <Check className="h-3.5 w-3.5 text-zinc-900 dark:text-zinc-100" strokeWidth={2.2} />
        ) : (
          <Copy className="h-3.5 w-3.5" strokeWidth={1.7} />
        )}
      </button>

      {/* Download button inside fullscreen modal */}
      {inFullscreen && (
        <button
          type="button"
          onClick={handleDownload}
          aria-label={t("markdown.downloadFile")}
          title={t("markdown.downloadFile")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        >
          <Download className="h-3.5 w-3.5" strokeWidth={1.7} />
        </button>
      )}

      {/* Fullscreen expand / collapse icon button */}
      {previewKind && (
        <button
          type="button"
          onClick={() => setFullscreen((f) => !f)}
          aria-label={inFullscreen ? t("markdown.exitFullscreenAria") : t("markdown.expandPreviewAria")}
          title={inFullscreen ? t("markdown.exitFullscreenTitle") : t("markdown.fullscreenTitle")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
        >
          {inFullscreen ? (
            <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.7} />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.7} />
          )}
        </button>
      )}
    </div>
  );

  return (
    <>
      <div className="my-3.5 w-full overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-[#121214]">
        {/* Header Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-zinc-200 bg-white px-3.5 py-2 dark:border-zinc-800 dark:bg-[#121214]">
          <span className="truncate text-[13px] font-medium tracking-[-0.01em] text-zinc-800 dark:text-zinc-200">
            {title}
          </span>
          {renderHeaderControls(false)}
        </div>

        {/* Body: Live Sandboxed Preview OR Highlighted Code */}
        {previewKind && mode === "preview" ? (
          <div className="bg-zinc-100 p-2.5 dark:bg-[#0D0D0F]">
            <div className="overflow-hidden rounded-lg border border-zinc-200 bg-[#18181B] dark:border-zinc-800/80">
              <iframe
                key={iframeKey}
                title={t("markdown.previewTitle", { title })}
                sandbox="allow-scripts"
                srcDoc={srcDoc}
                className="block h-[290px] min-h-[260px] w-full border-0 bg-[#18181B]"
              />
            </div>
          </div>
        ) : (
          <div className="terminal-scroll max-h-[420px] overflow-x-auto overflow-y-auto bg-zinc-50 px-3.5 py-3 dark:bg-[#0D0D0F]">
            <pre className="m-0 font-mono text-[12.5px] leading-[1.65]">{highlightedNode}</pre>
          </div>
        )}

        {/* Inline WebContainer Console Output for JS / TS / Shell */}
        {runnableKind && runStatus !== "idle" && (
          <div className="border-t border-zinc-200 bg-zinc-50 font-mono text-xs dark:border-zinc-800 dark:bg-[#0D0D0F]">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-200/80 bg-zinc-100/70 px-3.5 py-1.5 dark:border-zinc-800/80 dark:bg-[#121214]">
              <div className="flex items-center gap-2 font-sans text-[11.5px] font-medium">
                <span className="text-zinc-500">{t("markdown.console")}</span>
                <span className="inline-flex items-center gap-1.5 text-zinc-600 dark:text-zinc-400">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      runStatus === "running"
                        ? "bg-amber-400/85 animate-pulse"
                        : runStatus === "done"
                        ? "bg-[#659E78]"
                        : "bg-red-500/85"
                    }`}
                    aria-hidden="true"
                  />
                  <span>
                    {runStatus === "running"
                      ? t("markdown.running")
                      : t("markdown.exitCode", { code: runExitCode ?? (runStatus === "done" ? 0 : 1) })}
                  </span>
                </span>
              </div>

              <div className="flex items-center gap-1">
                {cleanConsoleOutput && (
                  <button
                    type="button"
                    onClick={() => void handleCopyOutput()}
                    aria-label={t("markdown.copyConsoleAria")}
                    title={copiedOut ? t("common.copied") : t("markdown.copyOutputTitle")}
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    {copiedOut ? (
                      <Check className="h-3 w-3" strokeWidth={2.2} />
                    ) : (
                      <Copy className="h-3 w-3" strokeWidth={1.7} />
                    )}
                  </button>
                )}
                {runStatus !== "running" && (
                  <button
                    type="button"
                    onClick={() => {
                      setRunStatus("idle");
                      setRunOutput("");
                      setRunExitCode(null);
                    }}
                    aria-label={t("markdown.clearConsoleAria")}
                    title={t("common.clear")}
                    className="inline-flex h-5 w-5 items-center justify-center rounded text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <X className="h-3 w-3" strokeWidth={1.8} />
                  </button>
                )}
              </div>
            </div>

            <div
              ref={consoleRef}
              className="terminal-scroll max-h-[200px] overflow-x-auto overflow-y-auto px-3.5 py-2.5 text-[12px] leading-[1.6]"
            >
              {cleanConsoleOutput ? (
                <pre
                  className={`m-0 font-mono whitespace-pre-wrap break-words ${
                    runStatus === "error"
                      ? "text-red-600 dark:text-red-300/90"
                      : "text-zinc-800 dark:text-zinc-200"
                  }`}
                >
                  {cleanConsoleOutput}
                </pre>
              ) : runStatus === "running" ? (
                <span className="text-zinc-500 cortex-pulse">{t("markdown.runningInSandbox")}</span>
              ) : (
                <span className="text-zinc-500">(no output)</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Fullscreen Live Preview / Code Modal */}
      {fullscreen && previewKind && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("markdown.fullscreenViewAria", { title })}
          className="fixed inset-0 z-50 flex flex-col bg-[#0A0A0B]"
        >
          <div className="flex h-13 shrink-0 items-center justify-between gap-2 border-b border-[#222226] bg-[#121214] px-4">
            <span className="truncate text-[13.5px] font-medium text-zinc-100">{title}</span>
            {renderHeaderControls(true)}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden bg-[#0D0D0F]">
            {mode === "preview" ? (
              <iframe
                key={`fs-${iframeKey}`}
                title={t("markdown.fullscreenPreviewTitle", { title })}
                sandbox="allow-scripts"
                srcDoc={srcDoc}
                className="block h-full w-full border-0 bg-[#18181B]"
              />
            ) : (
              <div className="terminal-scroll h-full overflow-auto p-5">
                <pre className="m-0 font-mono text-[13px] leading-[1.7] text-zinc-100">
                  {highlightedNode}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function MarkdownRenderer({ content, isStreaming = false }: MarkdownRendererProps) {
  return (
    <div className="cortex-markdown min-w-0 space-y-3 text-[15px] leading-[1.65] text-[var(--ink-primary)]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        components={{
          pre({ children }) {
            const child = Array.isArray(children) ? children[0] : children;
            if (isValidElement<{ className?: string; children?: ReactNode; node?: { data?: { meta?: string } } }>(child)) {
              const className = child.props.className || "";
              const langMatch = className.match(/language-([A-Za-z0-9_+-]+)/);
              const lang = langMatch?.[1] || "";
              const meta = child.props.node?.data?.meta || "";
              const rawCode = extractPlainText(child.props.children).replace(/\n$/, "");

              return (
                <InlineCodeCard
                  lang={lang}
                  meta={meta}
                  rawCode={rawCode}
                  highlightedNode={child}
                  isStreaming={isStreaming}
                />
              );
            }
            return (
              <pre className="my-3 overflow-x-auto rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 font-mono text-[12.5px] leading-relaxed dark:border-zinc-800 dark:bg-[#0D0D0F]">
                {children}
              </pre>
            );
          },
          code({ className, children, ...rest }) {
            const isBlock = Boolean(className && /language-|hljs/.test(className));
            if (isBlock) {
              return (
                <code className={className} {...rest}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-bubble)] px-1.5 py-0.5 font-mono text-[0.86em] text-[var(--ink-primary)]"
                {...rest}
              >
                {children}
              </code>
            );
          },
          p({ children }) {
            return <p className="m-0 leading-[1.65] text-[var(--ink-primary)]">{children}</p>;
          },
          h1({ children }) {
            return (
              <h1 className="mt-5 mb-2 text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)] first:mt-0">
                {children}
              </h1>
            );
          },
          h2({ children }) {
            return (
              <h2 className="mt-5 mb-2 text-[17.5px] font-semibold tracking-[-0.018em] text-[var(--ink-primary)] first:mt-0">
                {children}
              </h2>
            );
          },
          h3({ children }) {
            return (
              <h3 className="mt-4 mb-1.5 text-[15.5px] font-semibold tracking-[-0.012em] text-[var(--ink-primary)] first:mt-0">
                {children}
              </h3>
            );
          },
          h4({ children }) {
            return (
              <h4 className="mt-3 mb-1 text-[14.5px] font-semibold text-[var(--ink-secondary)]">
                {children}
              </h4>
            );
          },
          ul({ children }) {
            return <ul className="my-2 list-disc space-y-1.5 pl-5">{children}</ul>;
          },
          ol({ children }) {
            return <ol className="my-2 list-decimal space-y-1.5 pl-5">{children}</ol>;
          },
          li({ children }) {
            return <li className="leading-[1.6] text-[var(--ink-primary)]">{children}</li>;
          },
          blockquote({ children }) {
            return (
              <blockquote className="my-3 border-l-2 border-zinc-400 pl-3.5 text-[var(--ink-muted)] dark:border-zinc-700">
                {children}
              </blockquote>
            );
          },
          hr() {
            return <hr className="my-4 border-0 border-t border-[var(--border-hairline)]" />;
          },
          a({ href, children }) {
            const safe =
              typeof href === "string" && /^https?:\/\//i.test(href.trim()) ? href.trim() : undefined;
            if (!safe) return <span className="underline decoration-zinc-600">{children}</span>;
            return (
              <a
                href={safe}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--ink-primary)] underline decoration-zinc-500 underline-offset-3 transition-colors hover:decoration-zinc-200"
              >
                {children}
              </a>
            );
          },
          table({ children }) {
            return (
              <div className="terminal-scroll my-3 w-full overflow-x-auto rounded-xl border border-[var(--border-hairline)]">
                <table className="w-full border-collapse text-left text-[13px]">{children}</table>
              </div>
            );
          },
          thead({ children }) {
            return (
              <thead className="border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--ink-muted)]">
                {children}
              </thead>
            );
          },
          th({ children }) {
            return <th className="px-3 py-2 font-medium">{children}</th>;
          },
          td({ children }) {
            return (
              <td className="border-t border-[var(--border-hairline)] px-3 py-2 text-[var(--ink-secondary)]">
                {children}
              </td>
            );
          },
          strong({ children }) {
            return <strong className="font-semibold text-[var(--ink-primary)]">{children}</strong>;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
