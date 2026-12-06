import { vi } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { HistoryController, type ThreadHistorySource } from "../../../../../src/features/chat/application/threads/history-controller";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import type { ThreadTranscript } from "../../../../../src/features/chat/domain/thread-stream/transcript";
import { assistantDialogueFixture } from "../../support/dialogue";
import { sessionFixture } from "../../support/state";
import { assistantDelta } from "../../support/thread-stream";

export type HistoryPageReader = ThreadHistorySource["readHistoryPage"];

export function historyFixture(
  readHistoryPage: HistoryPageReader = async () => null,
  threadStream: { historyCursor?: string; history?: ThreadTranscript } = {},
) {
  const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" }, threadStream }));
  const addSystemMessage = vi.fn();
  const showLatestPageAtBottom = vi.fn();
  const loader = new HistoryController({
    sessionActor,
    source: { readHistoryPage },
    addSystemMessage,
    showLatestPageAtBottom,
  });
  return { loader, sessionActor, addSystemMessage, showLatestPageAtBottom };
}

export function message(id: string, text: string, turnId = "turn"): ThreadStreamItem {
  return assistantDialogueFixture(id, text, { turnId });
}

export function completeLiveTurn(sessionActor: ReturnType<typeof createChatSessionActor>): void {
  sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "running" });
  sessionActor.send(assistantDelta({ itemId: "answer", turnId: "running", delta: "Hello" }));
  sessionActor.send({
    type: "turn.completed",
    turnId: "running",
    outcome: "completed",
    turnItems: [],
  });
}
