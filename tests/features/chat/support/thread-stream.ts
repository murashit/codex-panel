import type { ChatSessionSnapshot } from "../../../../src/features/chat/application/state/model";
import { threadStreamItems } from "../../../../src/features/chat/application/state/thread-stream";
import type { ThreadHistoryPage } from "../../../../src/features/chat/domain/thread-stream/history";
import type { ThreadStreamItem } from "../../../../src/features/chat/domain/thread-stream/items";
import { withSessionPatch } from "./state";
import { transcriptFromItems } from "./transcript";

export function assistantDelta(fields: { turnId: string; itemId: string; delta: string }) {
  return { type: "thread-stream.dialogue-delta-appended", dialogueKind: "assistantResponse", ...fields } as const;
}

export function sessionStreamItems(state: ChatSessionSnapshot): readonly ThreadStreamItem[] {
  return threadStreamItems(state.context.threadStream);
}

export function withStableItems(state: ChatSessionSnapshot, items: readonly ThreadStreamItem[]): ChatSessionSnapshot {
  return withSessionPatch(state, {
    threadStream: { ...state.context.threadStream, history: transcriptFromItems(items) },
  });
}

export function taskProgressFixture(
  turnId: string,
  overrides: Partial<Extract<ThreadStreamItem, { kind: "taskProgress" }>> = {},
): Extract<ThreadStreamItem, { kind: "taskProgress" }> {
  return {
    id: `plan-progress-${turnId}`,
    kind: "taskProgress",
    role: "tool",
    turnId,
    explanation: null,
    steps: [{ step: "Keep this", status: "completed" }],
    executionState: "completed",
    ...overrides,
  };
}

export const historyPageSize = 20;

export function historyPage(
  turns: Readonly<Record<string, readonly ThreadStreamItem[]>>,
  nextCursor: string | null = null,
): ThreadHistoryPage {
  return {
    turns: Object.entries(turns).map(([id, items]) => ({ id, items: items.map((item) => ({ ...item, turnId: id })) })),
    nextCursor,
  };
}
