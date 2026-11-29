import { describe, expect, it, vi } from "vitest";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { resumedThreadFixture } from "../../support/activation-event";
import { installComposerInputFixtures } from "../../support/composer-input-fixture";
import { planDialogueFixture } from "../../support/dialogue";

const createInput = installComposerInputFixtures();

import { implementPlan, type PlanImplementationHost } from "../../../../../src/features/chat/application/submission/plan-implementation";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { deferred } from "../../../../support/async";

const planItem = (id: string): ThreadStreamItem => planDialogueFixture(id, "Plan");

const streamingPlanItem = (id: string): ThreadStreamItem => planDialogueFixture(id, "Plan", { dialogueState: "streaming" });

function resumeThread(
  sessionActor: ChatSessionActor,
  items: readonly ThreadStreamItem[],
  lifetime: { kind: "persistent" } | { kind: "ephemeral"; mode: "side-chat"; sourceThreadId: string; sourceThreadTitle: string | null } = {
    kind: "persistent" as const,
  },
  threadId = "thread",
): void {
  sessionActor.send(resumedThreadFixture(threadId, { items, lifetime }));
  sessionActor.send({
    type: "active-thread.settings-applied",
    ...sessionActor.getSnapshot().context.runtime.active,
    collaborationMode: "plan",
  });
}

function createPlanImplementationHost() {
  const sessionActor = createChatSessionActor();
  const { input } = createInput({ sessionActor });
  const ensureConnected = vi.fn().mockResolvedValue(true);
  const sendTurnText = vi.fn().mockResolvedValue(undefined);
  const requestDefaultCollaborationModeForNextTurn = vi.fn();
  const host: PlanImplementationHost = {
    sessionActor,
    ensureConnected,
    claimSubmission: (text) => input.claimTextSubmission(text, { restoreOnFailure: false }),
    sendTurnText,
    requestDefaultCollaborationModeForNextTurn,
  };
  return {
    input,
    ensureConnected,
    host,
    requestDefaultCollaborationModeForNextTurn,
    sendTurnText,
    sessionActor,
  };
}

describe("implementPlan", () => {
  it("does not change plan mode while the composer already owns a submission", async () => {
    const { host, input, sessionActor, sendTurnText } = createPlanImplementationHost();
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

  it("does not implement a plan when the pending intent leaves Plan mode", async () => {
    const { host, ensureConnected, sendTurnText, sessionActor } = createPlanImplementationHost();
    resumeThread(sessionActor, [planItem("plan")]);
    sessionActor.send({
      type: "runtime.pending-intent-patched",
      patch: { collaborationMode: { kind: "set", value: "default" } },
    });

    await implementPlan(host, "plan");

    expect(ensureConnected).not.toHaveBeenCalled();
    expect(sendTurnText).not.toHaveBeenCalled();
  });

  it("does not implement a plan while its thread has a running turn", async () => {
    const { host, ensureConnected, sendTurnText, sessionActor } = createPlanImplementationHost();
    resumeThread(sessionActor, [planItem("plan")]);
    sessionActor.send({
      type: "runtime.pending-intent-patched",
      patch: { collaborationMode: { kind: "set", value: "plan" } },
    });
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });

    await implementPlan(host, "plan");

    expect(ensureConnected).not.toHaveBeenCalled();
    expect(sendTurnText).not.toHaveBeenCalled();
  });

  it("ignores a newer streaming plan and implements the completed outcome", async () => {
    const { host, ensureConnected, sendTurnText, sessionActor } = createPlanImplementationHost();
    resumeThread(sessionActor, [planItem("completed"), streamingPlanItem("streaming")]);

    await implementPlan(host, "streaming");

    expect(ensureConnected).not.toHaveBeenCalled();
    expect(sendTurnText).not.toHaveBeenCalled();

    await implementPlan(host, "completed");

    expect(ensureConnected).toHaveBeenCalledOnce();
    expect(sendTurnText).toHaveBeenCalledWith(expect.objectContaining({ text: "Please implement this plan." }));
  });

  it.each(["persistent", "ephemeral"] as const)(
    "requests default mode and implements the latest plan without consuming the draft in a %s chat",
    async (kind) => {
      const { host, ensureConnected, requestDefaultCollaborationModeForNextTurn, sendTurnText, sessionActor } =
        createPlanImplementationHost();
      const plan = planItem("plan");
      resumeThread(
        sessionActor,
        [planItem("first"), plan],
        kind === "persistent" ? { kind } : { kind, mode: "side-chat" as const, sourceThreadId: "source", sourceThreadTitle: "Source" },
      );
      sessionActor.send({ type: "ui.panel-set", panel: "status-panel" });
      sessionActor.send({ type: "composer.draft-set", draft: "edit first" });

      await implementPlan(host, "first");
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
    const { host, ensureConnected, requestDefaultCollaborationModeForNextTurn, sendTurnText, sessionActor } =
      createPlanImplementationHost();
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
    if (destination === "source") resumeThread(sessionActor, [plan]);
    else sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    connecting.resolve(true);
    await implementing;
    expect(requestDefaultCollaborationModeForNextTurn).not.toHaveBeenCalled();
    expect(sendTurnText).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
  });
});
