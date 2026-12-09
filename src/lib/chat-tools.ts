/**
 * Native OpenAI-compatible function tool schemas for Cortex's
 * web research tools (`web_search`, `fetch_website`) and in-browser
 * WebContainer sandbox tools (`run_terminal_command`, `write_file`),
 * plus the system-prompt hints that tell the model when to use them.
 *
 * Executors live in `components/Workspace.tsx` (browser) and
 * `lib/chat-job-runner.ts` (server-side web tools).
 */

export interface FunctionToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: string;
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}

/** Web search backed by /api/tools/search (DuckDuckGo and fallback providers). */
export const WEB_SEARCH_TOOL_DEF: FunctionToolDef = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live web (DuckDuckGo and other engines) and return matching pages with titles, URLs, and snippets. Use it for current events, news, facts, documentation, releases, versions, prices, or anything you are unsure about — instead of guessing or claiming you cannot access the internet.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "The search query. Be concise and specific: include the key entities and the topic.",
        },
        maxResults: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "Maximum number of results to return. Defaults to 6.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

/** Reads the main text of one specific page via /api/tools/fetch. */
export const FETCH_WEBSITE_TOOL_DEF: FunctionToolDef = {
  type: "function",
  function: {
    name: "fetch_website",
    description:
      "Download a specific web page URL and read its main text content. Use it after web_search to open the most relevant result, or whenever the user pastes a URL you need to read.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "Full http(s) URL of the page to read.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
};

/** Runs shell commands inside the in-browser WebContainer sandbox. */
export const RUN_TERMINAL_COMMAND_TOOL_DEF: FunctionToolDef = {
  type: "function",
  function: {
    name: "run_terminal_command",
    description:
      "Run a shell command in the in-browser Node.js sandbox (WebContainer) and return its combined output and exit code. Use it to run code, check versions (e.g. `node -v`), install dependencies, test builds, or execute anything the user asks for. Commands are non-interactive and time out after 90 seconds.",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description:
            "The shell command to execute, e.g. `node -v` or `npm install && npm run build`.",
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
  },
};

/** Writes files into the in-browser WebContainer sandbox workspace. */
export const WRITE_FILE_TOOL_DEF: FunctionToolDef = {
  type: "function",
  function: {
    name: "write_file",
    description:
      "Create or overwrite a text file in the in-browser sandbox workspace (e.g. index.html, style.css, app.js, package.json). Use it together with run_terminal_command to build and run the projects the user asks for.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "File path relative to the sandbox root, e.g. `index.html` or `src/app.js`. Parent traversal (`..`) is not allowed.",
        },
        content: {
          type: "string",
          description: "Full text content to write into the file.",
        },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
  },
};

export function buildWebToolsSystemHint(): string {
  return [
    "Web research tools (`web_search`, `fetch_website`):",
    "- `web_search` queries the live web (DuckDuckGo-backed) and returns titles, URLs, and snippets. Use it for anything current, factual, or outside your training data — news, releases, versions, docs, prices, people, places — instead of guessing or saying you have no internet access.",
    "- `fetch_website` reads the main text of a specific URL. Use it to open the best `web_search` result or a page the user links.",
    "- For research, search first and fetch only the most relevant pages. Cite the URLs you actually used, in the user's language.",
  ].join("\n");
}

export function buildSandboxToolsSystemHint(): string {
  return [
    "In-browser sandbox tools (`run_terminal_command`, `write_file`):",
    "- `run_terminal_command` executes shell commands in a real Node.js sandbox running inside the user's browser; `write_file` creates or overwrites files in that same sandbox.",
    "- Use them to run the code or commands the user asks for, verify versions/builds/tests, install dependencies, and assemble project files. Prefer a few short, focused commands over long chains (non-interactive, 90s timeout).",
    "- After running something, briefly report the exit code and the relevant output. If a command fails, diagnose the error and retry with a fix.",
  ].join("\n");
}
