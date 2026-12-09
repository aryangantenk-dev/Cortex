import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

const TOKEN_PREFIX = "v1.";
const IV_BYTES = 12;
const TAG_BYTES = 16;

// Server-only upstream host allowlist (never exposed to client bundles)
const ALLOWED_UPSTREAM_HOSTS = [
  "agnes-ai.space",
  "agnes-ai.com",
  "storage.googleapis.com",
];

function getProxySecretKey(): Buffer {
  const raw =
    (process.env.AUTH_SECRET || "").trim() ||
    (process.env.AGNES_API_KEY || "").trim() ||
    (process.env.AGNES_API_KEY_1 || "").trim() ||
    (process.env.AGNES_API_KEY_2 || "").trim() ||
    "cortex-ephemeral-image-proxy-key";
  return createHash("sha256").update(`cortex:img-proxy:v1:${raw}`).digest();
}

export function isAllowedUpstreamImageHost(hostname: string): boolean {
  const host = (hostname || "").trim().toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  return ALLOWED_UPSTREAM_HOSTS.some(
    (allowed) => host === allowed || host.endsWith(`.${allowed}`)
  );
}

/**
 * Encrypts & authenticates an upstream HTTPS image URL into an opaque
 * same-origin proxy path (`/api/images/proxy?t=v1.<ciphertext>`).
 * Prevents upstream domains or signed third-party URLs from ever leaving the server.
 */
export function sealImageProxyUrl(upstreamUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(upstreamUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || !isAllowedUpstreamImageHost(parsed.hostname)) {
    return null;
  }

  const key = getProxySecretKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(parsed.toString(), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const packed = Buffer.concat([iv, tag, encrypted]).toString("base64url");
  return `/api/images/proxy?t=${TOKEN_PREFIX}${packed}`;
}

/**
 * Decrypts & verifies an opaque image proxy token back to the upstream HTTPS URL.
 * Returns null for tampered, malformed, or disallowed-host tokens.
 */
export function unsealImageProxyToken(rawToken: string): string | null {
  const token = (rawToken || "").trim();
  if (!token.startsWith(TOKEN_PREFIX) || token.length > 4096) return null;

  let packed: Buffer;
  try {
    packed = Buffer.from(token.slice(TOKEN_PREFIX.length), "base64url");
  } catch {
    return null;
  }
  if (packed.length <= IV_BYTES + TAG_BYTES) return null;

  const iv = packed.subarray(0, IV_BYTES);
  const tag = packed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = packed.subarray(IV_BYTES + TAG_BYTES);

  try {
    const key = getProxySecretKey();
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
    const parsed = new URL(decrypted);
    if (parsed.protocol !== "https:" || !isAllowedUpstreamImageHost(parsed.hostname)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Resolves a client-supplied reference image input (data URI, same-origin
 * `/api/images/proxy?t=...` token path/URL, or direct HTTPS URL) into an
 * upstream-usable value for editing/composition.
 */
export function resolveProxyOrExternalImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
    return trimmed.length <= 12 * 1024 * 1024 ? trimmed : null;
  }

  if (trimmed.startsWith("/api/images/proxy?")) {
    try {
      const dummy = new URL(trimmed, "https://cortex.local");
      const token = dummy.searchParams.get("t");
      if (!token) return null;
      return unsealImageProxyToken(token);
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.pathname === "/api/images/proxy") {
      const token = parsed.searchParams.get("t");
      if (!token) return null;
      return unsealImageProxyToken(token);
    }
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Server-side sanitizer that strips secrets, external URLs, and third-party
 * provider names/identifiers before returning any error message to the client.
 */
export function sanitizeUpstreamImageError(
  raw: string,
  fallback = "Image generation failed. Please try again."
): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;
  const clean = trimmed
    .replace(/sk-[a-zA-Z0-9_-]{8,}/gi, "[redacted]")
    .replace(/Bearer\s+[a-zA-Z0-9._-]+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s"'<>)]+/gi, "image service")
    .replace(/\b(?:apihub|platform-outputs)\.[a-z0-9.-]+/gi, "image service")
    .replace(/\bagnes[-_]?ai(?:\.[a-z]+)?\b/gi, "image service")
    .replace(/\bagnes[-_]?image[-_0-9.a-z]*\b/gi, "image generator")
    .replace(/\bagnes\b/gi, "image service")
    .replace(/\bAGNES_[A-Z0-9_]+\b/g, "server config")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!clean) return fallback;
  return clean.length > 280 ? `${clean.slice(0, 277)}\u2026` : clean;
}
