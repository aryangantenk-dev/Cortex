export type ModelProvider = "router" | "orcarouter" | "openrouter" | "direct";
export type ModelCategory = "auto" | "reasoning" | "coding" | "fast" | "vision";

export interface CatalogModel {
  /** Public model identifier shown/stored in Cortex UI */
  id: string;
  /** Exact slug sent to the upstream provider API (defaults to `id`) */
  upstreamId?: string;
  label: string;
  shortLabel?: string;
  tag: string;
  description: string;
  contextWindow: string;
  supportsReasoning: boolean;
  supportsVision?: boolean;
  isFast?: boolean;
  maxOutputTokens?: number;
  provider: ModelProvider;
  category: ModelCategory;
  recommended?: boolean;
}

export const CORTEX_MAX_MODEL_ID = "cortex/max";
export const DEFAULT_CORTEX_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";
export const PREFERRED_VISION_MODEL = "nvidia/nemotron-3.5-super-vl:free";

export const VISION_FALLBACK_CHAIN: readonly string[] = [
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "openrouter/free",
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "moonshotai/kimi-k3.1-pro",
];

/** Exact upstream ID mapping for OrcaRouter models (keeps UI completely free of "-free" branding) */
export const ORCAROUTER_MODELS: CatalogModel[] = [
  {
    id: "tencent/hy4-preview",
    upstreamId: "tencent/hy4-preview-free",
    label: "Hunyuan 4 Preview",
    shortLabel: "Hunyuan 4 Preview",
    tag: "Flagship · Reasoning",
    description: "Next-generation flagship reasoning, synthesis & general intelligence",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    provider: "orcarouter",
    category: "reasoning",
  },
  {
    id: "tencent/hy3",
    upstreamId: "tencent/hy3-free",
    label: "Hunyuan 3",
    shortLabel: "Hunyuan 3",
    tag: "Balanced · Reasoning",
    description: "Reliable general-purpose reasoning, writing & multilingual chat",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    provider: "orcarouter",
    category: "reasoning",
  },
  {
    id: "deepseek/deepseek-v4.1-flash",
    upstreamId: "deepseek/deepseek-v4.1-flash-free",
    label: "DeepSeek V4.1 Flash",
    shortLabel: "DeepSeek V4.1 Flash",
    tag: "Fast · Coding · Reasoning",
    description: "High-speed coding, technical analysis & structured reasoning",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "orcarouter",
    category: "coding",
  },
  {
    id: "deepseek/deepseek-v4-flash",
    upstreamId: "deepseek/deepseek-v4-flash-free",
    label: "DeepSeek V4 Flash",
    shortLabel: "DeepSeek V4 Flash",
    tag: "Fast · General",
    description: "Responsive low-latency chat, code assistance & Q&A",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "orcarouter",
    category: "fast",
  },
];

export const ROUTER_TOP_MODEL: CatalogModel = {
  id: CORTEX_MAX_MODEL_ID,
  label: "max",
  shortLabel: "max",
  tag: "Smart Router · Best Model",
  description: "Automatically routes every prompt to the best-suited model in Cortex",
  contextWindow: "1M",
  supportsReasoning: true,
  supportsVision: true,
  isFast: true,
  provider: "router",
  category: "auto",
  recommended: true,
};

