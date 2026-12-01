import { describe, expect, it } from "vitest";
import { type ActivePanelOperation, activePanelOperationDecision } from "../../../../src/features/chat/application/panel-operation-policy";
import type { ChatActiveThreadState, ChatSessionSnapshot } from "../../../../src/features/chat/application/state/model";
import { sideChatDraft } from "../../../../src/features/chat/application/threads/fork-draft";
import { sessionFixture, transitionSession, withSessionFixture } from "../support/state";

const operations: readonly ActivePanelOperation[] = [
  "submit",
  "start-side-chat",
  "compact",
  "fork",
  "rollback",
  "thread-settings",
  "goal-read",
  "goal-mutation",
  "implement-plan",
];
const temporaryControls: readonly ActivePanelOperation[] = ["submit", "compact", "thread-settings", "implement-plan"];
const agent: ChatActiveThreadState["provenance"] = {
  kind: "subagent",
  parentThreadId: null,
};
const sideChat: ChatActiveThreadState["lifetime"] = {
  kind: "ephemeral",
  mode: "side-chat",
  sourceThreadId: "source",
  sourceThreadTitle: null,
};

const activeCases: { name: string; patch: Partial<ChatActiveThreadState>; allowed: readonly ActivePanelOperation[] }[] = [
  { name: "interactive persistent conversation", patch: {}, allowed: operations },
  { name: "ordinary temporary conversation", patch: { lifetime: { kind: "ephemeral", mode: "ordinary" } }, allowed: temporaryControls },
  { name: "side chat", patch: { lifetime: sideChat }, allowed: temporaryControls },
  {
    name: "ordinary temporary agent without input capability",
    patch: { lifetime: { kind: "ephemeral", mode: "ordinary" }, provenance: agent },
    allowed: [],
  },
  {
    name: "ordinary temporary agent with input capability",
    patch: { lifetime: { kind: "ephemeral", mode: "ordinary" }, provenance: agent, canAcceptDirectInput: true },
    allowed: ["submit"],
  },
  { name: "agent without a server capability", patch: { provenance: agent }, allowed: ["fork", "goal-read"] },
  {
    name: "agent with direct input enabled",
    patch: { provenance: agent, canAcceptDirectInput: true },
    allowed: ["submit", "fork", "goal-read"],
  },
  { name: "agent with direct input disabled", patch: { provenance: agent, canAcceptDirectInput: false }, allowed: ["fork", "goal-read"] },
  { name: "side chat carrying agent provenance", patch: { lifetime: sideChat, provenance: agent }, allowed: ["fork"] },
  {
    name: "interactive conversation with direct input disabled",
    patch: { canAcceptDirectInput: false },
    allowed: operations.filter((operation) => operation !== "submit"),
  },
];

describe("active panel operation policy", () => {
  it.each(activeCases)("applies mode and capability precedence for $name", ({ patch, allowed }) => {
    const state = sessionFixture({
      activeThread: {
        id: "thread",
        lifetime: { kind: "persistent" },
        canAcceptDirectInput: null,
        provenance: { kind: "interactive" },
        ...patch,
      },
    });
    expectAllowedOperations(state, allowed);
  });

  it.each(["creation", "cancellation"] as const)("blocks a fork draft during %s and restores its policy on finish", (type) => {
    const ready = transitionSession(sessionFixture(), { type: "panel.fork-draft-applied", preparation: sideChatDraft("source", null) });
    const revision = ready.context.panelTargetRevision;
    const request = { type: "creation.requested", revision } as const;
    const busy = transitionSession(ready, type === "creation" ? request : { type: "panel.cancellation-started", revision });
    for (const operation of operations) {
      expect(activePanelOperationDecision(busy, operation)).toEqual({
        kind: "blocked",
        message: "Wait for the current fork operation to finish.",
      });
    }
    const finished = transitionSession(
      busy,
      type === "creation" ? { type: "creation.finished", revision } : { type: "panel.cancellation-finished", revision },
    );
    expect(activePanelOperationDecision(finished, "submit").kind).toBe("allowed");
    expect(activePanelOperationDecision(finished, "compact")).toEqual({
      kind: "blocked",
      message: "Send a message to create this side chat before using this action.",
    });
  });

  it.each([false, true])("blocks all operations during creation and restores the conversation choice (temporary=%s)", (ephemeral) => {
    const ready = transitionSession(sessionFixture(), { type: "panel.ephemeral-default-set", ephemeral });
    const revision = ready.context.panelTargetRevision;
    const allowed = ephemeral ? temporaryControls : operations;
    expectAllowedOperations(ready, allowed);
    const request = { type: "creation.requested", revision } as const;
    const creating = transitionSession(ready, request);
    expectAllowedOperations(creating, []);
    const finished = transitionSession(creating, { type: "creation.finished", revision });
    expectAllowedOperations(finished, allowed);
  });

  it.each([
    { provenance: { kind: "interactive" } as const, decision: { kind: "resume-required" } },
    { provenance: agent, decision: { kind: "blocked", message: "Goals are read-only in agent threads." } },
  ])("applies restored conversation restrictions ($provenance.kind)", ({ provenance, decision }) => {
    const state: ChatSessionSnapshot = withSessionFixture(sessionFixture(), {}, "awaiting-resume", {
      threadId: "thread",
      fallbackTitle: null,
      provenance,
    });
    expect(activePanelOperationDecision(state, "goal-mutation")).toEqual(decision);
    expect(activePanelOperationDecision(state, "thread-settings").kind).toBe("blocked");
    expect(activePanelOperationDecision(state, "goal-read").kind).toBe("allowed");
  });
});

function expectAllowedOperations(state: ChatSessionSnapshot, allowed: readonly ActivePanelOperation[]): void {
  for (const operation of operations) {
    expect(activePanelOperationDecision(state, operation).kind, operation).toBe(allowed.includes(operation) ? "allowed" : "blocked");
  }
}
