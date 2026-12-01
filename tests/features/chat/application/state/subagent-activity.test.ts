import { describe, expect, it } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { AgentCoordinationUpdate } from "../../../../../src/features/chat/domain/thread-stream/agent-coordination";
import { resumedThreadFixture } from "../../support/activation-event";

describe("subagent activity state", () => {
  it("keeps the child label current without reviving interrupted work on delayed start", () => {
    const { coordinate, child } = runningParent();
    coordinate("started");
    expect(child()).toMatchObject({ liveness: "running", outcome: null });
    coordinate("interacted", "/root/renamed");
    expect(child()).toMatchObject({ agentLabel: "/root/renamed", liveness: "running", outcome: null });
    coordinate("interrupted");
    expect(child()).toMatchObject({ liveness: "stopped", outcome: null });
    coordinate("started");
    expect(child()).toMatchObject({ liveness: "stopped", outcome: null });
  });

  it.each(["completed", "failed"] as const)("preserves a %s child turn across delayed coordination reports", (outcome) => {
    const { actor, coordinate, child } = runningParent();
    coordinate("started");
    actor.send({
      type: "subagent-activity.runtime-fact",
      threadId: "child",
      fact: {
        type: "turn.completed",
        threadId: "child",
        turnId: "child-turn",
        turnItems: [],
        outcome,
        completedTurnTranscriptSummary: null,
      },
    });
    for (const update of ["started", "interrupted", "completed"] as const) {
      coordinate(update);
      expect(child()).toMatchObject({ agentLabel: "/root/scout", childTurnId: "child-turn", liveness: "stopped", outcome });
    }
  });

  it.each([
    { update: "interrupted", outcome: null },
    { update: "completed", outcome: "completed" },
  ] as const)("stops a running child on the parent's $update report", ({ update, outcome }) => {
    const { actor, coordinate, child } = runningParent();
    actor.send({ type: "subagent-activity.tracked", threadId: "child", parentTurnId: "parent-turn" });
    actor.send({
      type: "subagent-activity.runtime-fact",
      threadId: "child",
      fact: { type: "turn.started", threadId: "child", turnId: "child-turn" },
    });
    coordinate(update);
    expect(child()).toMatchObject({ childTurnId: "child-turn", agentLabel: "/root/scout", liveness: "stopped", outcome });
  });
});

function runningParent() {
  const actor = createChatSessionActor();
  actor.send(resumedThreadFixture("parent", { activeTurnId: "parent-turn" }));
  const coordinate = (update: Exclude<AgentCoordinationUpdate, "snapshot">, agentLabel = "/root/scout") =>
    actor.send({
      type: "subagent-activity.coordination-observed",
      threadId: "child",
      parentTurnId: "parent-turn",
      agentLabel,
      coordinationUpdate: update,
    });
  return { actor, coordinate, child: () => actor.getSnapshot().context.activeTurn.subagents.byThreadId.get("child") };
}
