import { describe, expect, it } from "vitest";
import type { ChatSessionEvent } from "../../../../../src/features/chat/application/state/events";
import type { ChatSessionSnapshot } from "../../../../../src/features/chat/application/state/model";
import { projectTurnRuntimeFact } from "../../../../../src/features/chat/application/turns/runtime-fact-projection";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { sessionFixture, transitionSession } from "../../support/state";
import { sessionStreamItems, withStableItems } from "../../support/thread-stream";

function activeRunningState(): ChatSessionSnapshot {
  return transitionSession(sessionFixture({ activeThread: { id: "thread-active" } }), {
    type: "turn.started",
    threadId: "thread-active",
    turnId: "turn-active",
  });
}

function applyActions(state: ChatSessionSnapshot, actions: readonly ChatSessionEvent[]): ChatSessionSnapshot {
  return actions.reduce(transitionSession, state);
}

describe("TurnRuntimeFact projection", () => {
  it("keeps completed auth recovery visible until the next normal activity", () => {
    const state = activeRunningState();
    const completed = projectTurnRuntimeFact(state, {
      type: "auth-recovery.updated",
      turnId: "turn-active",
      progress: {
        message: "Authentication refreshed.",
        phase: "completed",
      },
    });
    const completedState = applyActions(state, completed.events);

    expect(completedState.context.activeTurn.authRecovery).toMatchObject({ phase: "completed", message: "Authentication refreshed." });

    const nextActivity = projectTurnRuntimeFact(completedState, {
      type: "thread-stream.assistant-delta-appended",
      turnId: "turn-active",
      itemId: "assistant",
      delta: "Continuing",
    });
    const nextState = applyActions(completedState, nextActivity.events);

    expect(nextState.context.activeTurn.authRecovery).toBeNull();
  });

  it("does not apply auth recovery state from another turn", () => {
    const state = activeRunningState();
    const projection = projectTurnRuntimeFact(state, {
      type: "auth-recovery.updated",
      turnId: "turn-other",
      progress: { message: "Refreshing credentials...", phase: "running" },
    });

    expect(applyActions(state, projection.events).context.activeTurn.authRecovery).toBeNull();
  });

  it("treats normal completion items as a summary and clears pending separately", () => {
    let state = activeRunningState();
    state = transitionSession(state, {
      type: "thread-stream.item-upserted",
      item: assistantDialogueFixture("before", "before", { sourceItemId: "before", turnId: "turn-active" }),
    });
    state = transitionSession(state, {
      type: "thread-stream.pending-steer-added",
      item: pendingSteerFixture(),
    });

    const projection = projectTurnRuntimeFact(state, {
      type: "turn.completed",
      threadId: "thread-active",
      turnId: "turn-active",
      outcome: "completed",

      completedTurnTranscriptSummary: { userText: null, assistantText: "done" },
      turnItems: [assistantDialogueFixture("assistant", "done", { sourceItemId: "assistant", turnId: "turn-active" })],
    });
    const next = applyActions(state, projection.events);

    expect(next.context.threadStream.pendingSteers).toEqual([]);
    expect(sessionStreamItems(next)).toEqual([
      expect.objectContaining({ id: "before", text: "before" }),
      expect.objectContaining({ id: "assistant", text: "done" }),
    ]);
  });

  it("clears pending steers when a terminal fact has no item payload", () => {
    let state = activeRunningState();
    state = transitionSession(state, {
      type: "thread-stream.pending-steer-added",
      item: pendingSteerFixture(),
    });

    const projection = projectTurnRuntimeFact(state, {
      type: "turn.completed",
      threadId: "thread-active",
      turnId: "turn-active",
      outcome: "interrupted",

      completedTurnTranscriptSummary: null,
      turnItems: [],
    });
    const next = applyActions(state, projection.events);

    expect(next.context.threadStream.pendingSteers).toEqual([]);
  });

  it("updates auto-review results without interrupting streaming or pending guidance", () => {
    let state = activeRunningState();
    state = withStableItems(state, [
      assistantDialogueFixture("m1", "working"),
      {
        reviewKind: "message",
        id: "warning-1",
        kind: "reviewResult",
        role: "tool",
        text: "Approval checking is underway",
        executionState: "completed",
      },
    ]);
    state = withStableItems(state, [
      ...sessionStreamItems(state),
      { id: "unrelated", kind: "reviewResult", reviewKind: "message", role: "tool", text: "Auto-review documentation changed" },
    ]);
    state = transitionSession(state, {
      type: "thread-stream.assistant-delta-appended",
      itemId: "answer",
      turnId: "turn-active",
      delta: "Hello",
    });
    const steer = userDialogueFixture("steer", "Clarify", { clientId: "steer", turnId: "turn-active" });
    state = transitionSession(state, { type: "thread-stream.pending-steer-added", item: steer });
    const item: ThreadStreamItem = {
      reviewKind: "automaticResult",
      id: "review-1",
      kind: "reviewResult",
      role: "tool",
      text: "Approval check accepted",
      turnId: "turn-active",
      executionState: "completed",
    };

    const projection = projectTurnRuntimeFact(state, { type: "autoReviewUpdated", item });
    let next = applyActions(state, projection.events);
    next = applyActions(next, projectTurnRuntimeFact(next, { type: "autoReviewUpdated", item }).events);
    expect(next.context.threadStream.pendingSteers).toEqual([steer]);
    next = transitionSession(next, {
      type: "thread-stream.assistant-delta-appended",
      itemId: "answer",
      turnId: "turn-active",
      delta: " world",
    });
    next = applyActions(
      next,
      projectTurnRuntimeFact(next, { type: "thread-stream.user-message-observed", item: { ...steer, id: "server-steer" } }).events,
    );

    expect(sessionStreamItems(next).map((streamItem) => streamItem.id)).toEqual([
      "m1",
      "warning-1",
      "unrelated",
      "answer",
      "review-1",
      "server-steer",
    ]);
    expect(sessionStreamItems(next).find((streamItem) => streamItem.id === "answer")).toMatchObject({ text: "Hello world" });
    expect(next.context.threadStream.pendingSteers).toEqual([]);
  });
});

function pendingSteerFixture(
  overrides: Partial<Extract<ThreadStreamItem, { kind: "dialogue"; dialogueKind: "user" }>> = {},
): Extract<ThreadStreamItem, { kind: "dialogue"; dialogueKind: "user" }> {
  return userDialogueFixture("local-steer", "follow up", { clientId: "local-steer", turnId: "turn-active", ...overrides });
}