export const OPENROUTER_MODELS: CatalogModel[] = [
  {
    id: "openrouter/free",
    upstreamId: "openrouter/free",
    label: "max-auto route you to the best model",
    shortLabel: "max-auto",
    tag: "Auto-Router",
    description: "max-auto route you to the best model",
    contextWindow: "200K",
    supportsReasoning: true,
    supportsVision: true,
    isFast: true,
    provider: "openrouter",
    category: "auto",
  },
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b:free",
    upstreamId: "nvidia/nemotron-3-ultra-550b-a55b:free",
    label: "Nemotron 3 Ultra 550B",
    shortLabel: "Nemotron 3 Ultra",
    tag: "Deep reasoning & complex logic",
    description: "Deep reasoning & complex logic, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    provider: "openrouter",
    category: "reasoning",
  },
  {
    id: "baidu/ernie-5.5-flash-preview:free",
    upstreamId: "baidu/ernie-5.5-flash-preview:free",
    label: "ERNIE 5.5 Flash Preview",
    shortLabel: "ERNIE 5.5 Flash",
    tag: "Coding, agent tasks & research",
    description: "Coding, agent tasks & research, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "openrouter",
    category: "coding",
  },
  {
    id: "nvidia/nemotron-3.5-lightning:free",
    upstreamId: "nvidia/nemotron-3.5-lightning:free",
    label: "Nemotron 3.5 Lightning",
    shortLabel: "Nemotron 3.5 Lightning",
    tag: "Fast & responsive general chat",
    description: "Fast & responsive general chat, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "openrouter",
    category: "fast",
  },
  {
    id: "recursive/flint-latest:free",
    upstreamId: "recursive/flint-latest:free",
    label: "Flint Latest",
    shortLabel: "Flint Latest",
    tag: "Specialized coding agent",
    description: "Specialized coding agent, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    provider: "openrouter",
    category: "coding",
  },
  {
    id: "liquid/lfm-3-1.7b:free",
    upstreamId: "liquid/lfm-3-1.7b:free",
    label: "LFM 3 1.7B",
    shortLabel: "LFM 3 1.7B",
    tag: "Lightweight & fast structured output",
    description: "Lightweight & fast structured output, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    maxOutputTokens: 8192,
    provider: "openrouter",
    category: "fast",
  },
  {
    id: "nvidia/nemotron-3.5-super-vl:free",
    upstreamId: "nvidia/nemotron-3.5-super-vl:free",
    label: "Nemotron 3.5 Super VL",
    shortLabel: "Nemotron 3.5 Super VL",
    tag: "Vision · Multimodal text, image & video",
    description: "Preferred vision model for text, image & video, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: true,
    provider: "openrouter",
    category: "vision",
  },
  {
    id: "google/gemma-4-31b-it:free",
    upstreamId: "google/gemma-4-31b-it:free",
    label: "Gemma 4 31B IT",
    shortLabel: "Gemma 4 31B",
    tag: "Vision · Balanced multimodal text & image",
    description: "Balanced multimodal text & image understanding, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: true,
    provider: "openrouter",
    category: "vision",
  },
  {
    id: "google/gemma-4-26b-a4b-it:free",
    upstreamId: "google/gemma-4-26b-a4b-it:free",
    label: "Gemma 4 26B A4B IT",
    shortLabel: "Gemma 4 26B",
    tag: "Vision · Fast multimodal text & image",
    description: "Fast multimodal text & image processing, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: true,
    isFast: true,
    provider: "openrouter",
    category: "vision",
  },
  {
    id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    upstreamId: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    label: "Nemotron 3 Nano Omni 30B",
    shortLabel: "Nemotron 3 Nano Omni",
    tag: "Vision · Omni-modal text, image, audio & video",
    description: "Omni-modal for text, image, audio & video, 256K context",
    contextWindow: "256K",
    supportsReasoning: true,
    supportsVision: true,
    isFast: true,
    provider: "openrouter",
    category: "vision",
  },
];

