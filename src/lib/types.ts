export type ReasoningEffort = "low" | "medium" | "high";

export type ThemeMode = "light" | "dark";

export type SandboxStatus = "idle" | "booting" | "ready" | "error";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  hostname: string;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: string;
}

export interface ToolExecution {
  id: string;
  name: string;
  /** Optional assistant prose streamed immediately before this tool call round */
  beforeText?: string;
  /** Executed shell command for run_terminal_command */
  command?: string;
  /** Target relative path for write_file */
  path?: string;
  /** Written byte size for write_file or character count for fetch_website */
  contentLength?: number;
  /** Written line count for write_file */
  lineCount?: number;
  /** Search query for web_search */
  query?: string;
  /** Structured results returned by web_search */
  searchResults?: WebSearchResult[];
  /** Target URL for fetch_website */
  url?: string;
  /** Display hostname for fetch_website */
  hostname?: string;
  /** Extracted page title for fetch_website */
  pageTitle?: string;
  /** True when fetched content exceeded the text cap */
  truncated?: boolean;
  /** Cleaned streaming or final terminal output / status message */
  output: string;
  status: "running" | "success" | "error";
  exitCode?: number;
  durationMs?: number;
}

export type ToolTraceEntry =
  | {
      role: "assistant";
      content: string | null;
      toolCalls: ToolCallRequest[];
    }
  | {
      role: "tool";
      toolCallId: string;
      name: string;
      content: string;
    };

export interface Attachment {
  id: string;
  name: string;
  size: number;
  type: string;
  content: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  reasoningTokens?: number;
  credits?: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  reasoningDurationMs?: number;
  reasoningEffort?: ReasoningEffort;
  isThinking?: boolean;
  isStreaming?: boolean;
  wasStopped?: boolean;
  error?: string;
  model?: string;
  attachments?: Attachment[];
  toolExecutions?: ToolExecution[];
  toolTrace?: ToolTraceEntry[];
  usage?: TokenUsage;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  pinned: boolean;
  model: string;
  reasoningEffort: ReasoningEffort;
  createdAt: number;
  updatedAt: number;
}

export type ArtifactKind = "html" | "svg" | "markdown" | "code";

export interface Artifact {
  id: string;
  messageId: string;
  index: number;
  title: string;
  language: string;
  kind: ArtifactKind;
  content: string;
  lineCount: number;
  previewable: boolean;
  version: number;
}

export interface ModelOption {
  id: string;
  label: string;
  tag: string;
  contextWindow?: string;
  supportsReasoning: boolean;
  isFast?: boolean;
  discovered?: boolean;
}

export interface AppSettings {
  model: string;
  defaultEffort: ReasoningEffort;
  autoCollapseThinking: boolean;
  autoOpenArtifacts: boolean;
  systemPrompt: string;
  temperature: number;
}

export const DEFAULT_MODEL = "nvidia/nemotron-3-ultra-550b-a55b";

export const CURATED_MODELS: ModelOption[] = [
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    label: "Nemotron 3 Ultra 550B",
    tag: "Flagship · Reasoning",
    contextWindow: "1M",
    supportsReasoning: true,
  },
  {
    id: "moonshotai/kimi-k3.1-pro",
    label: "Kimi K3.1 Pro",
    tag: "Flagship · Reasoning",
    contextWindow: "1M",
    supportsReasoning: true,
  },
  {
    id: "mistralai/mistral-large-4-1t-a52b",
    label: "Mistral Large 4 1T",
    tag: "Flagship · Reasoning",
    contextWindow: "262K",
    supportsReasoning: true,
  },
  {
    id: "thinkingmachines/inkling-2-small",
    label: "Inkling 2 Small",
    tag: "Reasoning",
    contextWindow: "1M",
    supportsReasoning: true,
  },
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    label: "Nemotron 3.5 Super VL",
    tag: "Vision · Reasoning",
    contextWindow: "262K",
    supportsReasoning: true,
  },
  {
    id: "z-ai/glm-5.3-flash",
    label: "GLM 5.3 Flash",
    tag: "Fast · Reasoning",
    contextWindow: "1M",
    supportsReasoning: true,
    isFast: true,
  },
  {
    id: "stepfun-ai/step-5-preview",
    label: "Step 5 Preview",
    tag: "Preview · Reasoning",
    contextWindow: "1M",
    supportsReasoning: true,
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    label: "Nemotron 3.5 Lightning",
    tag: "Fast · Reasoning",
    contextWindow: "1M",
    supportsReasoning: true,
    isFast: true,
  },
  {
    id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    label: "Nemotron 3 Nano Omni",
    tag: "Fast · Reasoning",
    contextWindow: "262K",
    supportsReasoning: true,
    isFast: true,
  },
  {
    id: "poolside/laguna-xs-2.1",
    label: "Laguna XS 2.1",
    tag: "Coding · Reasoning",
    contextWindow: "262K",
    supportsReasoning: true,
  },
  {
    id: "nvidia/nemotron-3.5-bolt-e4b",
    label: "Nemotron 3.5 Bolt E4B",
    tag: "Ultra-Fast",
    contextWindow: "66K",
    supportsReasoning: true,
    isFast: true,
  },
  {
    id: "minimaxai/minimax-m3.1-flash",
    label: "MiniMax M3.1 Flash",
    tag: "Fast",
    contextWindow: "262K",
    supportsReasoning: false,
    isFast: true,
  },
];

export function getModelDisplayLabel(modelId: string): string {
  const curated = CURATED_MODELS.find((m) => m.id === modelId);
  if (curated) return curated.label;
  const tail = modelId.split("/").pop() || modelId;
  return tail
    .split("-")
    .map((part) => (part.length > 0 ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export function buildModelCatalog(availableModels: string[]): ModelOption[] {
  const curatedIds = new Set(CURATED_MODELS.map((m) => m.id));
  const extras: ModelOption[] = availableModels
    .filter((id) => !curatedIds.has(id))
    .map((id) => {
      const supportsReasoning = /reason|think|r1/i.test(id);
      const isFast = /flash|bolt|lightning|nano|mini|small|fast/i.test(id);
      const tag = supportsReasoning
        ? isFast
          ? "Fast · Reasoning"
          : "Reasoning"
        : isFast
          ? "Fast"
          : "General";
      return {
        id,
        label: getModelDisplayLabel(id),
        tag,
        supportsReasoning,
        isFast,
        discovered: true,
      };
    });
  return [...CURATED_MODELS, ...extras];
}

export const DEFAULT_SETTINGS: AppSettings = {
  model: DEFAULT_MODEL,
  defaultEffort: "medium",
  autoCollapseThinking: true,
  autoOpenArtifacts: true,
  systemPrompt: "",
  temperature: 0.6,
};

export interface StreamEvent {
  type: "meta" | "reasoning" | "content" | "tool_calls" | "usage" | "error" | "done";
  delta?: string;
  model?: string;
  fallbackUsed?: boolean;
  reasoningEffort?: ReasoningEffort;
  toolCalls?: ToolCallRequest[];
  usage?: TokenUsage;
  message?: string;
  status?: number;
  finishReason?: string;
}
