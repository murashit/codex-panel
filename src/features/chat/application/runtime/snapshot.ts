import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import type { RuntimeSnapshot } from "../../domain/runtime/state";
import type { ThreadStreamItem } from "../../domain/thread-stream/items";
import { activeThreadState, type ChatSessionSnapshot } from "../state/model";
import { threadStreamItems } from "../state/thread-stream";

interface RuntimeSnapshotInput {
  runtimeConfig: RuntimeSnapshot["runtimeConfig"];
  activeThread: { id: string | null; tokenUsage: ThreadTokenUsage | null };
  runtime: ChatSessionSnapshot["context"]["runtime"];
  rateLimit: RuntimeSnapshot["rateLimit"];
  hasThreadTurns: boolean;
  availableModels: RuntimeSnapshot["availableModels"];
}

export interface ChatRuntimeSharedResources {
  runtimeConfigSnapshot(): RuntimeSnapshot["runtimeConfig"];
  rateLimitsSnapshot(): RuntimeSnapshot["rateLimit"] | undefined;
  modelsSnapshot(): RuntimeSnapshot["availableModels"] | null;
}

export function threadStreamItemsHaveThreadTurns(items: readonly ThreadStreamItem[]): boolean {
  return items.some((item) => item.turnId);
}

export function runtimeSnapshotForChatSlices(input: RuntimeSnapshotInput): RuntimeSnapshot {
  return {
    runtimeConfig: input.runtimeConfig,
    activeThreadId: input.activeThread.id,
    active: input.runtime.active,
    pending: input.runtime.pending,
    tokenUsage: input.activeThread.tokenUsage,
    rateLimit: input.rateLimit,
    hasThreadTurns: input.hasThreadTurns,
    availableModels: input.availableModels,
  };
}

export function runtimeSnapshotForSession(state: ChatSessionSnapshot, shared: ChatRuntimeSharedResources): RuntimeSnapshot {
  const activeThread = activeThreadState(state);
  return runtimeSnapshotForChatSlices({
    runtimeConfig: shared.runtimeConfigSnapshot(),
    activeThread: { id: activeThread?.id ?? null, tokenUsage: activeThread?.tokenUsage ?? null },
    runtime: state.context.runtime,
    rateLimit: shared.rateLimitsSnapshot() ?? null,
    hasThreadTurns: threadStreamItemsHaveThreadTurns(threadStreamItems(state.context.threadStream)),
    availableModels: shared.modelsSnapshot() ?? [],
  });
}
