import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { WebSearchResult } from "./types";

export const MAX_FETCH_CHARS = 12_000;
export const MAX_FETCH_BYTES = 2 * 1024 * 1024; // 2 MB raw cap

const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DESKTOP_FIREFOX_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

const WIKIPEDIA_UA = "CortexAssistant/1.0 (https://cortexaifree.vercel.app; web-search-tool)";

export const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent": DESKTOP_CHROME_UA,
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
};

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  bull: "•",
  middot: "·",
  laquo: "«",
  raquo: "»",
  times: "×",
  divide: "÷",
  plusmn: "±",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  rarr: "→",
  larr: "←",
  uarr: "↑",
  darr: "↓",
  deg: "°",
  sect: "§",
  para: "¶",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwnj: "",
  zwj: "",
  shy: "",
};

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  return input.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{1,12});/g,
    (match, body: string) => {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        const cp = Number.parseInt(body.slice(2), 16);
        if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return match;
          }
        }
        return match;
      }
      if (body.startsWith("#")) {
        const cp = Number.parseInt(body.slice(1), 10);
        if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
          try {
            return String.fromCodePoint(cp);
          } catch {
            return match;
          }
        }
        return match;
      }
      const mapped = NAMED_ENTITIES[body.toLowerCase()];
      return mapped !== undefined ? mapped : match;
    }
  );
}

export function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function getHostname(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return rawUrl.replace(/^https?:\/\//i, "").split("/")[0]?.slice(0, 64) || "website";
  }
}

