import { describe, expect, it, vi } from "vitest";
import type { ChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { implementPlan, type PlanImplementationHost } from "../../../../../src/features/chat/application/submission/plan-implementation";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { openSideChatFixture, resumedThreadFixture } from "../../support/activation-event";
import { createInput } from "../../support/composer-input-fixture";
import { planDialogueFixture } from "../../support/dialogue";
import { transcriptFromItems } from "../../support/transcript";
import { submissionFixture } from "./submission.test-support";

const planItem = (id: string): ThreadStreamItem => planDialogueFixture(id, "Plan");

const streamingPlanItem = (id: string): ThreadStreamItem => planDialogueFixture(id, "Plan", { dialogueState: "streaming" });

function resumeThread(sessionActor: ChatSessionActor, items: readonly ThreadStreamItem[], sideChat = false): void {
  if (sideChat) openSideChatFixture(sessionActor, "thread", items);
  else sessionActor.send(resumedThreadFixture("thread", { history: transcriptFromItems(items) }));
  sessionActor.send({
    type: "active-thread.settings-applied",
    ...sessionActor.getSnapshot().context.runtime.active,
    collaborationMode: "plan",
  });
}

function createPlanImplementationHost() {
  const ensureConnected = vi.fn().mockResolvedValue(true);
  const { host, sessionActor, startTurn } = submissionFixture({ ensureConnected });
  const { input } = createInput({ sessionActor });
  return {
    ...host,
    input,
    composer: input,
    sessionActor,
    ensureConnected,
    startTurn,
    requestDefaultCollaborationModeForNextTurn: vi.fn(),
  } satisfies PlanImplementationHost & { input: typeof input; startTurn: typeof startTurn };
}

describe("implementPlan", () => {
  it("does not change plan mode while the composer already owns a submission", async () => {
    const host = createPlanImplementationHost();
    const { input, sessionActor, startTurn } = host;
    resumeThread(sessionActor, [planItem("plan")]);
    input.setDraft("existing draft");
    const claim = await input.claimSubmission();
    sessionActor.send({ type: "ui.panel-set", panel: "status-panel" });
    await implementPlan(host, "plan");
    expect(sessionActor.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
    expect(host.requestDefaultCollaborationModeForNextTurn).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBe("status-panel");
    expect(startTurn).not.toHaveBeenCalled();
    claim?.settle("failed");
    expect(input.draft).toBe("existing draft");
  });

  it.each([
    { type: "runtime.pending-intent-patched", patch: { collaborationMode: { kind: "set", value: "default" } } },
    { type: "turn.started", threadId: "thread", turnId: "turn" },
  ] as const)("declines the plan before connecting after $type", async (event) => {
    const host = createPlanImplementationHost();
    const { ensureConnected, startTurn, sessionActor } = host;
    resumeThread(sessionActor, [planItem("plan")]);
    sessionActor.send(event);
    await implementPlan(host, "plan");
    expect(ensureConnected).not.toHaveBeenCalled();
    expect(startTurn).not.toHaveBeenCalled();
  });

  it.each(["persistent", "ephemeral"] as const)(
    "requests default mode and implements the latest completed plan without consuming the draft in a %s chat",
    async (kind) => {
      const host = createPlanImplementationHost();
      const { ensureConnected, requestDefaultCollaborationModeForNextTurn, startTurn, sessionActor } = host;
      const plan = planItem("plan");
      resumeThread(sessionActor, [planItem("first"), plan, streamingPlanItem("streaming")], kind === "ephemeral");
      sessionActor.send({ type: "ui.panel-set", panel: "status-panel" });
      sessionActor.send({ type: "composer.draft-set", draft: "edit first" });

      await implementPlan(host, "first");
      await implementPlan(host, "streaming");
      expect(ensureConnected).not.toHaveBeenCalled();
      expect(startTurn).not.toHaveBeenCalled();
      await implementPlan(host, plan.id);

      expect(ensureConnected).toHaveBeenCalledOnce();
      expect(requestDefaultCollaborationModeForNextTurn).toHaveBeenCalledOnce();
      expect(sessionActor.getSnapshot().context.ui.toolbarPanel).toBeNull();
      expect(sessionActor.getSnapshot().context.composer.draft).toBe("edit first");
      expect(startTurn).toHaveBeenCalledWith(expect.objectContaining({ input: [{ type: "text", text: "Please implement this plan." }] }));
    },
  );

  it.each(["source", "another fork"])("does not implement a shared plan after switching to %s while connecting", async (destination) => {
    const host = createPlanImplementationHost();
    const { ensureConnected, requestDefaultCollaborationModeForNextTurn, startTurn, sessionActor } = host;
    const plan = planItem("shared-plan");
    resumeThread(sessionActor, [plan]);
    const preparation = {
      draft: { kind: "persistent" as const, sourceThreadId: "thread", boundary: { kind: "through-turn" as const, turnId: "turn" } },
      runtime: sessionActor.getSnapshot().context.runtime,
      display: { history: transcriptFromItems([plan]), turnDiffs: new Map() },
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
    expect(startTurn).not.toHaveBeenCalled();
    expect(sessionActor.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
  });
});
