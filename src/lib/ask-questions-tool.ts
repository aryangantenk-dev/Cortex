/**
 * Client-handled AI tool schema and normalizers for Cortex's
 * interactive multi-step clarification widget (`ask_user_questions`).
 */

export interface AskQuestionItem {
  id: string;
  question: string;
  options: string[];
  allowCustomInput?: boolean;
}

export interface AskQuestionAnswer {
  id: string;
  question: string;
  answer: string;
  isCustom: boolean;
}

export interface PendingQuestionBatch {
  batchId: string;
  convId: string;
  assistantMsgId: string;
  toolCallId: string;
  questions: AskQuestionItem[];
}

export const ASK_USER_QUESTIONS_TOOL_DEF = {
  type: "function" as const,
  function: {
    name: "ask_user_questions",
    description:
      "Present an interactive multi-step multiple-choice clarification card above the user's chat composer. Use this whenever a user request is ambiguous or meaningfully benefits from quick preference selections (such as tech stack, design style, target audience, scope, or format) instead of listing long bulleted questions in plain text.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 5,
          description: "Ordered list of concise clarifying questions (ideally 2–4).",
          items: {
            type: "object",
            properties: {
              id: {
                type: "string",
                description: "Short unique identifier for the question (e.g. 'stack', 'style').",
              },
              question: {
                type: "string",
                description: "Clear, concise question text written in the user's language.",
              },
              options: {
                type: "array",
                minItems: 2,
                maxItems: 5,
                items: { type: "string" },
                description: "Short, mutually distinct answer choices.",
              },
              allowCustomInput: {
                type: "boolean",
                description: "Whether the user can type their own answer (default true).",
              },
            },
            required: ["id", "question", "options"],
            additionalProperties: false,
          },
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
  },
};

export function buildAskQuestionsSystemHint(): string {
  return [
    "Interactive clarification tool (`ask_user_questions`):",
    "- Whenever a user request is genuinely ambiguous or open-ended (e.g., building an app/website, choosing tech stack, design style, target audience, tone, or scope), call `ask_user_questions` with 1–4 crisp multiple-choice questions instead of dumping long bulleted questions in plain text.",
    "- Match the language of the user's message for all question titles and option labels.",
    "- Keep each option concise (2–5 options per question). Set `allowCustomInput: true` unless options are strictly binary.",
    "- Do NOT call `ask_user_questions` for straightforward questions, specific instructions, quick edits, or directly after the user already answered clarifying questions.",
  ].join("\n");
}

function normalizeOptionText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim().slice(0, 120);
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const label = obj.label ?? obj.text ?? obj.title ?? obj.value;
    if (typeof label === "string") return label.trim().slice(0, 120);
  }
  return "";
}

/**
 * Safely parses and normalizes LLM-generated arguments for `ask_user_questions`.
 * Returns an empty array if no valid multi-option questions are present.
 */
export function parseAskQuestionsArgs(raw: Record<string, unknown>): AskQuestionItem[] {
  const list = Array.isArray(raw.questions) ? raw.questions : [];
  const out: AskQuestionItem[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < list.length && out.length < 5; i += 1) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const question =
      typeof rec.question === "string"
        ? rec.question.trim().slice(0, 220)
        : typeof rec.prompt === "string"
          ? rec.prompt.trim().slice(0, 220)
          : "";
    if (!question) continue;

    const rawOptions = Array.isArray(rec.options) ? rec.options : [];
    const seenOpts = new Set<string>();
    const options: string[] = [];
    for (const opt of rawOptions) {
      const clean = normalizeOptionText(opt);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenOpts.has(key)) continue;
      seenOpts.add(key);
      options.push(clean);
      if (options.length >= 6) break;
    }
    if (options.length < 2) continue;

    let id =
      typeof rec.id === "string" && rec.id.trim()
        ? rec.id
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .slice(0, 40)
        : `q${i + 1}`;
    if (!id || seenIds.has(id)) id = `q${i + 1}-${out.length + 1}`;
    seenIds.add(id);

    const allowCustomInput =
      typeof rec.allowCustomInput === "boolean"
        ? rec.allowCustomInput
        : typeof rec.allow_custom_input === "boolean"
          ? rec.allow_custom_input
          : true;

    out.push({ id, question, options, allowCustomInput });
  }

  return out;
}

/**
 * Formats completed stepper answers into a clean, readable user message
 * that continues the conversation loop cleanly.
 */
export function formatAnswersAsUserMessage(answers: AskQuestionAnswer[]): string {
  const valid = answers.filter((a) => a.question.trim() && a.answer.trim());
  if (valid.length === 0) return "";
  if (valid.length === 1) {
    return `${valid[0].question.trim()}\n→ ${valid[0].answer.trim()}`;
  }
  return valid
    .map((a, idx) => `${idx + 1}. **${a.question.trim()}** — ${a.answer.trim()}`)
    .join("\n");
}
