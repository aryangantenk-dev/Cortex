import type { Artifact, ArtifactKind, ChatMessage } from "./types";

const EXTENSION_MAP: Record<string, string> = {
  html: "html",
  htm: "html",
  svg: "svg",
  xml: "xml",
  css: "css",
  scss: "scss",
  javascript: "js",
  js: "js",
  jsx: "jsx",
  typescript: "ts",
  ts: "ts",
  tsx: "tsx",
  python: "py",
  py: "py",
  rust: "rs",
  go: "go",
  java: "java",
  cpp: "cpp",
  c: "c",
  csharp: "cs",
  ruby: "rb",
  php: "php",
  swift: "swift",
  kotlin: "kt",
  sql: "sql",
  json: "json",
  yaml: "yaml",
  yml: "yml",
  toml: "toml",
  markdown: "md",
  md: "md",
  bash: "sh",
  sh: "sh",
  shell: "sh",
  zsh: "sh",
  dockerfile: "Dockerfile",
  graphql: "graphql",
  text: "txt",
  plaintext: "txt",
  csv: "csv",
};

const LANGUAGE_LABELS: Record<string, string> = {
  html: "HTML",
  htm: "HTML",
  svg: "SVG",
  css: "CSS",
  scss: "SCSS",
  js: "JavaScript",
  javascript: "JavaScript",
  jsx: "React JSX",
  ts: "TypeScript",
  typescript: "TypeScript",
  tsx: "React TSX",
  py: "Python",
  python: "Python",
  rs: "Rust",
  rust: "Rust",
  go: "Go",
  sql: "SQL",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  md: "Markdown",
  markdown: "Markdown",
  sh: "Shell",
  bash: "Bash",
  csv: "CSV",
  cpp: "C++",
  java: "Java",
  swift: "Swift",
};

export function formatLanguageLabel(lang: string): string {
  const key = lang.toLowerCase().trim();
  if (!key) return "Plain Text";
  return LANGUAGE_LABELS[key] ?? key.toUpperCase();
}

export function getFileExtension(lang: string): string {
  const key = lang.toLowerCase().trim();
  return EXTENSION_MAP[key] ?? "txt";
}

export function slugifyFilename(title: string, lang: string): string {
  const ext = getFileExtension(lang);
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (ext === "Dockerfile") return "Dockerfile";
  return `${base || "artifact"}.${ext}`;
}

export function classifyArtifactKind(lang: string, content: string): ArtifactKind {
  const lower = lang.toLowerCase().trim();
  const trimmed = content.trim();
  if (lower === "svg" || (trimmed.startsWith("<svg") && trimmed.includes("</svg>"))) {
    return "svg";
  }
  if (
    lower === "html" ||
    lower === "htm" ||
    trimmed.toLowerCase().startsWith("<!doctype html") ||
    trimmed.toLowerCase().startsWith("<html")
  ) {
    return "html";
  }
  if (lower === "markdown" || lower === "md") {
    return "markdown";
  }
  return "code";
}

export function isPreviewableKind(kind: ArtifactKind): boolean {
  return kind === "html" || kind === "svg" || kind === "markdown";
}

/**
 * Determine whether a fenced code block qualifies as an openable Artifact card.
 * Previewable blocks (HTML/SVG) qualify even when concise; other code blocks
 * qualify once substantial (>= 10 lines or >= 320 chars).
 */
export function isSubstantialBlock(language: string, content: string): boolean {
  const kind = classifyArtifactKind(language, content);
  const trimmed = content.trim();
  const lines = trimmed.split(/\r?\n/).length;

  if (kind === "svg" && trimmed.includes("<svg")) return lines >= 3 || trimmed.length >= 120;
  if (kind === "html") return lines >= 6 || trimmed.length >= 180;
  if (kind === "markdown") return lines >= 10 || trimmed.length >= 340;
  return lines >= 10 || trimmed.length >= 320;
}

