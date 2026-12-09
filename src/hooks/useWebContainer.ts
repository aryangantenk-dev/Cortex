"use client";

import { useCallback, useSyncExternalStore } from "react";
import {
  bootWebContainer,
  getWebContainerSnapshot,
  runWorkspaceCommand,
  sendTerminalInput,
  subscribeWebContainer,
  writeWorkspaceFile,
  type CommandResult,
  type SendTerminalInputOptions,
  type WebContainerSnapshot,
  type WriteFileResult,
} from "@/lib/webcontainer";

const SERVER_SNAPSHOT: WebContainerSnapshot = {
  status: "idle",
  error: null,
};

function getServerSnapshot(): WebContainerSnapshot {
  return SERVER_SNAPSHOT;
}

export function useWebContainer() {
  const snapshot = useSyncExternalStore(
    subscribeWebContainer,
    getWebContainerSnapshot,
    getServerSnapshot
  );

  const boot = useCallback(() => bootWebContainer(), []);

  const writeFile = useCallback(
    (path: string, content: string): Promise<WriteFileResult> =>
      writeWorkspaceFile(path, content),
    []
  );

  const runCommand = useCallback(
    (
      command: string,
      onChunk?: (chunk: string) => void,
      options?: {
        signal?: AbortSignal;
        timeoutMs?: number;
        cwd?: string;
        idleTimeoutMs?: number;
      }
    ): Promise<CommandResult> => runWorkspaceCommand(command, onChunk, options),
    []
  );

  const sendInput = useCallback(
    (options?: SendTerminalInputOptions): Promise<CommandResult> =>
      sendTerminalInput(options ?? {}),
    []
  );

  return {
    status: snapshot.status,
    error: snapshot.error,
    isReady: snapshot.status === "ready",
    isBooting: snapshot.status === "booting",
    boot,
    writeFile,
    runCommand,
    sendInput,
  };
}
