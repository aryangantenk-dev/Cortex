import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type Conversation,
  type ThemeMode,
} from "./types";

const KEYS = {
  conversations: "kimi_editorial_conversations_v1",
  activeId: "kimi_editorial_active_id_v1",
  settings: "kimi_editorial_settings_v1",
  theme: "kimi_editorial_theme_v1",
  sidebarOpen: "kimi_editorial_sidebar_v1",
} as const;

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

export function loadConversations(): Conversation[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(KEYS.conversations);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Clear any stale streaming/running flags left behind by hard reloads
    return parsed.map((conv: Conversation) => ({
      ...conv,
      messages: Array.isArray(conv.messages)
        ? conv.messages.map((m) => ({
            ...m,
            isStreaming: false,
            isThinking: false,
            ...(Array.isArray(m.toolExecutions)
              ? {
                  toolExecutions: m.toolExecutions.map((exec) =>
                    exec.status === "running"
                      ? {
                          ...exec,
                          status: "error" as const,
                          exitCode: exec.exitCode ?? 130,
                          output: exec.output
                            ? `${exec.output}\n[interrupted by page reload]`
                            : "[interrupted by page reload]",
                        }
                      : exec
                  ),
                }
              : {}),
          }))
        : [],
    }));
  } catch {
    return [];
  }
}

export function saveConversations(conversations: Conversation[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(KEYS.conversations, JSON.stringify(conversations));
  } catch {
    // Handle storage quota gracefully by trimming oldest non-pinned chats if needed
    try {
      const trimmed = conversations.slice(0, Math.max(5, Math.floor(conversations.length * 0.7)));
      window.localStorage.setItem(KEYS.conversations, JSON.stringify(trimmed));
    } catch {
      // Ignore if storage is disabled
    }
  }
}

export function loadActiveConversationId(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(KEYS.activeId);
  } catch {
    return null;
  }
}

export function saveActiveConversationId(id: string | null): void {
  if (!isBrowser()) return;
  try {
    if (id) {
      window.localStorage.setItem(KEYS.activeId, id);
    } else {
      window.localStorage.removeItem(KEYS.activeId);
    }
  } catch {
    // Ignore
  }
}

export function loadSettings(): AppSettings {
  if (!isBrowser()) return DEFAULT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(KEYS.settings);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(KEYS.settings, JSON.stringify(settings));
  } catch {
    // Ignore
  }
}

export function loadTheme(): ThemeMode {
  if (!isBrowser()) return "light";
  try {
    const saved = window.localStorage.getItem(KEYS.theme);
    if (saved === "dark" || saved === "light") return saved;
    return "light"; // Default Light Mode (Warm Alabaster/Parchment)
  } catch {
    return "light";
  }
}

export function saveTheme(theme: ThemeMode): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(KEYS.theme, theme);
  } catch {
    // Ignore
  }
}

export function loadSidebarOpen(): boolean {
  if (!isBrowser()) return true;
  try {
    const raw = window.localStorage.getItem(KEYS.sidebarOpen);
    if (raw === null) return window.innerWidth >= 1024;
    return raw === "true";
  } catch {
    return true;
  }
}

export function saveSidebarOpen(open: boolean): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(KEYS.sidebarOpen, String(open));
  } catch {
    // Ignore
  }
}

export function generateConversationTitle(firstPrompt: string): string {
  const cleaned = firstPrompt
    .replace(/```[\s\S]*?```/g, "code")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "New conversation";
  if (cleaned.length <= 46) return cleaned;
  const cut = cleaned.slice(0, 46);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 24 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

export function createId(prefix = "id"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