export function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// SSRF Protection
// ---------------------------------------------------------------------------

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function expandIpv6Groups(rawIp: string): number[] | null {
  const ip = rawIp.split("%")[0].toLowerCase();
  const hasIpv4Tail = ip.includes(".");
  let normalized = ip;
  if (hasIpv4Tail) {
    const lastColon = ip.lastIndexOf(":");
    if (lastColon === -1) return null;
    const v4Part = ip.slice(lastColon + 1);
    const octets = v4Part.split(".").map((p) => Number.parseInt(p, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const full = [...left, ...Array<string>(Math.max(0, missing)).fill("0"), ...right];
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

export function isPrivateIp(rawIp: string): boolean {
  const cleaned = rawIp.replace(/^\[|\]$/g, "").split("%")[0].trim();
  const version = isIP(cleaned);
  if (version === 4) {
    const octets = cleaned.split(".").map((p) => Number.parseInt(p, 10));
    if (octets.length !== 4) return true;
    return isPrivateIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }
  if (version === 6) {
    const g = expandIpv6Groups(cleaned);
    if (!g) return true;
    // :: and ::1
    if (g.slice(0, 7).every((x) => x === 0) && (g[7] === 0 || g[7] === 1)) {
      return true;
    }
    // ::ffff:0:0/96 IPv4-mapped
    if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
      const a = (g[6] >> 8) & 0xff;
      const b = g[6] & 0xff;
      const c = (g[7] >> 8) & 0xff;
      const d = g[7] & 0xff;
      return isPrivateIpv4Octets(a, b, c, d);
    }
    // 64:ff9b::/96 NAT64
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      const a = (g[6] >> 8) & 0xff;
      const b = g[6] & 0xff;
      const c = (g[7] >> 8) & 0xff;
      const d = g[7] & 0xff;
      return isPrivateIpv4Octets(a, b, c, d);
    }
    // 2002::/16 6to4
    if (g[0] === 0x2002) {
      const a = (g[1] >> 8) & 0xff;
      const b = g[1] & 0xff;
      const c = (g[2] >> 8) & 0xff;
      const d = g[2] & 0xff;
      return isPrivateIpv4Octets(a, b, c, d);
    }
    // fc00::/7 Unique local address
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 Link-local
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 Site-local deprecated
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 Multicast
    if ((g[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 Documentation
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    return false;
  }
  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL format. Provide a full http:// or https:// URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol '${parsed.protocol}'. Only http and https are allowed.`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (!host) {
    throw new Error("URL must include a hostname.");
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localdomain") ||
    host.endsWith(".home.arpa")
  ) {
    throw new Error(`Access to local or internal host '${host}' is blocked.`);
  }

  // Block integer/hex/octal obfuscated IP literals directly if Node parsed them into an IP
  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) {
      throw new Error(`Access to private or reserved IP address '${host}' is blocked.`);
    }
    return parsed;
  }

  if (!host.includes(".")) {
    throw new Error(`Single-label internal host '${host}' is blocked.`);
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve hostname '${host}'.`);
  }

  if (!records || records.length === 0) {
    throw new Error(`No DNS records found for '${host}'.`);
  }

  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new Error(`Hostname '${host}' resolves to a private or reserved IP address and is blocked.`);
    }
  }

  return parsed;
}

// ---------------------------------------------------------------------------
// Clean HTML -> Markdown / Readable Text Extraction
// ---------------------------------------------------------------------------

export function extractPageContent(
  html: string,
  maxChars = MAX_FETCH_CHARS
): { title: string; content: string; truncated: boolean } {
  const titleMatch =
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ||
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i) ||
    html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : "";

  const metaDescMatch =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i) ||
    html.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+name=["']description["'][^>]*>/i) ||
    html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i);
  const metaDesc = metaDescMatch ? stripTags(metaDescMatch[1]).slice(0, 400) : "";

  // Focus on <article> or <main> if it holds substantial text, else <body>
  let working = html;
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) working = bodyMatch[1];

  const stripNoiseTags = (src: string) =>
    src
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(
        /<(script|style|noscript|template|svg|canvas|iframe|object|embed|form|button|input|select|textarea|nav|footer|aside|dialog|menu)\b[^>]*>[\s\S]*?<\/\1>/gi,
        " "
      )
      .replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, " ")
      .replace(/<[^>]+(?:aria-hidden=["']true["']|role=["'](?:navigation|banner|contentinfo|complementary|search)["'])[^>]*>[\s\S]*?<\/(?:div|section|ul)>/gi, " ");

  const mainMatch = working.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const articleMatch = working.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const candidate = articleMatch?.[1] || mainMatch?.[1];
  if (candidate && stripTags(stripNoiseTags(candidate)).length >= 400) {
    working = candidate;
  }

  working = stripNoiseTags(working);

  // Preserve fenced code blocks safely using placeholder tokens
  const codeBlocks: string[] = [];
  working = working.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner: string) => {
    const langMatch = inner.match(/class=["'][^"']*(?:language|lang)-([a-zA-Z0-9_+-]+)[^"']*["']/i);
    const lang = langMatch ? langMatch[1].toLowerCase() : "";
    const code = decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))
      .replace(/\r\n/g, "\n")
      .trim();
    if (!code) return "\n";
    const idx = codeBlocks.length;
    codeBlocks.push(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
    return `\n\n@@CODEBLOCK_${idx}@@\n\n`;
  });

  // Preserve inline code
  working = working.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner: string) => {
    const text = stripTags(inner);
    if (!text) return "";
    return `\`${text.replace(/`/g, "'")}\``;
  });

  // Convert headings to Markdown
  for (let level = 1; level <= 6; level++) {
    const hashes = "#".repeat(level);
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    working = working.replace(re, (_m, inner: string) => {
      const text = stripTags(inner);
      return text ? `\n\n${hashes} ${text}\n\n` : "\n";
    });
  }

  // Convert links with meaningful text
  working = working.replace(
    /<a\b[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, inner: string) => {
      const label = stripTags(inner);
      const cleanHref = decodeHtmlEntities(href.trim());
      if (!label) return "";
      if (/^https?:\/\//i.test(cleanHref) && cleanHref.length < 220 && label !== cleanHref) {
        return `[${label}](${cleanHref})`;
      }
      return label;
    }
  );

  // Convert list items, table cells, blockquotes, line breaks, and paragraphs
  working = working
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "")
    .replace(/<blockquote\b[^>]*>/gi, "\n> ")
    .replace(/<\/blockquote>/gi, "\n")
    .replace(/<t[hd]\b[^>]*>/gi, " | ")
    .replace(/<\/tr>/gi, " |\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n---\n")
    .replace(/<\/(p|div|section|article|table|ul|ol|dl|dt|dd|figure|figcaption)>/gi, "\n\n")
    .replace(/<[^>]+>/g, " ");

  let text = decodeHtmlEntities(working);

  // Restore preserved code blocks
  text = text.replace(/@@CODEBLOCK_(\d+)@@/g, (_m, rawIdx: string) => {
    const idx = Number.parseInt(rawIdx, 10);
    return codeBlocks[idx] ?? "";
  });

  // Normalize whitespace without collapsing fenced code blocks
  const lines = text.split(/\r?\n/);
  const cleanedLines: string[] = [];
  let inFence = false;
  let blankStreak = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      blankStreak = 0;
      cleanedLines.push(trimmed);
      continue;
    }
    if (inFence) {
      cleanedLines.push(line.replace(/\s+$/, ""));
      continue;
    }
    const collapsed = trimmed.replace(/[ \t]{2,}/g, " ");
    if (!collapsed) {
      blankStreak += 1;
      if (blankStreak <= 1) cleanedLines.push("");
      continue;
    }
    blankStreak = 0;
    cleanedLines.push(collapsed);
  }

  let content = cleanedLines.join("\n").trim();

  if (content.length < 120 && metaDesc) {
    content = content ? `${metaDesc}\n\n${content}` : metaDesc;
  }

  let truncated = false;
  if (content.length > maxChars) {
    content = `${content.slice(0, maxChars).trimEnd()}\n\n… [content truncated at ${maxChars.toLocaleString()} characters]`;
    truncated = true;
  }

  return { title, content, truncated };
}

// ---------------------------------------------------------------------------
// Search Query Relevance & Deduplication Helpers
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "are",
  "was",
  "were",
  "what",
  "when",
  "where",
  "who",
  "why",
  "how",
  "about",
  "into",
  "your",
  "have",
  "has",
  "had",
  "not",
  "but",
  "can",
  "will",
  "just",
  "does",
  "did",
  "get",
  "new",
  "latest",
  "newest",
  "recent",
  "current",
  "best",
  "top",
  "official",
]);

function extractQueryTokens(query: string): string[] {
  const raw = query
    .toLowerCase()
    .replace(/[.+/\\_-]+/g, " ")
    .match(/[\p{L}\p{N}]{2,}/gu);
  if (!raw) return [];
  const filtered = raw.filter((t) => !STOP_WORDS.has(t));
  return Array.from(new Set(filtered.length > 0 ? filtered : raw));
}

function scoreResultRelevance(result: WebSearchResult, tokens: string[]): number {
  if (tokens.length === 0) return 1;
  const hay = `${result.title} ${result.url} ${result.snippet}`
    .toLowerCase()
    .replace(/[.+/\\_-]+/g, " ");
  let score = 0;
  for (const tok of tokens) {
    if (hay.includes(tok)) {
      score += result.title.toLowerCase().includes(tok) ? 2 : 1;
    }
  }
  return score;
}

