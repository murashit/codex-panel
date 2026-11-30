import type { RuntimeSettingsSnapshot, ThreadContextSnapshot } from "../../domain/runtime/state";
import { activeThreadState, type ChatSessionSnapshot } from "../state/model";
import { threadStreamItems } from "../state/thread-stream";

export interface RuntimeSettingsResources {
  runtimeConfigSnapshot(): RuntimeSettingsSnapshot["runtimeConfig"];
  modelsSnapshot(): RuntimeSettingsSnapshot["availableModels"] | null;
}

export function runtimeSettingsForSession(state: ChatSessionSnapshot, shared: RuntimeSettingsResources): RuntimeSettingsSnapshot {
  return { ...state.context.runtime, runtimeConfig: shared.runtimeConfigSnapshot(), availableModels: shared.modelsSnapshot() ?? [] };
}

export function threadContextForSession(
  state: ChatSessionSnapshot,
  runtimeConfig: ThreadContextSnapshot["runtimeConfig"],
): ThreadContextSnapshot {
  const activeThread = activeThreadState(state);
  return {
    runtimeConfig,
    activeThreadId: activeThread?.id ?? null,
    tokenUsage: activeThread?.tokenUsage ?? null,
    hasThreadTurns: threadStreamItems(state.context.threadStream).some((item) => item.turnId),
  };
}
