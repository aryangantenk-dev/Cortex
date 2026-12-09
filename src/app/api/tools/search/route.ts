import { NextRequest, NextResponse } from "next/server";
import { runWebSearch } from "@/lib/web-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_QUERY_LENGTH = 400;

async function handleSearch(rawQuery: unknown, rawMaxResults: unknown) {
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  if (!query) {
    return NextResponse.json(
      { error: "Missing required parameter: 'query'." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (query.length > MAX_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `Query exceeds maximum length of ${MAX_QUERY_LENGTH} characters.` },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const parsedMax =
    typeof rawMaxResults === "number"
      ? rawMaxResults
      : typeof rawMaxResults === "string" && rawMaxResults.trim() !== ""
        ? Number.parseInt(rawMaxResults, 10)
        : 6;
  const maxResults = Number.isFinite(parsedMax) ? Math.max(1, Math.min(10, parsedMax)) : 6;

  const outcome = await runWebSearch(query, maxResults);

  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: outcome.error,
        query,
        results: [],
      },
      {
        status: outcome.status,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  return NextResponse.json(
    {
      query: outcome.query,
      source: outcome.source,
      results: outcome.results,
    },
    {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }
  );
}

export async function POST(req: NextRequest) {
  let body: { query?: unknown; maxResults?: unknown };
  try {
    body = (await req.json()) as { query?: unknown; maxResults?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  return handleSearch(body?.query, body?.maxResults);
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? req.nextUrl.searchParams.get("query");
  const maxResults = req.nextUrl.searchParams.get("maxResults");
  return handleSearch(q, maxResults);
}
