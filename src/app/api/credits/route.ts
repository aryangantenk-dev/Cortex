import { NextRequest, NextResponse } from "next/server";
import { auth } from "../../../../auth";
import {
  CreditServiceError,
  IMAGE_GENERATION_CREDITS,
  resolveCreditIdentity,
  TOKENS_PER_CREDIT,
  withCreditCookie,
} from "@/lib/credits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    let sessionEmail: string | null = null;
    try {
      sessionEmail = (await auth())?.user?.email ?? null;
    } catch {
      // A missing OAuth configuration should still allow guest credit accounts.
    }
    const identity = await resolveCreditIdentity(req, sessionEmail);
    return withCreditCookie(
      NextResponse.json(
        {
          balance: identity.snapshot.balance,
          available: identity.snapshot.available,
          held: identity.snapshot.held,
          ownerType: identity.ownerType,
          isGuest: identity.isGuest,
          bonusGrantedAt: identity.snapshot.bonusGrantedAt,
          rate: { tokensPerCredit: TOKENS_PER_CREDIT, imageGenerationCredits: IMAGE_GENERATION_CREDITS },
        },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      ),
      identity,
      req.nextUrl.protocol === "https:" || process.env.NODE_ENV === "production"
    );
  } catch (error) {
    const message = error instanceof CreditServiceError
      ? error.message
      : "Credit balance is temporarily unavailable.";
    return NextResponse.json(
      { error: message, code: "CREDIT_SERVICE_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}
