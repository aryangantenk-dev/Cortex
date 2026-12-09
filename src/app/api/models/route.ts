import { NextResponse } from "next/server";
import {
  ALL_CATALOG_MODELS,
  CORTEX_MAX_MODEL_ID,
  DEFAULT_CORTEX_MODEL,
  EXCLUDED_DIRECT_SLUGS,
  OPENROUTER_MODELS,
  ORCAROUTER_MODELS,
  isNonChatUtilityModel,
} from "@/lib/model-catalog";

export const dynamic = "force-dynamic";

function hasOrcaRouterKey(): boolean {
  return Boolean(
    process.env.ORCAROUTER_API_KEY?.trim() ||
      process.env.ORCAROUTER_API_KEY_1?.trim() ||
      process.env.ORCAROUTER_API_KEY_2?.trim() ||
      process.env.ORCAROUTER_API_KEY_3?.trim()
  );
}

function getOpenRouterKeyCount(): number {
  const keys = [
    process.env.OPENROUTER_API_KEY_1,
    process.env.OPENROUTER_API_KEY_2,
    process.env.OPENROUTER_API_KEY_3,
    process.env.OPENROUTER_API_KEY,
  ]
    .map((k) => (k || "").trim())
    .filter(Boolean);
  return new Set(keys).size;
}

export async function GET() {
  const orcaRouterEnabled = hasOrcaRouterKey();
  const openRouterKeyCount = getOpenRouterKeyCount();
  const openRouterEnabled = openRouterKeyCount > 0;
  const directKey = (process.env.NVIDIA_API_KEY || "").trim();
  const directBase = (
    process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com/v1"
  ).replace(/\/+$/, "");
  const directEnabled = Boolean(directKey);
  const anyConnected = orcaRouterEnabled || openRouterEnabled || directEnabled;

  const liveDirectIds = new Set<string>();

  if (directEnabled) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const res = await fetch(`${directBase}/models`, {
        headers: {
          Authorization: `Bearer ${directKey}`,
          Accept: "application/json",
        },
        signal: ctrl.signal,
        cache: "no-store",
      });
      clearTimeout(timer);
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id?: string }> };
        for (const item of json.data || []) {
          const id = (item?.id || "").trim();
          if (id && !EXCLUDED_DIRECT_SLUGS.has(id) && !isNonChatUtilityModel(id)) {
            liveDirectIds.add(id);
          }
        }
      }
    } catch {
      // Gracefully fall back to curated list when upstream model probe times out
    }
  }

  const curated = ALL_CATALOG_MODELS.map((m) => {
    const available =
      m.provider === "router"
        ? anyConnected
        : m.provider === "orcarouter"
        ? orcaRouterEnabled
        : m.provider === "openrouter"
        ? openRouterEnabled
        : directEnabled && (liveDirectIds.size === 0 || liveDirectIds.has(m.id));

    return {
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel,
      tag: m.tag,
      description: m.description,
      contextWindow: m.contextWindow,
      supportsReasoning: m.supportsReasoning,
      supportsVision: Boolean(m.supportsVision),
      ...(m.isFast ? { isFast: true } : {}),
      ...(m.maxOutputTokens ? { maxOutputTokens: m.maxOutputTokens } : {}),
      ...(m.recommended ? { recommended: true } : {}),
      category: m.category,
      available,
    };
  });

  const availableSet = new Set<string>();
  if (anyConnected) {
    availableSet.add(CORTEX_MAX_MODEL_ID);
  }
  if (orcaRouterEnabled) {
    for (const m of ORCAROUTER_MODELS) {
      availableSet.add(m.id);
    }
  }
  if (openRouterEnabled) {
    for (const m of OPENROUTER_MODELS) {
      availableSet.add(m.id);
    }
  }
  if (directEnabled) {
    for (const m of curated) {
      if (m.available) availableSet.add(m.id);
    }
    for (const id of liveDirectIds) {
      availableSet.add(id);
    }
  }

  return NextResponse.json(
    {
      connected: anyConnected,
      defaultModel: DEFAULT_CORTEX_MODEL,
      primaryAvailable:
        directEnabled && (liveDirectIds.size === 0 || liveDirectIds.has(DEFAULT_CORTEX_MODEL)),
      availableModels: Array.from(availableSet),
      curated,
    },
    {
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    }
  );
}
