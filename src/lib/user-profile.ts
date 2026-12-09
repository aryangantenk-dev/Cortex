/**
 * Scoped user profile persistence & live system-prompt composition.
 * Matches Cortex's existing `scopedKey(base, email)` single-colon convention.
 */

export interface UserProfile {
  fullName: string;
  nickname: string;
  avatarUrl: string;
  customInstructions: string;
}

export const DEFAULT_USER_PROFILE: UserProfile = {
  fullName: "",
  nickname: "",
  avatarUrl: "",
  customInstructions: "",
};

export const STORAGE_PROFILE_KEY = "kimi_editorial_profile_v1";

const ALL_SCOPED_BASE_KEYS = [
  "kimi_editorial_conversations_v1",
  "kimi_editorial_settings_v1",
  "kimi_editorial_profile_v1",
  "kimi_editorial_active_id_v1",
  "kimi_editorial_active_job_v1",
  "kimi_editorial_draft_v1",
  "kimi_editorial_tts_speed_v1",
] as const;

const LEGACY_UNSCOPED_KEYS = [
  "kimi_editorial_conversations",
  "kimi_editorial_settings",
] as const;

export function profileStorageKey(email: string | null): string {
  const norm = email ? email.trim().toLowerCase() : "";
  return norm ? `${STORAGE_PROFILE_KEY}:${norm}` : STORAGE_PROFILE_KEY;
}

