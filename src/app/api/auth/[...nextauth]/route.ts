import { NextRequest, NextResponse } from "next/server";
import { handlers } from "../../../../../auth";

function hasAuthSecret(): boolean {
  return Boolean(process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET);
}

function hasGoogleCredentials(): boolean {
  return Boolean(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET);
}

const NO_STORE = { "cache-control": "no-store" };

export async function GET(req: NextRequest) {
  const pathname = req.nextUrl.pathname;
  const secretReady = hasAuthSecret();
  const googleReady = hasGoogleCredentials();

  if (pathname.endsWith("/providers") && (!secretReady || !googleReady)) {
    return NextResponse.json({}, { status: 200, headers: NO_STORE });
  }

  if (!secretReady) {
    if (pathname.endsWith("/session")) {
      return NextResponse.json(null, { status: 200, headers: NO_STORE });
    }
    return NextResponse.json(
      {
        error: "Configuration",
        message: "Authentication environment variables are not configured.",
      },
      { status: 503, headers: NO_STORE }
    );
  }

  return handlers.GET(req);
}

export async function POST(req: NextRequest) {
  if (!hasAuthSecret() || !hasGoogleCredentials()) {
    return NextResponse.json(
      {
        error: "Configuration",
        message: "Authentication environment variables are not configured.",
      },
      { status: 503, headers: NO_STORE }
    );
  }

  return handlers.POST(req);
}
