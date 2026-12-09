import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "../../../../../auth";
import {
  addAdminCredits,
  CreditServiceError,
  ensureCreditAccount,
  getCreditSnapshot,
  normalizeCreditEmail,
  userCreditOwnerKey,
} from "@/lib/credits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const OPERATION_ID_RE = /^[A-Za-z0-9:_-]{1,200}$/;
const MAX_GRANT = 1_000_000;

function getAdminEmails(): Set<string> {
  return new Set(
    (process.env.CREDIT_ADMIN_EMAILS || "")
      .split(/[\s,;]+/)
      .map((email) => normalizeCreditEmail(email))
      .filter((email): email is string => Boolean(email))
  );
}

export async function POST(req: NextRequest) {
  let sessionEmail: string | null = null;
  try {
    sessionEmail = normalizeCreditEmail((await auth())?.user?.email);
  } catch {
    // Treat auth-provider errors as unauthenticated; never grant from request data alone.
  }
  if (!sessionEmail) {
    return NextResponse.json({ error: "Sign in is required.", code: "UNAUTHENTICATED" }, { status: 401 });
  }
  if (!getAdminEmails().has(sessionEmail)) {
    return NextResponse.json({ error: "Administrator access is required.", code: "FORBIDDEN" }, { status: 403 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const targetEmail = normalizeCreditEmail(typeof body.email === "string" ? body.email : null);
  const amountValue = typeof body.amount === "number" ? body.amount : Number(body.amount);
  if (!targetEmail || !Number.isFinite(amountValue) || amountValue <= 0 || amountValue > MAX_GRANT) {
    return NextResponse.json(
      { error: "Provide a valid account email and a positive credit amount (up to 1,000,000)." },
      { status: 400 }
    );
  }
  const amount = Math.round(amountValue * 1_000) / 1_000;
  if (amount <= 0) {
    return NextResponse.json({ error: "Credit amount must be at least 0.001." }, { status: 400 });
  }
  const requestedOperationId = typeof body.operationId === "string" ? body.operationId : "";
  const operationId = OPERATION_ID_RE.test(requestedOperationId)
    ? requestedOperationId
    : crypto.randomUUID();
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  const ownerKey = userCreditOwnerKey(targetEmail);

  try {
    await ensureCreditAccount({ ownerKey, ownerType: "user", email: targetEmail });
    const adjustment = await addAdminCredits({
      ownerKey,
      amount,
      operationId,
      reason: reason || "Administrator credit adjustment",
      adminEmail: sessionEmail,
    });
    if (!adjustment.ok) {
      return NextResponse.json(
        { error: "Credit adjustment could not be applied.", code: "CREDIT_ADJUSTMENT_FAILED" },
        { status: 409 }
      );
    }
    const snapshot = await getCreditSnapshot(ownerKey, "user");
    return NextResponse.json(
      {
        ok: true,
        existing: Boolean(adjustment.existing),
        targetEmail,
        amount,
        ...snapshot,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    const message = error instanceof CreditServiceError
      ? error.message
      : "Credit service is temporarily unavailable.";
    return NextResponse.json(
      { error: message, code: "CREDIT_SERVICE_UNAVAILABLE" },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}