export function deriveArtifactTitle(
  language: string,
  content: string,
  meta?: string,
  fallbackIndex = 0
): string {
  // 1. Check code fence meta for filename/title (e.g. ```tsx title="Counter" or ```ts src/utils.ts)
  if (meta) {
    const titleMatch = meta.match(/title=["']([^"']+)["']/i);
    if (titleMatch?.[1]) return titleMatch[1].trim();
    const fileMatch = meta.match(/(?:file(?:name)?=)?["']?([\w./-]+\.[a-z0-9]+)["']?/i);
    if (fileMatch?.[1]) return fileMatch[1].trim();
  }

  const kind = classifyArtifactKind(language, content);
  const trimmed = content.trim();

  // 2. HTML <title>
  if (kind === "html") {
    const match = trimmed.match(/<title[^>]*>([^<]{2,64})<\/title>/i);
    if (match?.[1]?.trim()) return match[1].trim();
    const h1 = trimmed.match(/<h1[^>]*>([^<]{2,64})<\/h1>/i);
    if (h1?.[1]?.trim()) return h1[1].trim();
    return fallbackIndex === 0 ? "Interactive HTML Preview" : `HTML Document ${fallbackIndex + 1}`;
  }

  // 3. SVG <title>
  if (kind === "svg") {
    const match = trimmed.match(/<title[^>]*>([^<]{2,64})<\/title>/i);
    if (match?.[1]?.trim()) return match[1].trim();
    return fallbackIndex === 0 ? "Vector Illustration" : `SVG Graphic ${fallbackIndex + 1}`;
  }

  // 4. Markdown first heading
  if (kind === "markdown") {
    const heading = trimmed.match(/^#{1,3}\s+(.{2,64})$/m);
    if (heading?.[1]?.trim()) return heading[1].replace(/[*_`]/g, "").trim();
    return "Markdown Document";
  }

  // 5. Common first-line file header comment
  const firstLine = trimmed.split(/\r?\n/)[0] ?? "";
  const commentFile = firstLine.match(
    /^(?:\/\/|#|\/\*|--)\s*(?:file:\s*)?([\w./-]+\.[a-z0-9]{1,8})(?:\s*\*\/)?$/i
  );
  if (commentFile?.[1]) return commentFile[1];

  // 6. Exported component / function / class name
  const symbolMatch = trimmed.match(
    /(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function|class|interface|type|const|def|struct|fn)\s+([A-Za-z_][A-Za-z0-9_]{1,40})/
  );
  if (symbolMatch?.[1]) {
    const label = formatLanguageLabel(language);
    return `${symbolMatch[1]} · ${label}`;
  }

  const label = formatLanguageLabel(language);
  return fallbackIndex === 0 ? `${label} Snippet` : `${label} Snippet ${fallbackIndex + 1}`;
}

/**
 * Deterministic hash of small string to help match rendered code blocks to artifacts.
 */
export function buildArtifactId(messageId: string, index: number): string {
  return `${messageId}:artifact:${index}`;
}

/**
 * Extract all substantial fenced code blocks from a single assistant message.
 */
export function extractArtifactsFromMessage(message: ChatMessage): Artifact[] {
  if (message.role !== "assistant" || !message.content) return [];
  const artifacts: Artifact[] = [];
  const fenceRegex = /```([a-zA-Z0-9_+-]*)(?:[ \t]+([^\r\n]*))?\r?\n([\s\S]*?)```/g;

  let match: RegExpExecArray | null;
  let blockIndex = 0;

  while ((match = fenceRegex.exec(message.content)) !== null) {
    const rawLang = (match[1] || "").trim().toLowerCase();
    const meta = (match[2] || "").trim();
    const code = match[3].replace(/\r?\n$/, "");

    if (isSubstantialBlock(rawLang, code)) {
      const kind = classifyArtifactKind(rawLang, code);
      const title = deriveArtifactTitle(rawLang, code, meta, artifacts.length);
      artifacts.push({
        id: buildArtifactId(message.id, blockIndex),
        messageId: message.id,
        index: blockIndex,
        title,
        language: rawLang || (kind === "svg" ? "svg" : kind === "html" ? "html" : "text"),
        kind,
        content: code,
        lineCount: code.split(/\r?\n/).length,
        previewable: isPreviewableKind(kind),
        version: 1,
      });
    }
    blockIndex++;
  }

  return artifacts;
}

export function extractArtifactsFromMessages(messages: ChatMessage[]): Artifact[] {
  const all: Artifact[] = [];
  const titleCounts = new Map<string, number>();

  for (const msg of messages) {
    const extracted = extractArtifactsFromMessage(msg);
    for (const item of extracted) {
      const prev = titleCounts.get(item.title) ?? 0;
      const version = prev + 1;
      titleCounts.set(item.title, version);
      all.push({ ...item, version });
    }
  }
  return all;
}

/**
 * Build a safe, self-contained HTML srcDoc for the sandboxed preview iframe.
 */
export function buildPreviewSrcDoc(artifact: Artifact, theme: "light" | "dark"): string {
  const bg = theme === "dark" ? "#191816" : "#FAF9F5";
  const fg = theme === "dark" ? "#ECEAE4" : "#1A1917";
  const muted = theme === "dark" ? "#A39E93" : "#6B675E";
  const border = theme === "dark" ? "#302E2A" : "#E5E2DC";
  const surface = theme === "dark" ? "#22211E" : "#F3F1EC";
  const accent = theme === "dark" ? "#D97757" : "#C96442";

  if (artifact.kind === "svg") {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 24px;
    width: 100%;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    background: ${bg};
    background-image: radial-gradient(${border} 1px, transparent 1px);
    background-size: 20px 20px;
    color: ${fg};
  }
  svg {
    max-width: 100%;
    max-height: calc(100vh - 48px);
    height: auto;
    display: block;
  }
</style>
</head>
<body>${artifact.content}</body>
</html>`;
  }

  if (artifact.kind === "markdown") {
    const escaped = renderSimpleMarkdownToHtml(artifact.content);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 36px 40px;
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 15px;
    line-height: 1.7;
    max-width: 68ch;
  }
  h1, h2, h3 {
    font-family: Georgia, "Times New Roman", serif;
    letter-spacing: -0.02em;
    line-height: 1.25;
    margin-top: 1.6em;
    margin-bottom: 0.5em;
  }
  h1 { font-size: 2rem; margin-top: 0; }
  h2 { font-size: 1.4rem; border-bottom: 1px solid ${border}; padding-bottom: 0.25em; }
  p { margin: 0 0 1em; }
  blockquote {
    margin: 1.2em 0;
    padding: 0.25em 1em;
    border-left: 2px solid ${accent};
    color: ${muted};
    font-style: italic;
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.875em;
    background: ${surface};
    padding: 0.15em 0.4em;
    border-radius: 4px;
    border: 1px solid ${border};
  }
  pre {
    background: ${surface};
    border: 1px solid ${border};
    border-radius: 8px;
    padding: 14px 16px;
    overflow-x: auto;
  }
  pre code { border: none; padding: 0; background: transparent; }
  ul, ol { padding-left: 1.5em; margin: 0 0 1em; }
  li { margin-bottom: 0.35em; }
  hr { border: none; border-top: 1px solid ${border}; margin: 2em 0; }
  a { color: ${accent}; }
</style>
</head>
<body>${escaped}</body>
</html>`;
  }

  // HTML
  const trimmed = artifact.content.trim();
  const isFullDoc = /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed);
  if (isFullDoc) {
    return trimmed;
  }

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px;
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    line-height: 1.6;
  }
</style>
</head>
<body>${trimmed}</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderSimpleMarkdownToHtml(md: string): string {
  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;

  const formatInline = (str: string) =>
    escapeHtml(str)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\*([^*]+)\*/g, "<em>$1</em>");

  for (const line of lines) {
    if (/^###\s+/.test(line)) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h3>${formatInline(line.replace(/^###\s+/, ""))}</h3>`);
    } else if (/^##\s+/.test(line)) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h2>${formatInline(line.replace(/^##\s+/, ""))}</h2>`);
    } else if (/^#\s+/.test(line)) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<h1>${formatInline(line.replace(/^#\s+/, ""))}</h1>`);
    } else if (/^>\s?/.test(line)) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<blockquote>${formatInline(line.replace(/^>\s?/, ""))}</blockquote>`);
    } else if (/^[-*]\s+/.test(line)) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${formatInline(line.replace(/^[-*]\s+/, ""))}</li>`);
    } else if (/^---+$/.test(line.trim())) {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push("<hr />");
    } else if (line.trim() === "") {
      if (inList) { out.push("</ul>"); inList = false; }
    } else {
      if (inList) { out.push("</ul>"); inList = false; }
      out.push(`<p>${formatInline(line)}</p>`);
    }
  }
  if (inList) out.push("</ul>");
  return out.join("\n");
}