export const DIRECT_CURATED_MODELS: CatalogModel[] = [
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    label: "Nemotron 3 Ultra 550B",
    shortLabel: "Nemotron 3 Ultra 550B",
    tag: "Flagship · Reasoning",
    description: "Cortex's flagship reasoning model, with a 1M context window",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    provider: "direct",
    category: "reasoning",
    recommended: true,
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    label: "Kimi K3.1 Pro",
    shortLabel: "Kimi K3.1 Pro",
    tag: "Flagship · Reasoning",
    description: "Flagship deep reasoning & multimodal model, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: true,
    provider: "direct",
    category: "reasoning",
  },
  {
    id: "mistralai/mistral-large-4-1t-a52b",
    label: "Mistral Large 4 1T",
    shortLabel: "Mistral Large 4",
    tag: "Flagship · Reasoning",
    description: "Flagship reasoning & multilingual model, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    provider: "direct",
    category: "reasoning",
  },
  {
    id: "thinkingmachines/inkling-2-small",
    label: "Inkling 2 Small",
    shortLabel: "Inkling 2 Small",
    tag: "Reasoning",
    description: "Compact long-context reasoning model, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    provider: "direct",
    category: "reasoning",
  },
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    label: "Nemotron 3.5 Super VL 120B (Direct)",
    shortLabel: "Super VL Direct",
    tag: "Vision · Reasoning",
    description: "Vision & reasoning multimodal model, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: true,
    provider: "direct",
    category: "vision",
  },
  {
    id: "z-ai/glm-5.3-flash",
    label: "GLM 5.3 Flash",
    shortLabel: "GLM 5.3 Flash",
    tag: "Fast · Reasoning",
    description: "Fast long-context reasoning model, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "direct",
    category: "fast",
  },
  {
    id: "stepfun-ai/step-5-preview",
    label: "Step 5 Preview",
    shortLabel: "Step 5 Preview",
    tag: "Preview · Reasoning",
    description: "Preview reasoning model, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    provider: "direct",
    category: "reasoning",
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    label: "Nemotron 3.5 Lightning 30B (Direct)",
    shortLabel: "Lightning 30B Direct",
    tag: "Fast · Reasoning",
    description: "Fast reasoning model, 1M context",
    contextWindow: "1M",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "direct",
    category: "fast",
  },
  {
    id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    label: "Nemotron 3 Nano Omni (Direct)",
    shortLabel: "Nano Omni Direct",
    tag: "Vision · Fast · Reasoning",
    description: "Fast omni-modal reasoning model, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: true,
    isFast: true,
    provider: "direct",
    category: "vision",
  },
  {
    id: "poolside/laguna-xs-2.1",
    label: "Laguna XS 2.1",
    shortLabel: "Laguna XS 2.1",
    tag: "Coding · Reasoning",
    description: "Code generation & engineering reasoning, 262K context",
    contextWindow: "262K",
    supportsReasoning: true,
    supportsVision: false,
    provider: "direct",
    category: "coding",
  },
  {
    id: "nvidia/nemotron-3.5-bolt-e4b",
    label: "Nemotron 3.5 Bolt E4B",
    shortLabel: "Bolt E4B",
    tag: "Ultra-Fast",
    description: "Ultra-fast low-latency model, 66K context",
    contextWindow: "66K",
    supportsReasoning: true,
    supportsVision: false,
    isFast: true,
    provider: "direct",
    category: "fast",
  },
  {
    id: "minimaxai/minimax-m3.1-flash",
    label: "MiniMax M3.1 Flash",
    shortLabel: "MiniMax M3.1 Flash",
    tag: "Fast",
    description: "Fast general-purpose model, 262K context",
    contextWindow: "262K",
    supportsReasoning: false,
    supportsVision: false,
    isFast: true,
    provider: "direct",
    category: "fast",
  },
];

export const ALL_CATALOG_MODELS: CatalogModel[] = [
  ROUTER_TOP_MODEL,
  ...ORCAROUTER_MODELS,
  ...OPENROUTER_MODELS,
  ...DIRECT_CURATED_MODELS,
];

const ORCAROUTER_SLUG_MAP = new Map<string, string>([
  ["tencent/hy4-preview", "tencent/hy4-preview-free"],
  ["tencent/hy4-preview-free", "tencent/hy4-preview-free"],
  ["tencent/hy3", "tencent/hy3-free"],
  ["tencent/hy3-free", "tencent/hy3-free"],
  ["deepseek/deepseek-v4.1-flash", "deepseek/deepseek-v4.1-flash-free"],
  ["deepseek/deepseek-v4.1-flash-free", "deepseek/deepseek-v4.1-flash-free"],
  ["deepseek/deepseek-v4-flash", "deepseek/deepseek-v4-flash-free"],
  ["deepseek/deepseek-v4-flash-free", "deepseek/deepseek-v4-flash-free"],
]);

const NON_CHAT_PATTERNS = [
  /embed/i,
  /nemoguard/i,
  /safety[-_]?guard/i,
  /content[-_]?safety/i,
  /nvclip/i,
  /gliner/i,
  /video[-_]?detector/i,
  /riva[-_]?translate/i,
  /calibration/i,
  /rerank/i,
];

export const EXCLUDED_DIRECT_SLUGS = new Set<string>([
  "bigcode/starcoder2-15b",
  "google/gemma-3-12b-it",
  "google/gemma-3-4b-it",
  "nvidia/cosmos-reason2-8b",
  "moonshotai/kimi-k3",
  "deepseek-ai/deepseek-v4-flash-0731",
]);

export function isNonChatUtilityModel(modelId: string): boolean {
  return NON_CHAT_PATTERNS.some((re) => re.test(modelId));
}

export function isCortexMaxModel(modelId: string): boolean {
  const m = (modelId || "").trim().toLowerCase();
  return m === "cortex/max" || m === "max";
}

export function isOrcaRouterModel(modelId: string): boolean {
  const m = (modelId || "").trim().toLowerCase();
  return ORCAROUTER_SLUG_MAP.has(m);
}

export function isOpenRouterModel(modelId: string): boolean {
  const m = (modelId || "").trim().toLowerCase();
  return m === "openrouter/free" || m.endsWith(":free") || m.startsWith("openrouter/");
}

