import { NextRequest, NextResponse } from "next/server";
import {
  LOCALE_COOKIE_KEY,
  LOCALE_COOKIE_MAX_AGE,
  SUPPORTED_LOCALES,
  extractCountryFromHeaders,
  normalizeCountryCode,
  normalizeLocalePreference,
  resolveLocaleFromSignals,
} from "@/lib/i18n/config";

export const dynamic = "force-dynamic";

function isPublicIp(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed) return false;
  if (trimmed === "::1" || trimmed === "localhost") return false;
  if (
    trimmed.startsWith("10.") ||
    trimmed.startsWith("127.") ||
    trimmed.startsWith("192.168.") ||
    trimmed.startsWith("169.254.") ||
    trimmed.startsWith("fc") ||
    trimmed.startsWith("fd") ||
    trimmed.startsWith("fe80:")
  ) {
    return false;
  }
  const m = /^172\.(\d{1,3})\./.exec(trimmed);
  if (m) {
    const second = Number.parseInt(m[1], 10);
    if (second >= 16 && second <= 31) return false;
  }
  return /^[0-9a-fA-F:.]+$/.test(trimmed);
}

function extractClientIp(request: NextRequest): string | null {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    for (const part of xff.split(",")) {
      const candidate = part.trim().replace(/^::ffff:/, "");
      if (isPublicIp(candidate)) return candidate;
    }
  }
  const realIp = request.headers.get("x-real-ip")?.trim().replace(/^::ffff:/, "");
  if (realIp && isPublicIp(realIp)) return realIp;
  return null;
}

async function lookupCountryByIpApi(ip: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const res = await fetch(`https://api.country.is/${encodeURIComponent(ip)}`, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { country?: unknown };
    return typeof data?.country === "string" ? normalizeCountryCode(data.country) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function noStoreHeaders(): HeadersInit {
  return {
    "Cache-Control": "private, no-store, max-age=0",
    Vary: "Cookie, Accept-Language, x-vercel-ip-country, cf-ipcountry",
  };
}

export async function GET(request: NextRequest) {
  const cookiePref = request.cookies.get(LOCALE_COOKIE_KEY)?.value ?? null;
  const acceptLanguage = request.headers.get("accept-language");

  let countryCode = extractCountryFromHeaders(request.headers);
  let countrySource: "ip-header" | "ip-api" = "ip-header";

  if (!countryCode) {
    const clientIp = extractClientIp(request);
    if (clientIp) {
      const apiCountry = await lookupCountryByIpApi(clientIp);
      if (apiCountry) {
        countryCode = apiCountry;
        countrySource = "ip-api";
      }
    }
  }

  const resolved = resolveLocaleFromSignals({
    preference: cookiePref,
    countryCode,
    countrySource,
    acceptLanguage,
  });

  return NextResponse.json(
    {
      ...resolved,
      supportedLocales: SUPPORTED_LOCALES,
    },
    { headers: noStoreHeaders() }
  );
}

export async function POST(request: NextRequest) {
  let rawPref: string | null = null;
  try {
    const body = (await request.json()) as { preference?: unknown };
    rawPref = typeof body?.preference === "string" ? body.preference : null;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body" },
      { status: 400, headers: noStoreHeaders() }
    );
  }

  const preference = normalizeLocalePreference(rawPref);
  const countryCode = extractCountryFromHeaders(request.headers);
  const acceptLanguage = request.headers.get("accept-language");

  const resolved = resolveLocaleFromSignals({
    preference,
    countryCode,
    countrySource: "ip-header",
    acceptLanguage,
  });

  const response = NextResponse.json(
    {
      ...resolved,
      supportedLocales: SUPPORTED_LOCALES,
    },
    { headers: noStoreHeaders() }
  );

  response.cookies.set({
    name: LOCALE_COOKIE_KEY,
    value: preference,
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    httpOnly: false,
  });

  return response;
}
