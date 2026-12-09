export interface ParsedChunk {
  reasoning: string;
  content: string;
}

const OPEN_TAG = "<think>";
const CLOSE_TAG = "</think>";

/**
 * Stateful streaming parser for inline <think>...</think> XML tags.
 * Safely buffers trailing prefixes when a tag is split across SSE chunks
 * (e.g. "<thi" followed by "nk>").
 */
export class ThinkTagParser {
  private insideThink = false;
  private carry = "";
  private hasEmittedContent = false;

  push(chunk: string): ParsedChunk {
    if (!chunk) return { reasoning: "", content: "" };

    let input = this.carry + chunk;
    this.carry = "";

    let reasoning = "";
    let content = "";

    while (input.length > 0) {
      if (!this.insideThink) {
        const openIdx = input.indexOf(OPEN_TAG);
        if (openIdx !== -1) {
          const before = input.slice(0, openIdx);
          if (before) {
            content += before;
            if (before.trim().length > 0) this.hasEmittedContent = true;
          }
          this.insideThink = true;
          input = input.slice(openIdx + OPEN_TAG.length);
          continue;
        }

        // Check if input ends with a partial prefix of "<think>"
        const prefixLen = longestSuffixPrefix(input, OPEN_TAG);
        if (prefixLen > 0) {
          const safe = input.slice(0, input.length - prefixLen);
          if (safe) {
            content += safe;
            if (safe.trim().length > 0) this.hasEmittedContent = true;
          }
          this.carry = input.slice(input.length - prefixLen);
          break;
        }

        content += input;
        if (input.trim().length > 0) this.hasEmittedContent = true;
        break;
      } else {
        const closeIdx = input.indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          reasoning += input.slice(0, closeIdx);
          this.insideThink = false;
          input = input.slice(closeIdx + CLOSE_TAG.length);
          // Trim single leading newline immediately after closing </think> before first content
          if (!this.hasEmittedContent) {
            input = input.replace(/^\r?\n+/, "");
          }
          continue;
        }

        // Check if input ends with a partial prefix of "</think>"
        const prefixLen = longestSuffixPrefix(input, CLOSE_TAG);
        if (prefixLen > 0) {
          reasoning += input.slice(0, input.length - prefixLen);
          this.carry = input.slice(input.length - prefixLen);
          break;
        }

        reasoning += input;
        break;
      }
    }

    return { reasoning, content };
  }

  flush(): ParsedChunk {
    if (!this.carry) return { reasoning: "", content: "" };
    const leftover = this.carry;
    this.carry = "";
    if (this.insideThink) {
      return { reasoning: leftover, content: "" };
    }
    return { reasoning: "", content: leftover };
  }

  isThinking(): boolean {
    return this.insideThink;
  }
}

function longestSuffixPrefix(text: string, target: string): number {
  const max = Math.min(text.length, target.length - 1);
  for (let len = max; len >= 1; len--) {
    if (text.endsWith(target.slice(0, len))) {
      return len;
    }
  }
  return 0;
}