export function resolveProvider(modelId: string): ModelProvider {
  if (isCortexMaxModel(modelId)) return "router";
  if (isOrcaRouterModel(modelId)) return "orcarouter";
  if (isOpenRouterModel(modelId)) return "openrouter";
  return "direct";
}

export function resolveUpstreamModelId(modelId: string): string {
  const trimmed = (modelId || "").trim();
  const mapped = ORCAROUTER_SLUG_MAP.get(trimmed.toLowerCase());
  if (mapped) return mapped;
  const entry = getCatalogModel(trimmed);
  return entry?.upstreamId || trimmed;
}

export function toPublicModelId(modelId: string): string {
  const trimmed = (modelId || "").trim();
  const entry = ALL_CATALOG_MODELS.find(
    (m) => m.id === trimmed || m.upstreamId === trimmed
  );
  if (entry) return entry.id;
  return trimmed.replace(/-free$/i, "");
}

export function getCatalogModel(modelId: string): CatalogModel | undefined {
  const target = (modelId || "").trim().toLowerCase();
  return ALL_CATALOG_MODELS.find(
    (m) =>
      m.id.toLowerCase() === target ||
      (m.upstreamId && m.upstreamId.toLowerCase() === target)
  );
}

export function isVisionCapableModel(modelId: string): boolean {
  const entry = getCatalogModel(modelId);
  if (entry) return Boolean(entry.supportsVision);
  const m = (modelId || "").toLowerCase();
  return (
    m === "cortex/max" ||
    m === "max" ||
    m === "openrouter/free" ||
    m.includes("vision") ||
    m.includes("-vl") ||
    m.includes("omni") ||
    m.includes("gemma-4") ||
    m.includes("kimi-k3.1")
  );
}

export function getModelMaxOutputTokens(modelId: string): number | undefined {
  const entry = getCatalogModel(modelId);
  if (entry?.maxOutputTokens) return entry.maxOutputTokens;
  if ((modelId || "").trim().toLowerCase() === "liquid/lfm-3-1.7b:free") {
    return 8192;
  }
  return undefined;
}

export function getModelDisplayLabel(modelId: string): string {
  const entry = getCatalogModel(modelId);
  if (entry) return entry.shortLabel || entry.label;
  const slash = modelId.indexOf("/");
  const base = slash >= 0 ? modelId.slice(slash + 1) : modelId;
  return base.replace(/(:free|-free)$/i, "");
}

export type MaxIntent =
  | "vision"
  | "coding"
  | "reasoning"
  | "research"
  | "structured"
  | "fast";

/**
 * Classifies a prompt and produces a ranked cross-provider candidate list for `cortex/max`
 * using only providers that are actually configured in the current environment.
 */