export function dedupeAndClampResults(
  items: WebSearchResult[],
  maxResults: number
): WebSearchResult[] {
  const seen = new Set<string>();
  const out: WebSearchResult[] = [];
  for (const item of items) {
    if (!item.url || !isValidHttpUrl(item.url)) continue;
    const norm = item.url.replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push({
      title: item.title.trim().slice(0, 180) || getHostname(item.url),
      url: item.url.trim(),
      snippet: item.snippet.trim().slice(0, 420),
      hostname: item.hostname || getHostname(item.url),
    });
    if (out.length >= maxResults) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Search Provider Types
// ---------------------------------------------------------------------------

export interface ProviderOutcome {
  provider: string;
  results: WebSearchResult[];
  blocked?: boolean;
  error?: string;
}

// ---------------------------------------------------------------------------
// Keyed Official Providers (Tavily, Serper, Brave, SearXNG)
// ---------------------------------------------------------------------------

export async function searchTavily(
  query: string,
  maxResults: number,
  apiKey?: string,
  timeoutMs = 7_000
): Promise<ProviderOutcome> {
  const isKeyless = !apiKey;
  const provider = isKeyless ? "tavily-keyless" : "tavily";
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    } else {
      headers["X-Tavily-Access-Mode"] = "keyless";
    }

    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        query,
        search_depth: "basic",
        max_results: maxResults,
        include_answer: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });

    if (res.status === 429 || res.status === 401 || res.status === 403 || res.status === 432) {
      return {
        provider,
        results: [],
        blocked: true,
        error: `HTTP ${res.status}`,
      };
    }
    if (!res.ok) {
      return { provider, results: [], error: `HTTP ${res.status}` };
    }

    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };

    const parsed: WebSearchResult[] = (Array.isArray(data.results) ? data.results : [])
      .filter((r) => typeof r?.url === "string" && isValidHttpUrl(r.url))
      .map((r) => ({
        title: String(r.title || getHostname(String(r.url))).trim(),
        url: String(r.url).trim(),
        snippet: String(r.content || "").replace(/\s+/g, " ").trim().slice(0, 420),
        hostname: getHostname(String(r.url)),
      }));

    return { provider, results: dedupeAndClampResults(parsed, maxResults) };
  } catch (err) {
    return {
      provider,
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function extractWithTavilyKeyless(
  url: string,
  apiKey?: string,
  timeoutMs = 7_000
): Promise<{ title: string; content: string; truncated: boolean } | null> {
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    } else {
      headers["X-Tavily-Access-Mode"] = "keyless";
    }

    const res = await fetch("https://api.tavily.com/extract", {
      method: "POST",
      headers,
      body: JSON.stringify({ urls: [url] }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return null;

    const data = (await res.json()) as {
      results?: Array<{ url?: string; title?: string; raw_content?: string }>;
    };
    const first = data.results?.[0];
    const raw = typeof first?.raw_content === "string" ? first.raw_content.trim() : "";
    if (!raw || raw.length < 40) return null;

    let truncated = false;
    let content = raw;
    if (content.length > MAX_FETCH_CHARS) {
      content = `${content.slice(0, MAX_FETCH_CHARS).trimEnd()}\n\n… [content truncated at ${MAX_FETCH_CHARS.toLocaleString()} characters]`;
      truncated = true;
    }
    return {
      title: (typeof first?.title === "string" && first.title.trim()) || getHostname(url),
      content,
      truncated,
    };
  } catch {
    return null;
  }
}

export async function searchSerper(
  query: string,
  maxResults: number,
  apiKey: string,
  timeoutMs = 8_000
): Promise<ProviderOutcome> {
  try {
    const res = await fetch("https://google.serper.dev/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": apiKey,
      },
      body: JSON.stringify({ q: query, num: maxResults }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (res.status === 429 || res.status === 401 || res.status === 403) {
      return { provider: "serper", results: [], blocked: true, error: `HTTP ${res.status}` };
    }
    if (!res.ok) {
      return { provider: "serper", results: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      organic?: Array<{ title?: string; link?: string; snippet?: string }>;
    };
    const parsed: WebSearchResult[] = (Array.isArray(data.organic) ? data.organic : [])
      .filter((r) => typeof r?.link === "string" && isValidHttpUrl(r.link))
      .map((r) => ({
        title: String(r.title || getHostname(String(r.link))).trim(),
        url: String(r.link).trim(),
        snippet: String(r.snippet || "").replace(/\s+/g, " ").trim().slice(0, 420),
        hostname: getHostname(String(r.link)),
      }));
    return { provider: "serper", results: dedupeAndClampResults(parsed, maxResults) };
  } catch (err) {
    return {
      provider: "serper",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function searchBraveApi(
  query: string,
  maxResults: number,
  apiKey: string,
  timeoutMs = 8_000
): Promise<ProviderOutcome> {
  try {
    const endpoint = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(
      query
    )}&count=${maxResults}`;
    const res = await fetch(endpoint, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Subscription-Token": apiKey,
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (res.status === 429 || res.status === 401 || res.status === 403) {
      return { provider: "brave", results: [], blocked: true, error: `HTTP ${res.status}` };
    }
    if (!res.ok) {
      return { provider: "brave", results: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };
    const items = Array.isArray(data.web?.results) ? data.web.results : [];
    const parsed: WebSearchResult[] = items
      .filter((r) => typeof r?.url === "string" && isValidHttpUrl(r.url))
      .map((r) => ({
        title: stripTags(String(r.title || "")),
        url: String(r.url).trim(),
        snippet: stripTags(String(r.description || "")).slice(0, 420),
        hostname: getHostname(String(r.url)),
      }));
    return { provider: "brave", results: dedupeAndClampResults(parsed, maxResults) };
  } catch (err) {
    return {
      provider: "brave",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function searchSearxng(
  query: string,
  maxResults: number,
  baseUrl: string,
  timeoutMs = 7_000
): Promise<ProviderOutcome> {
  try {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    const res = await fetch(
      `${cleanBase}/search?q=${encodeURIComponent(query)}&format=json&language=en`,
      {
        headers: { Accept: "application/json", "User-Agent": DESKTOP_CHROME_UA },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      }
    );
    if (!res.ok) {
      return {
        provider: "searxng",
        results: [],
        blocked: res.status === 403 || res.status === 429,
        error: `HTTP ${res.status}`,
      };
    }
    const data = (await res.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string }>;
    };
    const parsed: WebSearchResult[] = (Array.isArray(data.results) ? data.results : [])
      .filter((r) => typeof r?.url === "string" && isValidHttpUrl(r.url))
      .map((r) => ({
        title: stripTags(String(r.title || "")),
        url: String(r.url).trim(),
        snippet: stripTags(String(r.content || "")).slice(0, 420),
        hostname: getHostname(String(r.url)),
      }));
    return { provider: "searxng", results: dedupeAndClampResults(parsed, maxResults) };
  } catch (err) {
    return {
      provider: "searxng",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

// ---------------------------------------------------------------------------
// Keyless General Web HTML Parsers (Bing, DuckDuckGo, Yahoo)
// ---------------------------------------------------------------------------

export function decodeBingUrl(rawHref: string): string {
  const unescaped = decodeHtmlEntities(rawHref.trim());
  if (!/^https?:\/\/([a-z0-9-]+\.)?bing\.com\/ck\/a/i.test(unescaped)) {
    return unescaped;
  }
  try {
    const parsed = new URL(unescaped);
    const u = parsed.searchParams.get("u");
    if (!u) return unescaped;
    const b64 = u.startsWith("a1") ? u.slice(2) : u;
    const std = b64.replace(/-/g, "+").replace(/_/g, "/");
    const padded = std + "=".repeat((4 - (std.length % 4)) % 4);
    const decoded = Buffer.from(padded, "base64").toString("utf8").trim();
    return isValidHttpUrl(decoded) ? decoded : unescaped;
  } catch {
    return unescaped;
  }
}

export function parseBingHtml(html: string, query: string, maxResults: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const blockRegex = /<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(html)) !== null) {
    const block = match[1];
    const linkMatch =
      block.match(/<h2\b[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
      block.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>[\s\S]*?<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
    if (!linkMatch) continue;

    const url = decodeBingUrl(linkMatch[1]);
    if (!isValidHttpUrl(url)) continue;
    const host = getHostname(url);
    if (host === "bing.com" || host.endsWith(".bing.com")) continue;

    const title = stripTags(linkMatch[2]);
    if (!title) continue;

    const snippetMatch =
      block.match(/<div\b[^>]*class=["'][^"']*b_caption[^"']*["'][^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<p\b[^>]*class=["'][^"']*b_lineclamp[^"']*["'][^>]*>([\s\S]*?)<\/p>/i) ||
      block.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i);

    const snippet = snippetMatch
      ? stripTags(snippetMatch[1].replace(/<span\b[^>]*class=["'][^"']*algoSlug_icon[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, ""))
      : "";

    results.push({ title, url, snippet, hostname: host });
  }

  const deduped = dedupeAndClampResults(results, maxResults);

  // Guard against datacenter soft-blocks where Bing returns completely unrelated SERPs
  const tokens = extractQueryTokens(query);
  if (deduped.length > 0 && tokens.length > 0) {
    const matchedCount = deduped.filter((r) => scoreResultRelevance(r, tokens) > 0).length;
    if (matchedCount === 0) {
      return [];
    }
  }

  return deduped;
}

export async function searchBingHtml(
  query: string,
  maxResults: number,
  timeoutMs = 6_000
): Promise<ProviderOutcome> {
  try {
    const url = `https://www.bing.com/search?q=${encodeURIComponent(
      query
    )}&count=10&setlang=en-US&cc=us&FORM=PERE`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        ...BROWSER_HEADERS,
        Referer: "https://www.bing.com/",
        Cookie: "SRCHHPGUSR=SRCHLANG=en; _EDGE_S=mkt=en-us&ui=en-us",
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });

    if (res.status === 403 || res.status === 429 || res.status === 202) {
      return { provider: "bing", results: [], blocked: true, error: `HTTP ${res.status}` };
    }
    if (!res.ok) {
      return { provider: "bing", results: [], error: `HTTP ${res.status}` };
    }

    const html = await res.text();
    const results = parseBingHtml(html, query, maxResults);
    const looksBlocked =
      results.length === 0 &&
      (!html.includes("b_results") ||
        /captcha|challenge|one last step|solve the puzzle/i.test(html));

    return {
      provider: "bing",
      results,
      ...(looksBlocked ? { blocked: true, error: "Soft-blocked or challenge page" } : {}),
    };
  } catch (err) {
    return {
      provider: "bing",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export function decodeDuckDuckGoUrl(rawHref: string): string {
  let href = decodeHtmlEntities(rawHref.trim());
  if (href.startsWith("//")) href = `https:${href}`;
  if (href.startsWith("/")) href = `https://duckduckgo.com${href}`;
  try {
    const parsed = new URL(href);
    if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname.startsWith("/l/")) {
      const uddg = parsed.searchParams.get("uddg");
      if (uddg && isValidHttpUrl(uddg)) return uddg;
    }
    return isValidHttpUrl(href) ? href : "";
  } catch {
    return "";
  }
}

export function isDuckDuckGoChallenge(status: number, html: string): boolean {
  if (status === 202 || status === 403 || status === 418 || status === 429) {
    return true;
  }
  return /id=["']challenge-form["']|anomaly-modal|bots use duckduckgo|select all squares|cc=botnet|unexpected error\. please try again/i.test(
    html
  );
}

export function parseDuckDuckGoHtml(html: string, maxResults: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const chunks = html.split(/<div\b[^>]*class=["'][^"']*\bresult\b[^"']*results_links[^"']*["'][^>]*>/i);

  for (let i = 1; i < chunks.length; i++) {
    const chunk = chunks[i];
    if (/\bresult--ad\b/i.test(chunk.slice(0, 120))) continue;

    const anchorMatch =
      chunk.match(/<a\b[^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
      chunk.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*\bresult__a\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!anchorMatch) continue;

    const url = decodeDuckDuckGoUrl(anchorMatch[1]);
    if (!url || /duckduckgo\.com\/y\.js/i.test(url)) continue;

    const title = stripTags(anchorMatch[2]);
    if (!title) continue;

    const snippetMatch = chunk.match(
      /<(?:a|div|span)\b[^>]*class=["'][^"']*\bresult__snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|span)>/i
    );
    const snippet = snippetMatch ? stripTags(snippetMatch[1]) : "";

    results.push({ title, url, snippet, hostname: getHostname(url) });
  }

  return dedupeAndClampResults(results, maxResults);
}

export function parseDuckDuckGoLite(html: string, maxResults: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const linkRegex =
    /<a\b[^>]*class=["'][^"']*\bresult-link\b[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>|<a\b[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*\bresult-link\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;

  const links: Array<{ url: string; title: string; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRegex.exec(html)) !== null) {
    const rawHref = m[1] || m[3] || "";
    const rawTitle = m[2] || m[4] || "";
    const url = decodeDuckDuckGoUrl(rawHref);
    if (!url || /duckduckgo\.com\/y\.js/i.test(url)) continue;
    const title = stripTags(rawTitle);
    if (!title) continue;
    links.push({ url, title, index: m.index + m[0].length });
  }

  for (let i = 0; i < links.length; i++) {
    const start = links[i].index;
    const end = i + 1 < links.length ? links[i + 1].index : Math.min(html.length, start + 1500);
    const slice = html.slice(start, end);
    const snipMatch = slice.match(
      /<td\b[^>]*class=["'][^"']*\bresult-snippet\b[^"']*["'][^>]*>([\s\S]*?)<\/td>/i
    );
    const snippet = snipMatch ? stripTags(snipMatch[1]) : "";
    results.push({
      title: links[i].title,
      url: links[i].url,
      snippet,
      hostname: getHostname(links[i].url),
    });
  }

  return dedupeAndClampResults(results, maxResults);
}

export async function searchDuckDuckGoHtml(
  query: string,
  maxResults: number,
  timeoutMs = 5_500
): Promise<ProviderOutcome> {
  try {
    const body = new URLSearchParams({ q: query, kl: "us-en" });
    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        ...BROWSER_HEADERS,
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: "https://html.duckduckgo.com",
        Referer: "https://html.duckduckgo.com/",
      },
      body: body.toString(),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });

    const html = await res.text();
    if (isDuckDuckGoChallenge(res.status, html)) {
      return {
        provider: "duckduckgo",
        results: [],
        blocked: true,
        error: `Bot challenge (HTTP ${res.status})`,
      };
    }
    if (!res.ok) {
      return { provider: "duckduckgo", results: [], error: `HTTP ${res.status}` };
    }
    return { provider: "duckduckgo", results: parseDuckDuckGoHtml(html, maxResults) };
  } catch (err) {
    return {
      provider: "duckduckgo",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function searchDuckDuckGoLite(
  query: string,
  maxResults: number,
  timeoutMs = 5_500
): Promise<ProviderOutcome> {
  try {
    const res = await fetch(
      `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=us-en`,
      {
        method: "GET",
        headers: {
          ...BROWSER_HEADERS,
          "User-Agent": DESKTOP_FIREFOX_UA,
          Referer: "https://lite.duckduckgo.com/",
        },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      }
    );

    const html = await res.text();
    if (isDuckDuckGoChallenge(res.status, html)) {
      return {
        provider: "duckduckgo-lite",
        results: [],
        blocked: true,
        error: `Bot challenge (HTTP ${res.status})`,
      };
    }
    if (!res.ok) {
      return { provider: "duckduckgo-lite", results: [], error: `HTTP ${res.status}` };
    }
    return { provider: "duckduckgo-lite", results: parseDuckDuckGoLite(html, maxResults) };
  } catch (err) {
    return {
      provider: "duckduckgo-lite",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

function decodeYahooUrl(rawHref: string): string {
  const unescaped = decodeHtmlEntities(rawHref.trim());
  const ruMatch = unescaped.match(/\/RU=([^/]+)\/R[K0-9]/i);
  if (ruMatch) {
    try {
      const decoded = decodeURIComponent(ruMatch[1]);
      if (isValidHttpUrl(decoded)) return decoded;
    } catch {
      // fall through
    }
  }
  return isValidHttpUrl(unescaped) ? unescaped : "";
}

export async function searchYahooHtml(
  query: string,
  maxResults: number,
  timeoutMs = 5_500
): Promise<ProviderOutcome> {
  try {
    const res = await fetch(
      `https://search.yahoo.com/search?p=${encodeURIComponent(query)}&ei=UTF-8`,
      {
        method: "GET",
        headers: {
          ...BROWSER_HEADERS,
          Referer: "https://search.yahoo.com/",
        },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      }
    );

    if (res.status === 403 || res.status === 429 || res.status === 202) {
      return { provider: "yahoo", results: [], blocked: true, error: `HTTP ${res.status}` };
    }
    if (!res.ok) {
      return { provider: "yahoo", results: [], error: `HTTP ${res.status}` };
    }

    const html = await res.text();
    const results: WebSearchResult[] = [];
    const blocks = html.split(/<div\b[^>]*class=["'][^"']*\bdd\s+algo\b[^"']*["'][^>]*>/i);

    for (let i = 1; i < blocks.length; i++) {
      const block = blocks[i].slice(0, 4500);
      const linkMatch = block.match(
        /<h3\b[^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i
      );
      if (!linkMatch) continue;

      const url = decodeYahooUrl(linkMatch[1]);
      if (!url) continue;
      const host = getHostname(url);
      if (
        host === "yahoo.com" ||
        host.endsWith(".yahoo.com") ||
        host === "bing.com" ||
        host.endsWith(".bing.com")
      ) {
        continue;
      }

      const rawTitle = linkMatch[2].replace(/<span\b[^>]*class=["'][^"']*d-ib[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, " ");
      const title = stripTags(rawTitle);
      if (!title) continue;

      const snipMatch =
        block.match(/<div\b[^>]*class=["'][^"']*compText[^"']*["'][^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i) ||
        block.match(/<p\b[^>]*class=["'][^"']*s-desc[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
      const snippet = snipMatch ? stripTags(snipMatch[1]) : "";

      results.push({ title, url, snippet, hostname: host });
    }

    const deduped = dedupeAndClampResults(results, maxResults);
    const tokens = extractQueryTokens(query);
    const relevant =
      tokens.length > 0 && deduped.every((r) => scoreResultRelevance(r, tokens) === 0)
        ? []
        : deduped;

    return {
      provider: "yahoo",
      results: relevant,
      ...(relevant.length === 0 && /captcha|guce\.yahoo\.com|verify/i.test(html)
        ? { blocked: true, error: "Challenge or consent page" }
        : {}),
    };
  } catch (err) {
    return {
      provider: "yahoo",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

// ---------------------------------------------------------------------------
// Keyless Datacenter-Resilient Public Feeds & Official JSON APIs
// (Google News RSS, Hacker News Algolia, Wikipedia API, GitHub API)
// ---------------------------------------------------------------------------

function extractXmlTag(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = xml.match(re);
  if (!m) return "";
  return m[1].replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, "$1").trim();
}

export async function searchGoogleNewsRss(
  query: string,
  maxResults: number,
  timeoutMs = 5_000
): Promise<ProviderOutcome> {
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
      query
    )}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": DESKTOP_CHROME_UA,
        Accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        provider: "google-news",
        results: [],
        blocked: res.status === 429 || res.status === 403,
        error: `HTTP ${res.status}`,
      };
    }

    const xml = await res.text();
    const results: WebSearchResult[] = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let m: RegExpExecArray | null;

    while ((m = itemRegex.exec(xml)) !== null) {
      const item = m[1];
      const title = stripTags(decodeHtmlEntities(extractXmlTag(item, "title")));
      const link = decodeHtmlEntities(extractXmlTag(item, "link"));
      const pubDate = extractXmlTag(item, "pubDate");
      const sourceTag = item.match(/<source\b[^>]*url=["']([^"']+)["'][^>]*>([\s\S]*?)<\/source>/i);
      const sourceName = sourceTag ? stripTags(sourceTag[2]) : "";
      const sourceUrl = sourceTag ? decodeHtmlEntities(sourceTag[1]) : "";

      if (!title || !isValidHttpUrl(link)) continue;

      let dateLabel = "";
      if (pubDate) {
        const parsedDate = Date.parse(pubDate);
        if (Number.isFinite(parsedDate)) {
          dateLabel = new Date(parsedDate).toISOString().slice(0, 10);
        }
      }

      const desc = stripTags(decodeHtmlEntities(extractXmlTag(item, "description")));
      const parts = [dateLabel, sourceName, desc && desc !== title ? desc : ""].filter(Boolean);
      const hostname = sourceUrl && isValidHttpUrl(sourceUrl)
        ? getHostname(sourceUrl)
        : getHostname(link);

      results.push({
        title,
        url: link,
        snippet: parts.join(" · ").slice(0, 420),
        hostname,
      });

      if (results.length >= maxResults) break;
    }

    return { provider: "google-news", results: dedupeAndClampResults(results, maxResults) };
  } catch (err) {
    return {
      provider: "google-news",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function searchHackerNewsAlgolia(
  query: string,
  maxResults: number,
  timeoutMs = 4_500
): Promise<ProviderOutcome> {
  try {
    const wantsFresh = /\b(latest|newest|recent|2026|today|new|release|update)\b/i.test(query);
    const cleanedQuery = query
      .replace(/\b(latest|newest|current|version|release\s+date)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim() || query;

    const endpoint = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(
      cleanedQuery
    )}&tags=story&hitsPerPage=${Math.max(maxResults * 2, 10)}`;

    const res = await fetch(endpoint, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      return { provider: "hackernews", results: [], error: `HTTP ${res.status}` };
    }

    const data = (await res.json()) as {
      hits?: Array<{
        title?: string;
        url?: string | null;
        objectID?: string;
        created_at?: string;
        created_at_i?: number;
        points?: number;
        num_comments?: number;
      }>;
    };

    const hits = (Array.isArray(data.hits) ? data.hits : []).filter(
      (h) => typeof h.title === "string" && h.title.trim().length > 0 && typeof h.url === "string" && isValidHttpUrl(h.url)
    );

    if (wantsFresh) {
      hits.sort((a, b) => (b.created_at_i ?? 0) - (a.created_at_i ?? 0));
    }

    const parsed: WebSearchResult[] = hits.map((h) => {
      const targetUrl = String(h.url);
      const dateStr = h.created_at ? h.created_at.slice(0, 10) : "";
      const meta = [
        dateStr,
        typeof h.points === "number" ? `${h.points} pts` : "",
        typeof h.num_comments === "number" ? `${h.num_comments} comments` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      return {
        title: String(h.title).trim(),
        url: targetUrl,
        snippet: meta ? `Published ${meta} (via Hacker News)` : "",
        hostname: getHostname(targetUrl),
      };
    });

    const tokens = extractQueryTokens(query);
    const filtered =
      tokens.length > 0 ? parsed.filter((r) => scoreResultRelevance(r, tokens) > 0) : parsed;

    return { provider: "hackernews", results: dedupeAndClampResults(filtered, maxResults) };
  } catch (err) {
    return {
      provider: "hackernews",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function searchWikipediaApi(
  query: string,
  maxResults: number,
  timeoutMs = 4_500
): Promise<ProviderOutcome> {
  try {
    const endpoint = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query
    )}&format=json&utf8=1&srlimit=${maxResults}`;
    const res = await fetch(endpoint, {
      headers: {
        Accept: "application/json",
        "User-Agent": WIKIPEDIA_UA,
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      return { provider: "wikipedia", results: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      query?: { search?: Array<{ title?: string; snippet?: string; timestamp?: string }> };
    };
    const items = Array.isArray(data.query?.search) ? data.query.search : [];
    const parsed: WebSearchResult[] = items
      .filter((item) => typeof item.title === "string" && item.title.trim().length > 0)
      .map((item) => {
        const title = String(item.title).trim();
        const slug = encodeURIComponent(title.replace(/ /g, "_"));
        const snippet = stripTags(String(item.snippet || ""));
        const updated = item.timestamp ? ` (updated ${item.timestamp.slice(0, 10)})` : "";
        return {
          title: `${title} — Wikipedia`,
          url: `https://en.wikipedia.org/wiki/${slug}`,
          snippet: `${snippet}${updated}`.slice(0, 420),
          hostname: "en.wikipedia.org",
        };
      });
    return { provider: "wikipedia", results: dedupeAndClampResults(parsed, maxResults) };
  } catch (err) {
    return {
      provider: "wikipedia",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

export async function searchGithubRepos(
  query: string,
  maxResults: number,
  timeoutMs = 4_500
): Promise<ProviderOutcome> {
  try {
    const cleaned = query
      .replace(/\b(latest|newest|release|version|date|what is|docs|documentation)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned || cleaned.length < 2) {
      return { provider: "github", results: [] };
    }

    const endpoint = `https://api.github.com/search/repositories?q=${encodeURIComponent(
      cleaned
    )}&per_page=${Math.min(maxResults, 3)}`;
    const res = await fetch(endpoint, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": WIKIPEDIA_UA,
      },
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        provider: "github",
        results: [],
        blocked: res.status === 403 || res.status === 429,
        error: `HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as {
      items?: Array<{
        full_name?: string;
        html_url?: string;
        homepage?: string;
        description?: string;
        stargazers_count?: number;
        pushed_at?: string;
      }>;
    };

    const items = Array.isArray(data.items) ? data.items : [];
    const parsed: WebSearchResult[] = [];
    for (const repo of items) {
      if (!repo.html_url || !isValidHttpUrl(repo.html_url)) continue;
      const stars =
        typeof repo.stargazers_count === "number"
          ? `${repo.stargazers_count.toLocaleString()} ★`
          : "";
      const pushed = repo.pushed_at ? `updated ${repo.pushed_at.slice(0, 10)}` : "";
      const meta = [stars, pushed].filter(Boolean).join(" · ");
      const desc = repo.description ? String(repo.description).trim() : "";

      // Prefer releases page when user specifically asked for latest version/release
      const wantsRelease = /\b(latest|newest|release|version)\b/i.test(query);
      const targetUrl = wantsRelease ? `${repo.html_url}/releases` : repo.html_url;
      parsed.push({
        title: wantsRelease
          ? `${repo.full_name} Releases — GitHub`
          : `${repo.full_name} — GitHub`,
        url: targetUrl,
        snippet: [desc, meta].filter(Boolean).join(" — ").slice(0, 420),
        hostname: "github.com",
      });
    }

    return { provider: "github", results: dedupeAndClampResults(parsed, maxResults) };
  } catch (err) {
    return {
      provider: "github",
      results: [],
      error: err instanceof Error ? err.message : "Request failed",
    };
  }
}

// ---------------------------------------------------------------------------
// Orchestrator: Keyed -> Tavily Keyless -> Parallel Web HTML -> Public APIs
// ---------------------------------------------------------------------------

export async function runWebSearch(
  query: string,
  maxResults = 6
): Promise<
  | { ok: true; query: string; source: string; results: WebSearchResult[] }
  | { ok: false; status: number; error: string; providersTried: string[] }
> {
  const clamped = Math.max(1, Math.min(10, Math.floor(maxResults || 6)));
  const outcomes: ProviderOutcome[] = [];

  // 1. Explicit configured API keys (highest reliability)
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey) {
    const out = await searchTavily(query, clamped, tavilyKey, 9_000);
    outcomes.push(out);
    if (out.results.length > 0) {
      return { ok: true, query, source: out.provider, results: out.results };
    }
  }

  const serperKey = process.env.SERPER_API_KEY?.trim();
  if (serperKey) {
    const out = await searchSerper(query, clamped, serperKey, 9_000);
    outcomes.push(out);
    if (out.results.length > 0) {
      return { ok: true, query, source: out.provider, results: out.results };
    }
  }

  const braveKey = process.env.BRAVE_API_KEY?.trim();
  if (braveKey) {
    const out = await searchBraveApi(query, clamped, braveKey, 8_000);
    outcomes.push(out);
    if (out.results.length > 0) {
      return { ok: true, query, source: out.provider, results: out.results };
    }
  }

  const searxngUrl = process.env.SEARXNG_URL?.trim();
  if (searxngUrl) {
    const out = await searchSearxng(query, clamped, searxngUrl, 7_000);
    outcomes.push(out);
    if (out.results.length > 0) {
      return { ok: true, query, source: out.provider, results: out.results };
    }
  }

  // 2. Keyless Tier 1: Official Tavily Keyless API (zero API key, clean LLM-ranked search)
  if (!tavilyKey) {
    const tk = await searchTavily(query, clamped, undefined, 6_000);
    outcomes.push(tk);
    if (tk.results.length > 0) {
      return { ok: true, query, source: tk.provider, results: tk.results };
    }
  }

  // 3. Keyless Tier 2: Parallel general web HTML search engines
  const tier2 = await Promise.all([
    searchBingHtml(query, clamped, 5_500),
    searchDuckDuckGoHtml(query, clamped, 5_000),
    searchDuckDuckGoLite(query, clamped, 5_000),
    searchYahooHtml(query, clamped, 5_500),
  ]);
  outcomes.push(...tier2);

  for (const out of tier2) {
    if (out.results.length > 0) {
      return { ok: true, query, source: out.provider, results: out.results };
    }
  }

  // 4. Keyless Tier 3: Datacenter-resilient official public feeds & JSON APIs
  const [gnews, hn, wiki, gh] = await Promise.all([
    searchGoogleNewsRss(query, Math.min(clamped, 4), 4_500),
    searchHackerNewsAlgolia(query, 3, 4_000),
    searchWikipediaApi(query, 2, 4_000),
    searchGithubRepos(query, 2, 4_000),
  ]);
  outcomes.push(gnews, hn, wiki, gh);

  // Interleave/rank Tier 3 so fresh articles, releases, and docs surface cleanly
  const tokens = extractQueryTokens(query);
  const pool: Array<{ item: WebSearchResult; weight: number }> = [];
  for (const r of gnews.results) {
    pool.push({ item: r, weight: 3 + scoreResultRelevance(r, tokens) });
  }
  for (const r of gh.results) {
    pool.push({ item: r, weight: 2.5 + scoreResultRelevance(r, tokens) });
  }
  for (const r of hn.results) {
    pool.push({ item: r, weight: 2.5 + scoreResultRelevance(r, tokens) });
  }
  for (const r of wiki.results) {
    pool.push({ item: r, weight: 1.5 + scoreResultRelevance(r, tokens) });
  }

  pool.sort((a, b) => b.weight - a.weight);
  const merged = dedupeAndClampResults(
    pool.map((p) => p.item),
    clamped
  );

  if (merged.length > 0) {
    const activeSources = [gnews, gh, hn, wiki]
      .filter((o) => o.results.length > 0)
      .map((o) => o.provider)
      .join("+");
    return { ok: true, query, source: activeSources || "public-feeds", results: merged };
  }

  // 5. Never mask rate limits / anti-bot walls as silent 0-result success
  const anyBlocked = outcomes.some((o) => o.blocked);
  const anyError = outcomes.some((o) => Boolean(o.error));
  const tried = outcomes.map((o) => o.provider);

  if (anyBlocked) {
    return {
      ok: false,
      status: 429,
      error:
        "Web search providers are temporarily rate-limited. Try opening an official URL directly with fetch_website, or set TAVILY_API_KEY / SERPER_API_KEY in project settings.",
      providersTried: tried,
    };
  }

  if (anyError) {
    return {
      ok: false,
      status: 502,
      error:
        "Web search failed because upstream providers did not respond in time. Try again or fetch a known URL directly.",
      providersTried: tried,
    };
  }

  return { ok: true, query, source: "none", results: [] };
}
