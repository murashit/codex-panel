import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { threadStreamItems } from "../../../../../src/features/chat/application/state/thread-stream";
import type { UserThreadStreamDialogueItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { resumedThreadFixture } from "../../support/activation-event";
import { userDialogueFixture } from "../../support/dialogue";
import { sessionFixture, transitionSession } from "../../support/state";
import { assistantDelta } from "../../support/thread-stream";

describe("active turn aggregate", () => {
  it("only advertises turn transitions that the session will accept", () => {
    const actor = createChatSessionActor();
    const start = { type: "turn.optimistic-started", target: { threadId: "thread", revision: 0 }, item: userItem("prompt") } as const;
    const complete = { type: "turn.completed", turnId: "other", outcome: "completed", turnItems: [] } as const;
    const empty = actor.getSnapshot();
    for (const event of [start, complete]) {
      expect(empty.can(event)).toBe(false);
      actor.send(event);
      expect(actor.getSnapshot()).toBe(empty);
    }
    const active = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    expect(active.getSnapshot().can(start)).toBe(true);
    active.send(start);
    expect(active.getSnapshot().can(start)).toBe(false);
    active.send({ type: "turn.started", threadId: "thread", turnId: "running" });
    expect(active.getSnapshot().can(complete)).toBe(false);
    expect(active.getSnapshot().can({ ...complete, turnId: "running" })).toBe(true);
  });

  it("keeps each restored conversation isolated from late events across thread switches", () => {
    const visit = fc.record({
      thread: fc.constantFrom("a", "b"),
      deliveries: fc.array(
        fc.record({
          age: fc.nat(3),
          kind: fc.constantFrom("delta", "complete"),
        }),
        { maxLength: 10, size: "max" },
      ),
    });
    fc.assert(
      fc.property(fc.array(visit, { minLength: 2, maxLength: 8 }), (visits) => {
        const actor = createChatSessionActor();
        try {
          for (const [index, { thread, deliveries }] of visits.entries()) {
            const turnId = `turn-${index}`;
            actor.send(resumedThreadFixture(thread, { activeTurnId: turnId }));
            expect(activeThreadId(actor.getSnapshot())).toBe(thread);
            expect(actor.getSnapshot().context.activeTurn.turnId).toBe(turnId);
            let running = true;
            let answer = "";
            for (const [position, { age, kind }] of deliveries.entries()) {
              const deliveredTurn = `turn-${Math.max(0, index - age)}`;
              if (kind === "complete") {
                actor.send({ type: "turn.completed", turnId: deliveredTurn, outcome: "completed", turnItems: [] });
                if (deliveredTurn === turnId) running = false;
              } else {
                const delta = String(position);
                actor.send(assistantDelta({ turnId: deliveredTurn, itemId: "answer", delta }));
                if (running && deliveredTurn === turnId) answer += delta;
              }
              const snapshot = actor.getSnapshot();
              expect(snapshot.hasTag("turn-busy")).toBe(running);
              expect(snapshot.context.activeTurn.turnId).toBe(running ? turnId : null);
              const rows = threadStreamItems(snapshot.context.threadStream);
              expect(rows).toMatchObject(answer ? [{ text: answer, turnId }] : []);
            }
          }
        } finally {
          actor.stop();
        }
      }),
      {
        examples: [
          [
            [
              { thread: "a", deliveries: [] },
              {
                thread: "b",
                deliveries: [
                  { age: 0, kind: "delta" },
                  { age: 1, kind: "delta" },
                  { age: 1, kind: "complete" },
                  { age: 0, kind: "complete" },
                ],
              },
            ],
          ],
        ],
      },
    );
  });

  it("owns the optimistic, running, child activity, and completed scopes", () => {
    const optimisticItem = userItem("local-user");
    const optimistic = transitionSession(sessionFixture({ activeThread: { id: "thread" } }), {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: optimisticItem,
    });
    expect(optimistic.matches({ display: { active: "starting" } })).toBe(true);
    expect(optimistic.context.activeTurn.anchorItemId).toBe("local-user");
    expect(optimistic.hasTag("turn-busy")).toBe(true);
    expect(optimistic.context.activeTurn.turnId).toBeNull();

    expect(optimistic.context.threadStream.activeSegment?.items).toEqual([optimisticItem]);

    const secondOptimisticStart = transitionSession(optimistic, {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: userItem("second-local-user"),
    });

    expect(secondOptimisticStart).toBe(optimistic);
    const preAckDelta = transitionSession(
      secondOptimisticStart,
      assistantDelta({ itemId: "assistant", turnId: "turn-1", delta: "working" }),
    );
    expect(preAckDelta).toBe(secondOptimisticStart);

    const running = transitionSession(preAckDelta, {
      type: "turn.start-acknowledged",
      turnId: "turn-1",
      target: { threadId: "thread", revision: preAckDelta.context.panelTargetRevision },
      anchorItemId: "local-user",
    });
    expect(running.matches({ display: { active: "running" } })).toBe(true);
    expect(running.hasTag("turn-busy")).toBe(true);
    expect(running.context.activeTurn.turnId).toBe("turn-1");

    const withChild = transitionSession(running, {
      type: "subagent-activity.tracked",
      threadId: "child-thread",
      parentTurnId: "turn-1",
    });
    const withChildTurn = transitionSession(withChild, {
      type: "subagent-activity.runtime-fact",
      threadId: "child-thread",
      fact: { type: "turn.started", threadId: "child-thread", turnId: "child-turn-1" },
    });
    expect(withChildTurn.context.activeTurn.subagents.byThreadId.get("child-thread")).toMatchObject({
      childTurnId: "child-turn-1",
      liveness: "running",
      outcome: null,
    });

    const withMoreDelta = transitionSession(withChildTurn, assistantDelta({ itemId: "assistant", turnId: "turn-1", delta: " more" }));
    expect(withMoreDelta.context.activeTurn.subagents.byThreadId.has("child-thread")).toBe(true);

    const withAuthRecovery = transitionSession(withMoreDelta, {
      type: "auth-recovery.updated",
      turnId: "turn-1",
      progress: {
        message: "Authentication refreshed.",
        phase: "completed",
      },
    });
    expect(withAuthRecovery.context.activeTurn.authRecovery).toMatchObject({ phase: "completed" });

    const stale = transitionSession(withAuthRecovery, assistantDelta({ itemId: "stale-assistant", turnId: "old-turn", delta: "stale" }));
    expect(stale).toBe(withAuthRecovery);

    const completed = transitionSession(withAuthRecovery, {
      type: "turn.completed",
      turnId: "turn-1",
      outcome: "completed",
      turnItems: [],
    });
    expect(completed.hasTag("turn-busy")).toBe(false);
    expect(completed.context.activeTurn.turnId).toBeNull();

    expect(completed.context.threadStream.activeSegment).toBeNull();
    expect(completed.context.threadStream.pendingSteers).toEqual([]);
    expect(completed.context.activeTurn.subagents.byThreadId).toEqual(new Map());
    expect(completed.context.activeTurn.authRecovery).toBeNull();
    expect(threadStreamItems(completed.context.threadStream)).toEqual(threadStreamItems(withAuthRecovery.context.threadStream));
  });

  it("does not publish stream updates that leave the conversation unchanged", () => {
    const store = createChatSessionActor();
    const listener = vi.fn();
    store.select((snapshot) => snapshot.context).subscribe(listener);
    const item = { id: "log", kind: "system", role: "system", text: "Already reported" } as const;
    store.send({ type: "thread-stream.deduped-log-added", text: item.text, item });
    expect(listener).toHaveBeenCalledOnce();
    listener.mockClear();
    const current = store.getSnapshot();

    store.send({ type: "thread-stream.deduped-log-added", text: item.text, item });
    store.send({ type: "thread-stream.pending-steer-removed", clientId: "unknown" });
    store.send({ type: "history.invalidated" });

    expect(store.getSnapshot()).toBe(current);
    expect(threadStreamItems(current.context.threadStream)).toEqual([item]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("rejects stale parent tracking and pending steers after an active turn changes", () => {
    let state = sessionFixture({ activeThread: { id: "thread" }, activeTurn: { turnId: "turn-a" } });
    state = transitionSession(state, {
      type: "thread-stream.pending-steer-added",
      item: userDialogueFixture("local-steer", "follow up", { clientId: "local-steer", turnId: "turn-a" }),
    });
    state = transitionSession(state, { type: "turn.completed", turnId: "turn-a", outcome: "completed", turnItems: [] });
    const optimisticItem = userItem("local-user-b");
    state = transitionSession(state, {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: optimisticItem,
    });
    state = transitionSession(state, {
      type: "turn.start-acknowledged",
      turnId: "turn-b",
      target: { threadId: "thread", revision: state.context.panelTargetRevision },
      anchorItemId: "local-user-b",
    });

    const staleParent = transitionSession(state, {
      type: "subagent-activity.tracked",
      threadId: "old-child",
      parentTurnId: "old-parent",
    });
    expect(staleParent).toBe(state);
    expect(staleParent.context.activeTurn.subagents.byThreadId).toEqual(new Map());

    const stale = transitionSession(staleParent, {
      type: "thread-stream.user-message-observed",
      item: userDialogueFixture("server-steer", "follow up", { clientId: "local-steer", turnId: "turn-a" }),
    });

    expect(stale).toBe(state);
  });
});

function userItem(id: string, turnId?: string): UserThreadStreamDialogueItem {
  return userDialogueFixture(id, id, { ...(turnId ? { turnId } : {}) });
}
