import { describe, expect, it, vi } from "vitest";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ActiveThreadLifetime } from "../../../../../src/features/chat/application/state/model";
import { implementPlan, type PlanImplementationHost } from "../../../../../src/features/chat/application/submission/plan-implementation";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { resumedThreadFixture } from "../../support/activation-event";
import { createInput } from "../../support/composer-input-fixture";
import { planDialogueFixture } from "../../support/dialogue";

const planItem = (id: string): ThreadStreamItem => planDialogueFixture(id, "Plan");

const streamingPlanItem = (id: string): ThreadStreamItem => planDialogueFixture(id, "Plan", { dialogueState: "streaming" });

function resumeThread(
  sessionActor: ChatSessionActor,
  items: readonly ThreadStreamItem[],
  lifetime: ActiveThreadLifetime = { kind: "persistent" },
): void {
  sessionActor.send(resumedThreadFixture("thread", { items, lifetime }));
  sessionActor.send({
    type: "active-thread.settings-applied",
    ...sessionActor.getSnapshot().context.runtime.active,
    collaborationMode: "plan",
  });
}

function createPlanImplementationHost() {
  const sessionActor = createChatSessionActor();
  const { input } = createInput({ sessionActor });
  return {
    input,
    sessionActor,
    ensureConnected: vi.fn().mockResolvedValue(true),
    claimSubmission: (text) => input.claimTextSubmission(text, { restoreOnFailure: false }),
    sendTurnText: vi.fn().mockResolvedValue(undefined),
    requestDefaultCollaborationModeForNextTurn: vi.fn(),
  } satisfies PlanImplementationHost & { input: typeof input };
}

describe("implementPlan", () => {
  it("does not change plan mode while the composer already owns a submission", async () => {
    const host = createPlanImplementationHost();
    const { input, sessionActor, sendTurnText } = host;
    resumeThread(sessionActor, [planItem("plan")]);
    input.setDraft("existing draft");
    const claim = await input.claimSubmission();
    sessionActor.send({ type: "ui.panel-set", panel: "status-panel" });
    await implementPlan(host, "plan");
    expect(sessionActor.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
    expect(host.requestDefaultCollaborationModeForNextTurn).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBe("status-panel");
    expect(sendTurnText).not.toHaveBeenCalled();
    claim?.settle("failed");
    expect(input.draft).toBe("existing draft");
  });

  it.each([
    { type: "runtime.pending-intent-patched", patch: { collaborationMode: { kind: "set", value: "default" } } },
    { type: "turn.started", threadId: "thread", turnId: "turn" },
  ] as const)("declines the plan before connecting after $type", async (event) => {
    const host = createPlanImplementationHost();
    const { ensureConnected, sendTurnText, sessionActor } = host;
    resumeThread(sessionActor, [planItem("plan")]);
    sessionActor.send(event);
    await implementPlan(host, "plan");
    expect(ensureConnected).not.toHaveBeenCalled();
    expect(sendTurnText).not.toHaveBeenCalled();
  });

  it.each(["persistent", "ephemeral"] as const)(
    "requests default mode and implements the latest completed plan without consuming the draft in a %s chat",
    async (kind) => {
      const host = createPlanImplementationHost();
      const { ensureConnected, requestDefaultCollaborationModeForNextTurn, sendTurnText, sessionActor } = host;
      const plan = planItem("plan");
      resumeThread(
        sessionActor,
        [planItem("first"), plan, streamingPlanItem("streaming")],
        kind === "persistent" ? { kind } : { kind, mode: "side-chat" as const, sourceThreadId: "source", sourceThreadTitle: "Source" },
      );
      sessionActor.send({ type: "ui.panel-set", panel: "status-panel" });
      sessionActor.send({ type: "composer.draft-set", draft: "edit first" });

      await implementPlan(host, "first");
      await implementPlan(host, "streaming");
      expect(ensureConnected).not.toHaveBeenCalled();
      expect(sendTurnText).not.toHaveBeenCalled();
      await implementPlan(host, plan.id);

      expect(ensureConnected).toHaveBeenCalledOnce();
      expect(requestDefaultCollaborationModeForNextTurn).toHaveBeenCalledOnce();
      expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
      expect(sessionActor.getSnapshot().context.composer.draft).toBe("edit first");
      expect(sendTurnText).toHaveBeenCalledWith(expect.objectContaining({ text: "Please implement this plan." }));
    },
  );

  it.each(["source", "another fork"])("does not implement a shared plan after switching to %s while connecting", async (destination) => {
    const host = createPlanImplementationHost();
    const { ensureConnected, requestDefaultCollaborationModeForNextTurn, sendTurnText, sessionActor } = host;
    const plan = planItem("shared-plan");
    resumeThread(sessionActor, [plan]);
    const preparation = {
      draft: { kind: "persistent" as const, sourceThreadId: "thread", boundary: { kind: "through-turn" as const, turnId: "turn" } },
      runtime: sessionActor.getSnapshot().context.runtime,
      display: { items: [plan], turnDiffs: new Map() },
    };
    sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    const connecting = deferred<boolean>();
    ensureConnected.mockReturnValue(connecting.promise);
    const implementing = implementPlan(host, plan.id);
    await waitForAsyncWork(() => expect(ensureConnected).toHaveBeenCalledOnce());
    if (destination === "source") resumeThread(sessionActor, [plan]);
    else sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    connecting.resolve(true);
    await implementing;
    expect(requestDefaultCollaborationModeForNextTurn).not.toHaveBeenCalled();
    expect(sendTurnText).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
  });
});
