import { NextRequest } from "next/server";
import { unsealImageProxyToken } from "@/lib/image-proxy-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("t") || "";
  const download = req.nextUrl.searchParams.get("download") === "1";
  const rawName = req.nextUrl.searchParams.get("name") || "cortex-image.png";

  const upstreamUrl = unsealImageProxyToken(token);
  if (!upstreamUrl) {
    return new Response("Invalid or expired image token", { status: 400 });
  }

  try {
    const upstream = await fetch(upstreamUrl, {
      method: "GET",
      signal: AbortSignal.timeout(45_000),
      cache: "force-cache",
    });

    if (!upstream.ok || !upstream.body) {
      return new Response("Could not load image", {
        status: upstream.status === 404 ? 404 : 502,
      });
    }

    const rawContentType = (upstream.headers.get("content-type") || "image/png")
      .split(";")[0]
      .trim()
      .toLowerCase();

    if (
      !rawContentType.startsWith("image/") &&
      rawContentType !== "application/octet-stream"
    ) {
      return new Response("Unsupported content type", { status: 415 });
    }

    const safeType =
      rawContentType === "image/jpeg" || rawContentType === "image/jpg"
        ? "image/jpeg"
        : rawContentType === "image/webp"
          ? "image/webp"
          : rawContentType === "image/gif"
            ? "image/gif"
            : "image/png";

    const safeExt =
      safeType === "image/jpeg"
        ? "jpg"
        : safeType === "image/webp"
          ? "webp"
          : safeType === "image/gif"
            ? "gif"
            : "png";

    const safeName =
      rawName
        .replace(/[^a-zA-Z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || `cortex-image.${safeExt}`;
    const finalName = /\.(png|jpe?g|webp|gif)$/i.test(safeName)
      ? safeName
      : `${safeName}.${safeExt}`;

    const headers = new Headers({
      "Content-Type": safeType,
      "Cache-Control": "public, max-age=86400, immutable",
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    });

    if (download) {
      headers.set("Content-Disposition", `attachment; filename="${finalName}"`);
    }

    return new Response(upstream.body, { status: 200, headers });
  } catch {
    return new Response("Image proxy error", { status: 502 });
  }
}