export function isSafeAvatarUrl(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed.length <= 280_000;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function getAvatarInitial(
  fullName: string,
  nickname: string,
  email?: string | null
): string {
  const source = (nickname || fullName || email || "C").trim();
  return source.slice(0, 1).toUpperCase() || "C";
}

function defaultNamesFromIdentity(
  email: string | null,
  fallbackName?: string | null
): { fullName: string; nickname: string } {
  const cleanedName = (fallbackName || "").trim().slice(0, 80);
  if (cleanedName) {
    const first = cleanedName.split(/\s+/)[0] || cleanedName;
    return { fullName: cleanedName, nickname: first.slice(0, 40) };
  }
  const emailPrefix = email ? email.split("@")[0]?.trim() || "" : "";
  if (emailPrefix) {
    return {
      fullName: emailPrefix.slice(0, 80),
      nickname: emailPrefix.slice(0, 40),
    };
  }
  return { fullName: "", nickname: "" };
}

export function readStoredUserProfile(
  email: string | null,
  opts?: {
    fallbackName?: string | null;
    legacySystemPrompt?: string;
    storage?: Pick<Storage, "getItem">;
  }
): UserProfile {
  const store =
    opts?.storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  const seeded = defaultNamesFromIdentity(email, opts?.fallbackName);
  const legacyInstr = (opts?.legacySystemPrompt || "").trim().slice(0, 4000);

  if (!store) {
    return {
      ...DEFAULT_USER_PROFILE,
      ...seeded,
      customInstructions: legacyInstr,
    };
  }

  try {
    const raw = store.getItem(profileStorageKey(email));
    if (!raw) {
      return {
        fullName: seeded.fullName,
        nickname: seeded.nickname,
        avatarUrl: "",
        customInstructions: legacyInstr,
      };
    }
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    const rawAvatar = typeof parsed.avatarUrl === "string" ? parsed.avatarUrl.trim() : "";
    return {
      fullName:
        typeof parsed.fullName === "string"
          ? parsed.fullName.slice(0, 80)
          : seeded.fullName,
      nickname:
        typeof parsed.nickname === "string"
          ? parsed.nickname.slice(0, 40)
          : seeded.nickname,
      avatarUrl: rawAvatar && isSafeAvatarUrl(rawAvatar) ? rawAvatar : "",
      customInstructions:
        typeof parsed.customInstructions === "string"
          ? parsed.customInstructions.slice(0, 4000)
          : legacyInstr,
    };
  } catch {
    return {
      ...DEFAULT_USER_PROFILE,
      ...seeded,
      customInstructions: legacyInstr,
    };
  }
}

export function persistUserProfile(
  profile: UserProfile,
  email: string | null,
  storage?: Pick<Storage, "setItem">
): void {
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return;

  const clean: UserProfile = {
    fullName: profile.fullName.trim().slice(0, 80),
    nickname: profile.nickname.trim().slice(0, 40),
    avatarUrl: isSafeAvatarUrl(profile.avatarUrl) ? profile.avatarUrl.trim() : "",
    customInstructions: profile.customInstructions.trim().slice(0, 4000),
  };

  try {
    store.setItem(profileStorageKey(email), JSON.stringify(clean));
  } catch {
    // Fallback without custom avatar if localStorage quota is tight
    try {
      store.setItem(
        profileStorageKey(email),
        JSON.stringify({ ...clean, avatarUrl: "" })
      );
    } catch {
      // Ignore quota failures
    }
  }
}

/**
 * Removes all localStorage entries scoped to the current user (used by `Hapus akun`).
 */
export function clearAllUserLocalData(
  email: string | null,
  storage?: Pick<Storage, "removeItem">
): void {
  const store =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return;

  const norm = email ? email.trim().toLowerCase() : "";
  for (const base of ALL_SCOPED_BASE_KEYS) {
    try {
      store.removeItem(norm ? `${base}:${norm}` : base);
    } catch {
      // Ignore
    }
  }
  if (!norm) {
    for (const legacy of LEGACY_UNSCOPED_KEYS) {
      try {
        store.removeItem(legacy);
      } catch {
        // Ignore
      }
    }
  }
}

function cleanSingleLine(val: string, maxLen: number): string {
  return val
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Composes the live system prompt combining user nickname, global custom instructions,
 * optional legacy system prompt fallback, and optional active tool hints.
 */
export function buildPersonalizedSystemPrompt(opts: {
  profile: UserProfile;
  legacySystemPrompt?: string;
  toolHints?: string[];
}): string | undefined {
  const sections: string[] = [];

  const nickname = cleanSingleLine(opts.profile.nickname || "", 40);
  if (nickname) {
    sections.push(
      `The user prefers to be called "${nickname}". Address them naturally by this name when appropriate.`
    );
  }

  const instructions = (opts.profile.customInstructions || "").trim().slice(0, 4000);
  const legacy = (opts.legacySystemPrompt || "").trim().slice(0, 4000);

  if (instructions) {
    sections.push(
      `Global user response preferences (apply consistently across this conversation):\n${instructions}`
    );
  } else if (legacy) {
    sections.push(legacy);
  }

  if (opts.toolHints && opts.toolHints.length > 0) {
    for (const hint of opts.toolHints) {
      const trimmed = hint.trim();
      if (trimmed) sections.push(trimmed);
    }
  }

  const merged = sections.join("\n\n").trim();
  return merged || undefined;
}

/**
 * Center-crops and compresses a locally selected avatar image to a 160×160 data URI
 * so previews render sharply at 72px (@2x+) while staying tiny inside localStorage.
 */
export async function compressAvatarFile(file: File): Promise<string> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Pilih file gambar (PNG, JPG, atau WebP).");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Ukuran foto maksimal 10 MB.");
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Gagal membaca file gambar."));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("File gambar tidak valid."));
    el.src = rawDataUrl;
  });

  const size = 160;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Browser tidak mendukung pemrosesan gambar.");

  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  const sx = Math.max(0, ((img.naturalWidth || img.width) - side) / 2);
  const sy = Math.max(0, ((img.naturalHeight || img.height) - side) / 2);

  ctx.fillStyle = "#18181b";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

  const webp = canvas.toDataURL("image/webp", 0.84);
  if (webp.startsWith("data:image/webp;base64,") && isSafeAvatarUrl(webp)) {
    return webp;
  }
  const jpeg = canvas.toDataURL("image/jpeg", 0.84);
  if (isSafeAvatarUrl(jpeg)) return jpeg;
  throw new Error("Foto terlalu besar setelah kompresi.");
}
