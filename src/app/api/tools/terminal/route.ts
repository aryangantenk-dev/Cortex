import { NextRequest, NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";

const execPromise = promisify(exec);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_COMMAND_LENGTH = 1000;
const ALLOWED_COMMANDS = [
  "ls", "cat", "grep", "head", "tail", "find", "pwd", "echo", "mkdir", "rm", "cp", "mv",
  "git", "npm", "tsc", "node", "python", "curl", "wget", "ps", "top", "df", "free", "date"
];

async function handleTerminalCommand(rawCommand: unknown) {
  const command = typeof rawCommand === "string" ? rawCommand.trim() : "";
  
  if (!command) {
    return NextResponse.json(
      { error: "Missing required parameter: 'command'." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (command.length > MAX_COMMAND_LENGTH) {
    return NextResponse.json(
      { error: `Command exceeds maximum length of ${MAX_COMMAND_LENGTH} characters.` },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  // Security Check: Hanya izinkan perintah yang diizinkan (sandbox-safe)
  const firstWord = command.split(/\s+/)[0].replace(/[^a-zA-Z0-9_-]/g, "");
  if (!ALLOWED_COMMANDS.includes(firstWord)) {
    return NextResponse.json(
      { error: `Command '${firstWord}' is not allowed in the web container sandbox.` },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    // Jalankan command di dalam workspace /home/user/Cortex
    const { stdout, stderr } = await execPromise(command, { 
      cwd: "/home/user/Cortex",
      timeout: 25000, // 25 detik
      maxBuffer: 1024 * 1024 * 5 // 5MB buffer output
    });

    return NextResponse.json(
      {
        command,
        stdout: stdout || "(No output)",
        stderr: stderr || "(No error)",
        status: "success",
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    const isTimeout = err?.code === "ETIMEDOUT" || err?.signal === "SIGTERM";
    return NextResponse.json(
      {
        command,
        error: isTimeout ? "Command timed out (max 25s)." : (err?.stderr || err?.message || "Execution failed."),
        status: isTimeout ? "timeout" : "error",
      },
      { status: isTimeout ? 504 : 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(req: NextRequest) {
  let body: { command?: unknown };
  try {
    body = (await req.json()) as { command?: unknown };
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  return handleTerminalCommand(body?.command);
}