export function selectMaxCandidates(params: {
  promptText: string;
  hasImages: boolean;
  hasTools: boolean;
  reasoningEffort?: string;
  messageCount: number;
  totalChars: number;
  providers: {
    orcarouter: boolean;
    openrouter: boolean;
    direct: boolean;
  };
}): { intent: MaxIntent; intentLabel: string; candidates: string[] } {
  const { promptText, hasImages, hasTools, reasoningEffort, totalChars, providers } = params;
  const text = (promptText || "").trim();
  const lower = text.toLowerCase();
  const effort = (reasoningEffort || "").toLowerCase();

  let intent: MaxIntent = "fast";
  let intentLabel = "general";

  const hasCodeFence = /```|<code>|<script>|<html|<!doctype/i.test(text);
  const codingHits = (
    lower.match(
      /\b(code|coding|bug|debug|fix|error|stack ?trace|exception|typescript|javascript|python|rust|golang|java|c\+\+|sql|query|regex|api|endpoint|react|next\.?js|tailwind|css|html|svg|node|npm|docker|kubernetes|git|bash|shell|terminal|script|function|class|refactor|architect|algorithm|leetcode|component|build app|web ?app|database|schema|migration|unit ?test|compile|vercel|supabase)\b/g
    ) || []
  ).length;

  const reasoningHits = (
    lower.match(
      /\b(prove|proof|theorem|derive|derivation|integral|derivative|equation|matrix|probability|bayes|combinatorics|logic|puzzle|riddle|paradox|step[- ]by[- ]step|analyze|analysis|trade[- ]?off|evaluate|critique|strategy|first principles|philosophy|math|calculate|solve|optimization|formal|verify|contradiction|deduce|induction)\b/g
    ) || []
  ).length;

  const researchHits = (
    lower.match(
      /\b(research|compare|comparison|versus|vs\.?|summarize|summary|report|essay|article|comprehensive|deep dive|literature|review|roadmap|proposal|whitepaper|plan|document|documentation|explain in detail|pros and cons|market|history of|timeline|translate|translation)\b/g
    ) || []
  ).length;

  const structuredHits = (
    lower.match(
      /\b(json|csv|yaml|xml|toml|extract|parse|format as|convert to|table only|strict schema|key[- ]value|markdown table|classify|sentiment|tag this)\b/g
    ) || []
  ).length;

  if (hasImages) {
    intent = "vision";
    intentLabel = "vision";
  } else if (hasCodeFence || codingHits >= 2 || (codingHits >= 1 && hasTools)) {
    intent = "coding";
    intentLabel = "coding";
  } else if (effort === "high" || effort === "max" || reasoningHits >= 2) {
    intent = "reasoning";
    intentLabel = "deep reasoning";
  } else if (structuredHits >= 2 && text.length < 1500) {
    intent = "structured";
    intentLabel = "structured output";
  } else if (researchHits >= 2 || totalChars > 6000 || text.length > 900) {
    intent = "research";
    intentLabel = "research & synthesis";
  } else if (codingHits >= 1) {
    intent = "coding";
    intentLabel = "coding";
  } else if (reasoningHits >= 1) {
    intent = "reasoning";
    intentLabel = "reasoning";
  } else if (structuredHits >= 1) {
    intent = "structured";
    intentLabel = "structured output";
  } else if (text.length > 260) {
    intent = "research";
    intentLabel = "analysis";
  } else {
    intent = "fast";
    intentLabel = "fast response";
  }

  let rawChain: string[];
  switch (intent) {
    case "vision":
      rawChain = [...VISION_FALLBACK_CHAIN];
      break;
    case "coding":
      rawChain = [
        "deepseek/deepseek-v4.1-flash",
        "recursive/flint-latest:free",
        "baidu/ernie-5.5-flash-preview:free",
        "tencent/hy4-preview",
        "moonshotai/kimi-k3.1-pro",
        "poolside/laguna-xs-2.1",
        "openrouter/free",
      ];
      break;
    case "reasoning":
      rawChain = [
        "tencent/hy4-preview",
        "nvidia/nemotron-3-ultra-550b-a55b:free",
        "moonshotai/kimi-k3.1-pro",
        "deepseek/deepseek-v4.1-flash",
        "mistralai/mistral-large-4-1t-a52b",
        "nvidia/nemotron-3-ultra-550b-a55b",
        "openrouter/free",
      ];
      break;
    case "research":
      rawChain = [
        "tencent/hy4-preview",
        "baidu/ernie-5.5-flash-preview:free",
        "moonshotai/kimi-k3.1-pro",
        "tencent/hy3",
        "nvidia/nemotron-3-ultra-550b-a55b:free",
        "z-ai/glm-5.3-flash",
        "openrouter/free",
      ];
      break;
    case "structured":
      rawChain = [
        "deepseek/deepseek-v4.1-flash",
        "liquid/lfm-3-1.7b:free",
        "deepseek/deepseek-v4-flash",
        "nvidia/nemotron-3.5-lightning:free",
        "z-ai/glm-5.3-flash",
        "openrouter/free",
      ];
      break;
    case "fast":
    default:
      rawChain = [
        "deepseek/deepseek-v4-flash",
        "z-ai/glm-5.3-flash",
        "tencent/hy3",
        "minimaxai/minimax-m3.1-flash",
        "deepseek/deepseek-v4.1-flash",
        "nvidia/nemotron-3.5-lightning:free",
        "openrouter/free",
      ];
      break;
  }

  const filtered = rawChain.filter((id) => {
    const p = resolveProvider(id);
    if (p === "orcarouter") return providers.orcarouter;
    if (p === "openrouter") return providers.openrouter;
    if (p === "direct") return providers.direct;
    return false;
  });

  // Ensure we always have at least one valid candidate if any provider is configured
  const seen = new Set<string>(filtered);
  if (filtered.length === 0) {
    if (providers.orcarouter) seen.add("tencent/hy4-preview");
    if (providers.openrouter) seen.add("openrouter/free");
    if (providers.direct) seen.add("moonshotai/kimi-k3.1-pro");
  }

  return {
    intent,
    intentLabel,
    candidates: Array.from(seen),
  };
}
