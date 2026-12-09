import { NextRequest, NextResponse } from "next/server";
import {
  assertSafePublicUrl,
  BROWSER_HEADERS,
  extractPageContent,
  extractWithTavilyKeyless,
  getHostname,
  MAX_FETCH_BYTES,
  MAX_FETCH_CHARS,
} from "@/lib/web-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 10_000;

const ALLOWED_TEXT_MIME_RE =
  /^(text\/|application\/(json|xhtml\+xml|xml|rss\+xml|atom\+xml|javascript|ld\+json)|.*\+(xml|json)$)/i;

async function readBodyWithByteLimit(
  body: ReadableStream<Uint8Array>,
  maxBytes: number
): Promise<{ text: string; byteTruncated: boolean }> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let byteTruncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        byteTruncated = true;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const combined = Buffer.concat(chunks, total);
  return { text: combined.toString("utf8"), byteTruncated };
}

export async function POST(req: NextRequest) {
  let body: { url?: unknown };
  try {
    body = (await req.json()) as { url?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawUrl = typeof body?.url === "string" ? body.url.trim() : "";
  if (!rawUrl) {
    return NextResponse.json(
      { error: "Missing required parameter: 'url'." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (rawUrl.length > 2048) {
    return NextResponse.json(
      { error: "URL exceeds maximum length of 2048 characters." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  let currentUrl: URL;
  try {
    currentUrl = await assertSafePublicUrl(rawUrl);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "URL blocked by security policy." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  let response: Response | null = null;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        return NextResponse.json(
          { error: `Timed out after ${FETCH_TIMEOUT_MS / 1000}s while fetching ${getHostname(currentUrl.href)}.` },
          { status: 504, headers: { "Cache-Control": "no-store" } }
        );
      }

      const res = await fetch(currentUrl.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          ...BROWSER_HEADERS,
          Accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.8,*/*;q=0.5",
        },
        signal: AbortSignal.timeout(remainingMs),
        cache: "no-store",
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) {
          response = res;
          break;
        }
        if (hop === MAX_REDIRECTS) {
          return NextResponse.json(
            { error: `Too many redirects (exceeded ${MAX_REDIRECTS} hops).` },
            { status: 502, headers: { "Cache-Control": "no-store" } }
          );
        }
        let nextResolved: URL;
        try {
          nextResolved = new URL(location, currentUrl);
          currentUrl = await assertSafePublicUrl(nextResolved.href);
        } catch (err) {
          return NextResponse.json(
            {
              error:
                err instanceof Error
                  ? `Redirect blocked: ${err.message}`
                  : "Redirect target blocked by security policy.",
            },
            { status: 400, headers: { "Cache-Control": "no-store" } }
          );
        }
        continue;
      }

      response = res;
      break;
    }
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return NextResponse.json(
      {
        error: isTimeout
          ? `Timed out fetching ${getHostname(currentUrl.href)}.`
          : err instanceof Error
            ? `Failed to fetch URL: ${err.message}`
            : "Failed to fetch URL.",
      },
      { status: isTimeout ? 504 : 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!response) {
    return NextResponse.json(
      { error: "No response received from target server." },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  const finalUrl = currentUrl.href;
  const hostname = getHostname(finalUrl);

  // If the public site returns a bot-wall (401/403/429), fall back to Tavily Extract
  // (only AFTER assertSafePublicUrl has verified the URL is public!)
  if (response.status === 401 || response.status === 403 || response.status === 429) {
    const extracted = await extractWithTavilyKeyless(
      finalUrl,
      process.env.TAVILY_API_KEY?.trim(),
      7_000
    );
    if (extracted) {
      return NextResponse.json(
        {
          url: finalUrl,
          hostname,
          title: extracted.title,
          content: extracted.content,
          contentLength: extracted.content.length,
          truncated: extracted.truncated,
          contentType: "text/markdown",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { error: `Website '${hostname}' rejected automated access (HTTP ${response.status}).` },
      { status: response.status === 429 ? 429 : 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (response.status === 404) {
    return NextResponse.json(
      { error: `Page not found (HTTP 404) at ${hostname}.` },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!response.ok) {
    return NextResponse.json(
      { error: `Target server returned HTTP ${response.status}.` },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rawContentType = response.headers.get("content-type") || "text/html";
  const mimeType = rawContentType.split(";")[0].trim().toLowerCase();

  if (mimeType && !ALLOWED_TEXT_MIME_RE.test(mimeType)) {
    return NextResponse.json(
      { error: `Unsupported binary content type '${mimeType}'. Only HTML, text, XML, and JSON pages can be read.` },
      { status: 415, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!response.body) {
    return NextResponse.json(
      {
        url: finalUrl,
        hostname,
        title: hostname,
        content: "(Empty response body.)",
        contentLength: 0,
        truncated: false,
        contentType: mimeType,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { text: rawBody, byteTruncated } = await readBodyWithByteLimit(
    response.body,
    MAX_FETCH_BYTES
  );

  let title = hostname;
  let content = "";
  let truncated = byteTruncated;

  if (mimeType === "application/json" || mimeType.endsWith("+json")) {
    try {
      const pretty = JSON.stringify(JSON.parse(rawBody), null, 2);
      content = pretty;
    } catch {
      content = rawBody.trim();
    }
    if (content.length > MAX_FETCH_CHARS) {
      content = `${content.slice(0, MAX_FETCH_CHARS).trimEnd()}\n\n… [content truncated at ${MAX_FETCH_CHARS.toLocaleString()} characters]`;
      truncated = true;
    }
  } else if (mimeType === "text/plain" || mimeType === "text/markdown" || mimeType === "text/csv") {
    content = rawBody.trim();
    if (content.length > MAX_FETCH_CHARS) {
      content = `${content.slice(0, MAX_FETCH_CHARS).trimEnd()}\n\n… [content truncated at ${MAX_FETCH_CHARS.toLocaleString()} characters]`;
      truncated = true;
    }
  } else {
    const extracted = extractPageContent(rawBody, MAX_FETCH_CHARS);
    title = extracted.title || hostname;
    content = extracted.content;
    truncated = truncated || extracted.truncated;

    // If direct HTML is essentially an empty JS SPA shell, try Tavily Extract if available
    if (content.length < 180) {
      const fallback = await extractWithTavilyKeyless(
        finalUrl,
        process.env.TAVILY_API_KEY?.trim(),
        6_000
      );
      if (fallback && fallback.content.length > content.length) {
        title = fallback.title || title;
        content = fallback.content;
        truncated = fallback.truncated;
      }
    }
  }

  return NextResponse.json(
    {
      url: finalUrl,
      hostname,
      title,
      content: content || "(No readable text content found on this page.)",
      contentLength: content.length,
      truncated,
      contentType: mimeType,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
