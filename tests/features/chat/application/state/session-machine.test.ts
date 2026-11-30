import { describe, expect, it } from "vitest";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ChatSessionEvent } from "../../../../../src/features/chat/application/state/events";
import {
  activeThreadState,
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  panelTargetLeaseIsCurrent,
} from "../../../../../src/features/chat/application/state/model";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import { pendingWebSubmissionItem } from "../../../../../src/features/chat/application/submission/web-submission";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import { approvalDetailsDisclosureId } from "../../../../../src/features/chat/domain/pending-requests/disclosure-ids";
import { setCollaborationModeIntent } from "../../../../../src/features/chat/domain/runtime/intent";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { resumedThreadFixture } from "../../support/activation-event";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { reservedRuntimeSettings } from "../../support/settings";
import { sessionFixture, transitionSession, withSessionPatch } from "../../support/state";
import { sessionStreamItems, withStableItems } from "../../support/thread-stream";

describe("transitionSession", () => {
  it("preserves fork details across operation changes and unrelated edits", () => {
    const store = createChatSessionActor();
    const preparation = sideChatDraft("source", null, store.getSnapshot().context.runtime);
    const draft = sendAndRead(store, { type: "panel.fork-draft-applied", preparation });
    const cancelling = sendAndRead(store, {
      type: "panel.cancellation-started",
      revision: draft.context.panelTargetRevision,
    });
    expect(cancelling.matches({ "fork-draft": "cancelling" })).toBe(true);
    expect(cancelling.context.panel).toMatchObject({ draft: preparation.draft });
    expect(sendAndRead(store, { type: "composer.draft-set", draft: "edit" }).context.panel).toBe(cancelling.context.panel);
    const ready = sendAndRead(store, { type: "panel.operation-finished", revision: draft.context.panelTargetRevision });
    expect(ready.value).toEqual(draft.value);
    expect(ready.context.panel).toEqual(draft.context.panel);
  });

  it("processes queued navigation before a stale creation sent by the same subscriber", () => {
    const store = createChatSessionActor();
    const revision = store.getSnapshot().context.panelTargetRevision;
    const observed: ChatSessionSnapshot["value"][] = [];
    store.select((snapshot) => snapshot.value).subscribe((value) => observed.push(value));
    store.subscribe((snapshot) => {
      if (snapshot.matches({ empty: "creating" })) {
        store.send({ type: "panel.restored-thread-applied", threadId: "replacement", fallbackTitle: null });
        store.send({ ...resumedThreadFixture("late"), type: "active-thread.created", expectedPanelTargetRevision: revision });
      }
    });
    const result = sendAndRead(store, { type: "panel.creation-started", revision });
    expect(observed).toEqual([{ empty: "creating" }, "awaiting-resume"]);
    expect(result).toBe(store.getSnapshot());
    expect(result.matches("awaiting-resume")).toBe(true);
    expect(result.context.panel).toMatchObject({ threadId: "replacement" });
  });

  it("leaves composer restoration to its owner when the connection scope clears pending web context", () => {
    const pending = pendingWebSubmissionItem("local-web", "https://example.com", "summarize");
    if (!pending) throw new Error("Expected pending web submission");
    const state = transitionSession(transitionSession(sessionFixture(), { type: "composer.draft-set", draft: "" }), {
      type: "web-submission.pending",
      submission: {
        id: pending.id,
        item: pending,
        targetThreadId: null,
      },
    });

    const cleared = transitionSession(state, { type: "connection.scoped-cleared" });

    expect(cleared.context.pendingSubmission).toBeNull();
    expect(cleared.context.composer.draft).toBe("");
  });

  it("keeps the panel draft when its restored thread resumes", () => {
    let state = transitionSession(sessionFixture({ activeThread: { id: "thread-1" } }), {
      type: "composer.draft-set",
      draft: "Continue here",
    });
    state = transitionSession(state, { type: "connection.scoped-cleared" });

    const resumed = transitionSession(state, resumedThreadFixture("thread-1"));

    expect(resumed.context.composer.draft).toBe("Continue here");
  });

  it("accepts completion only for the turn restored on the current thread", () => {
    const actor = createChatSessionActor();
    actor.send(resumedThreadFixture("first", { activeTurnId: "previous" }));
    actor.send(resumedThreadFixture("second", { activeTurnId: "restored" }));
    const complete = { type: "turn.completed", turnId: "previous", outcome: "completed", turnItems: [] } as const;
    actor.send(complete);
    expect(actor.getSnapshot().matches({ active: "running" })).toBe(true);
    expect(actor.getSnapshot().context.activeTurn.turnId).toBe("restored");
    actor.send({ ...complete, turnId: "restored" });
    expect(actor.getSnapshot().matches({ active: "idle" })).toBe(true);
  });

  it("keeps pending web input on creation and discards it on navigation", () => {
    const pending = pendingWebSubmission("current-web");
    const state = withPending(sessionFixture(), pending.id, "committed");
    const created = transitionSession(state, { ...resumedThreadFixture("created-thread"), type: "active-thread.created" });
    const navigated = transitionSession(state, resumedThreadFixture("resumed-thread"));
    expect(created.context.pendingSubmission?.context).toEqual({ ...pending, targetThreadId: "created-thread" });
    expect(navigated.context.pendingSubmission).toBeNull();
  });

  it.each([
    { label: "a different submission", phase: "committed", actionId: "older-web" },
    { label: "an uncommitted submission", phase: "cancellable", actionId: "current-web" },
  ] as const)("ignores an optimistic turn start owned by $label", ({ phase, actionId }) => {
    const state = withPending(sessionFixture({ activeThread: { id: "thread" } }), "current-web", phase);
    const item = pendingWebSubmission("optimistic").item;

    const next = transitionSession(state, {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item,

      pendingSubmissionId: actionId,
    });

    expect(next).toBe(state);
  });

  it("adopts an optimistic turn start from the matching committed web submission", () => {
    const state = withPending(sessionFixture({ activeThread: { id: "thread" } }), "current-web", "committed");
    const item = pendingWebSubmission("optimistic").item;

    const next = transitionSession(state, {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item,

      pendingSubmissionId: "current-web",
    });

    expect(next.context.pendingSubmission).toBeNull();
    expect(next.context.threadStream.activeSegment?.items).toEqual([item]);
  });

  it.each([
    ["web-submission.committed", "cancellable"],
    ["web-submission.cancelled", "cancellable"],
    ["web-submission.failed", "committed"],
    ["web-submission.steer-pending", "committed"],
  ] as const)("ignores %s for a replaced submission or an incompatible phase", (type, phase) => {
    const submissionId = "original";
    const action =
      type === "web-submission.steer-pending" ? { type, submissionId, item: pendingWebSubmission("steer").item } : { type, submissionId };
    const original = withPending(sessionFixture(), submissionId, phase === "cancellable" ? "committed" : "cancellable");
    const replacement = withPending(original, "replacement", phase);
    expect(transitionSession(original, action)).toBe(original);
    expect(transitionSession(replacement, action)).toBe(replacement);
  });

  it("moves a committed web submission into the pending steer projection", () => {
    let state = sessionFixture();
    state = withPending(state, "current-web", "committed");
    const adoptedItem = {
      ...pendingWebSubmission("adopted-web").item,
      clientId: "local-steer",
      contextAttachments: [{ label: "Web page", detail: "https://example.com/" }],
      referencedFiles: [{ name: "Note.md", path: "/vault/Note.md" }],
    };

    const next = transitionSession(state, {
      type: "web-submission.steer-pending",
      submissionId: "current-web",
      item: adoptedItem,
    });

    expect(next.context.pendingSubmission).toBeNull();
    expect(sessionStreamItems(next)).toEqual([]);
    expect(next.context.threadStream.pendingSteers).toEqual([adoptedItem]);
  });

  it("keeps server identity on disconnect without owning shared resources", () => {
    const state = sessionFixture({
      connection: {
        initializeResponse: {
          codexHome: "/old/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
          userAgent: "codex-old",
        },
      },
    });

    const disconnected = transitionSession(state, { type: "connection.scoped-cleared" });
    expect(disconnected.context.connection.initializeResponse).toEqual(state.context.connection.initializeResponse);
  });

  it.each([
    { label: "interactive", provenance: { kind: "interactive" } as const },
    {
      label: "subagent",
      provenance: {
        kind: "subagent",
        parentThreadId: "parent",
      } as const,
    },
  ])("keeps an active $label thread reconnectable across a same-context disconnect", ({ provenance }) => {
    let state = sessionFixture({
      activeThread: {
        id: "active-thread",
        name: "Reconnect me",
        lifetime: { kind: "persistent" },
        provenance,
      },
    });
    state = withStableItems(state, [dialogueItem("retained-item")]);

    const disconnected = transitionSession(state, { type: "connection.scoped-cleared" });

    expect(disconnected.matches("awaiting-resume")).toBe(true);

    expect(disconnected.context.panel).toEqual({ threadId: "active-thread", fallbackTitle: "Reconnect me", provenance });
    expect(disconnected.context.threadStream.stableItems).toEqual([dialogueItem("retained-item")]);
  });

  it("expires an active ephemeral thread instead of making it reconnectable", () => {
    let state = sessionFixture({
      activeThread: {
        id: "side-thread",
        name: "Side chat",
        lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: "Source" },
      },
    });
    state = withStableItems(state, [dialogueItem("side-item")]);

    const disconnected = transitionSession(state, { type: "connection.scoped-cleared" });

    expect(disconnected.matches("empty")).toBe(true);
    expect(disconnected.context.threadStream.stableItems).toEqual([]);
  });

  it("applies restored thread identity as an atomic thread-scoped transition", () => {
    const state = threadScopedResidue({ threadId: "old-thread", draft: "stale draft", itemId: "stale-item" });

    const restored = transitionSession(state, {
      type: "panel.restored-thread-applied",
      threadId: "restored-thread",
      fallbackTitle: "Restored title",
    });

    expect(restored.matches("awaiting-resume")).toBe(true);

    expect(restored.context.panel).toEqual({ threadId: "restored-thread", fallbackTitle: "Restored title", provenance: null });
    expect(restored.context.connection.statusText).toBe("Thread ready to resume.");
    expectThreadScopeReset(restored, { items: [] });

    const disconnected = transitionSession(restored, { type: "connection.scoped-cleared" });
    expect(disconnected.value).toEqual(restored.value);
    expect(disconnected.context.panel).toEqual(restored.context.panel);
  });

  it("invalidates an old panel lease even when navigation returns to the same thread", () => {
    let state = transitionSession(sessionFixture(), resumedThreadFixture("first"));
    const oldLease = capturePanelTargetLease(state);

    state = transitionSession(state, resumedThreadFixture("second"));
    state = transitionSession(state, resumedThreadFixture("first"));

    expect(panelTargetLeaseIsCurrent(state, oldLease)).toBe(false);
    expect(state.context.panelTargetRevision).toBeGreaterThan(oldLease.revision);
  });

  it("preserves a panel lease when an awaited thread becomes active", () => {
    let state = transitionSession(sessionFixture(), {
      type: "panel.restored-thread-applied",
      threadId: "restored",
      fallbackTitle: "Restored",
    });
    const lease = capturePanelTargetLease(state);

    state = transitionSession(state, resumedThreadFixture("restored"));

    expect(panelTargetLeaseIsCurrent(state, lease)).toBe(true);
  });

  it("ignores stale clear and resume transitions after the panel target changes", () => {
    let state = transitionSession(sessionFixture(), resumedThreadFixture("first"));
    const staleRevision = state.context.panelTargetRevision;
    state = transitionSession(state, resumedThreadFixture("newer"));

    const staleClear = transitionSession(state, {
      type: "active-thread.cleared",
      expectedPanelTargetRevision: staleRevision,
    });
    const staleResume = transitionSession(state, {
      ...resumedThreadFixture("stale-resume"),
      expectedPanelTargetRevision: staleRevision,
    });

    expect(staleClear).toBe(state);
    expect(staleResume).toBe(state);
    expect(activeThreadState(state)?.id).toBe("newer");
  });

  it("applies clear and resume transitions with the current panel target revision", () => {
    const state = transitionSession(sessionFixture(), resumedThreadFixture("current"));
    const currentRevision = state.context.panelTargetRevision;

    const cleared = transitionSession(state, {
      type: "active-thread.cleared",
      expectedPanelTargetRevision: currentRevision,
    });
    const resumed = transitionSession(state, {
      ...resumedThreadFixture("next"),
      expectedPanelTargetRevision: currentRevision,
    });

    expect(cleared.matches("empty")).toBe(true);
    expect(cleared.context.panelTargetRevision).toBeGreaterThan(currentRevision);
    expect(activeThreadState(resumed)?.id).toBe("next");
    expect(resumed.context.panelTargetRevision).toBeGreaterThan(currentRevision);
  });

  it("invalidates the panel target when clearing an already empty thread scope", () => {
    const state = sessionFixture();

    const cleared = transitionSession(state, {
      type: "active-thread.cleared",
      expectedPanelTargetRevision: state.context.panelTargetRevision,
    });

    expect(cleared.matches("empty")).toBe(true);
    expect(cleared.context.panelTargetRevision).toBe(state.context.panelTargetRevision + 1);
  });

  it("keeps active-only metadata out of the awaiting-resume phase", () => {
    let state = transitionSession(sessionFixture(), {
      type: "panel.restored-thread-applied",
      threadId: "restored-thread",
      fallbackTitle: "Restored title",
    });
    const awaitingResume = state.context.panel;

    const usage = {
      total: { totalTokens: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      last: { totalTokens: 1, inputTokens: 1, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 },
      modelContextWindow: 100,
    };
    state = transitionSession(state, { type: "active-thread.token-usage-set", tokenUsage: usage });
    state = transitionSession(state, { type: "turn.started", threadId: "other-thread", turnId: "stale-turn" });

    expect(state.matches("awaiting-resume")).toBe(true);
    expect(state.context.panel).toEqual(awaitingResume);
    expect(state.hasTag("turn-busy")).toBe(false);
  });

  it("clears active turn and thread-scoped state", () => {
    let state = threadScopedResidue({ draft: "keep me", itemId: "m1" });
    state = withSessionPatch(state, {
      runtime: {
        active: {
          model: "gpt-5.1",
          reasoningEffort: "high",
          serviceTier: "fast",
          approvalsReviewer: "auto_review",
          activePermissionProfile: { id: ":workspace", extends: null },
        },
      },
    });
    const pendingState = transitionSession(state, {
      type: "runtime.pending-intent-patched",
      patch: {
        model: { kind: "set", value: "gpt-5.2" },
        permissionProfile: { kind: "set", value: ":read-only" },
        reasoningEffort: { kind: "set", value: "medium" },
        fastMode: { kind: "set", value: "disabled" },
        approvalsReviewer: { kind: "set", value: "user" },
      },
    });

    const next = transitionSession(pendingState, { type: "active-thread.cleared" });

    expect(next.matches("empty")).toBe(true);
    expect(next.context.runtime.active.model).toBeNull();
    expect(next.context.runtime.active.reasoningEffort).toBeNull();
    expect(next.context.runtime.active.serviceTier).toBeNull();
    expect(next.context.runtime.active.approvalsReviewer).toBeNull();
    expect(next.context.runtime.active.activePermissionProfile).toBeNull();
    expect(next.context.runtime.active.collaborationMode).toBeNull();
    expect(next.context.runtime.pending.model).toEqual({ kind: "unchanged" });
    expect(next.context.runtime.pending.permissionProfile).toEqual({ kind: "unchanged" });
    expect(next.context.runtime.pending.reasoningEffort).toEqual({ kind: "unchanged" });
    expect(next.context.runtime.pending.fastMode).toEqual({ kind: "unchanged" });
    expect(next.context.runtime.pending.approvalsReviewer).toEqual({ kind: "unchanged" });
    expect(next.context.runtime.pending.collaborationMode).toEqual({ kind: "unchanged" });
    expectThreadScopeReset(next, { items: [] });
  });

  it("resets thread-scoped state when resuming a thread", () => {
    const state = threadScopedResidue({ threadId: "previous-thread", turnId: "previous-turn" });
    const resumedItems = [dialogueItem("resumed-message")];

    const next = transitionSession(
      state,
      resumedThreadFixture("resumed-thread", {
        model: "gpt-5.1",
        reasoningEffort: "high",
        serviceTier: "fast",
        approvalsReviewer: "user",
        items: resumedItems,
      }),
    );

    expect(activeThreadState(next)).toMatchObject({ id: "resumed-thread" });
    expect(next.context.runtime.active.collaborationMode).toBeNull();
    expect(next.context.runtime.pending.collaborationMode).toEqual({ kind: "unchanged" });
    expectThreadScopeReset(next, { items: resumedItems });
  });

  it("preserves empty-panel runtime reservations when thread activation explicitly requests it", () => {
    let state = sessionFixture();
    state = transitionSession(state, {
      type: "runtime.pending-intent-patched",
      patch: reservedRuntimeSettings,
    });

    const next = transitionSession(
      state,
      resumedThreadFixture("started-thread", {
        model: "gpt-5",
        reasoningEffort: "medium",
        serviceTier: "fast",
        approvalsReviewer: "user",
        preserveRequestedRuntimeSettings: true,
      }),
    );

    expect(activeThreadState(next)?.id).toBe("started-thread");
    expect(next.context.runtime.active.model).toBe("gpt-5");
    expect(next.context.runtime.active.reasoningEffort).toBe("medium");
    expect(next.context.runtime.active.serviceTier).toBe("fast");
    expect(next.context.runtime.active.approvalsReviewer).toBe("user");
    expect(next.context.runtime.pending).toEqual(reservedRuntimeSettings);
    expect(next.context.runtime.active.collaborationMode).toBeNull();
  });

  it("starts resumed threads with empty display state when no history items are supplied", () => {
    let state = sessionFixture();
    state = withStableItems(state, [dialogueItem("previous-message")]);

    const next = transitionSession(state, resumedThreadFixture("resumed-thread"));

    expect(sessionStreamItems(next)).toEqual([]);
  });

  it.each([
    ["another thread", "other-thread", "local-user"],
    ["another submission", "thread", "old-user"],
  ])("ignores start responses belonging to %s", (_label, threadId, anchorItemId) => {
    const state = transitionSession(sessionFixture({ activeThread: { id: "thread" } }), {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: userItem("local-user"),
    });

    expect(
      transitionSession(state, {
        type: "turn.start-acknowledged",
        target: { threadId, revision: state.context.panelTargetRevision },
        anchorItemId,
        turnId: "turn",
      }),
    ).toBe(state);
    expect(
      transitionSession(state, {
        type: "turn.start-failed",
        target: { threadId, revision: state.context.panelTargetRevision },
        anchorItemId,
      }),
    ).toBe(state);
  });

  it("acknowledges only its optimistic item without mutating the previous state", () => {
    const previous = withStableItems(sessionFixture({ activeThread: { id: "thread" } }), [dialogueItem("previous")]);
    const state = transitionSession(previous, {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: userItem("local-user"),
    });
    const next = transitionSession(state, {
      type: "turn.start-acknowledged",
      target: { threadId: "thread", revision: state.context.panelTargetRevision },
      anchorItemId: "local-user",
      turnId: "turn",
    });

    expect(next.matches({ active: "running" })).toBe(true);
    expect(next.context.activeTurn.turnId).toBe("turn");
    expect(sessionStreamItems(next)).toEqual([dialogueItem("previous"), { ...userItem("local-user"), turnId: "turn" }]);
    expect(sessionStreamItems(state)).toEqual([dialogueItem("previous"), userItem("local-user")]);

    const failed = transitionSession(state, {
      type: "turn.start-failed",
      target: { threadId: "thread", revision: state.context.panelTargetRevision },
      anchorItemId: "local-user",
    });
    expect(failed.hasTag("turn-busy")).toBe(false);
    expect(sessionStreamItems(failed)).toEqual([dialogueItem("previous")]);
  });

  it.each(["notification", "response"] as const)("preserves prompt ownership and live order when %s arrives first", (first) => {
    const prompt = userItem("local-user");
    const notice = { id: "notice", kind: "system", role: "system", text: "Connection restored" } as const;
    let state = transitionSession(sessionFixture({ activeThread: { id: "thread" } }), {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: prompt,
    });
    const notification: ChatSessionEvent = { type: "turn.started", threadId: "thread", turnId: "turn" };
    const response: ChatSessionEvent = {
      type: "turn.start-acknowledged",
      target: { threadId: "thread", revision: state.context.panelTargetRevision },
      anchorItemId: prompt.id,
      turnId: "turn",
    };
    state = transitionSession(state, first === "notification" ? notification : response);
    const stableItemsAtStart = state.context.threadStream.stableItems;
    state = transitionSession(state, { type: "thread-stream.system-item-added", item: notice });
    state = transitionSession(state, {
      type: "thread-stream.assistant-delta-appended",
      itemId: "assistant",
      turnId: "turn",
      delta: "working",
    });
    const request = Symbol();
    state = transitionSession(state, { type: "history.started", request, older: false });
    const page: ChatSessionEvent = {
      type: "history.finished",
      request,
      revision: state.context.panelTargetRevision,
      threadId: "thread",
      result: {
        page: { turns: [{ id: "turn", items: [{ ...dialogueItem("assistant"), turnId: "turn" }] }], nextCursor: null },
        displayItems: [],
        stableItemsAtStart,
        older: false,
      },
    };
    state = transitionSession(state, page);
    const next = transitionSession(state, first === "notification" ? response : notification);

    const expected = [{ ...prompt, turnId: "turn" }, notice, expect.objectContaining({ id: "assistant", text: "working", turnId: "turn" })];
    expect(sessionStreamItems(next)).toEqual(expected);
    expect(
      transitionSession(next, {
        type: "turn.start-acknowledged",
        target: { threadId: "thread", revision: state.context.panelTargetRevision },
        anchorItemId: prompt.id,
        turnId: "old-turn",
      }),
    ).toBe(next);

    const answer = { ...dialogueItem("assistant"), text: "Done", turnId: "turn" };
    const completed = transitionSession(next, { type: "turn.completed", turnId: "turn", outcome: "completed", turnItems: [answer] });
    const finalItems = [{ ...prompt, turnId: "turn" }, notice, expect.objectContaining(answer)];
    expect(sessionStreamItems(completed)).toEqual(finalItems);
    expect(sessionStreamItems(transitionSession(completed, page))).toEqual(finalItems);
  });

  it("ignores stale turn start failures after the turn is already running", () => {
    let state = sessionFixture({ activeThread: { id: "thread" } });
    state = withSessionPatch(state, { activeTurn: { turnId: "turn" } });
    state = withStableItems(state, [dialogueItem("existing")]);

    const next = transitionSession(state, {
      type: "turn.start-failed",
      target: { threadId: "thread", revision: state.context.panelTargetRevision },
      anchorItemId: "local-user",
    });

    expect(next.hasTag("turn-busy")).toBe(true);
    expect(next.context.activeTurn.turnId).toBe("turn");
    expect(sessionStreamItems(next)).toEqual([dialogueItem("existing")]);
  });

  it("clears turn-scoped requests and preserves transcript rows on disconnect", () => {
    let state = sessionFixture({ activeThread: { id: "thread" }, activeTurn: { turnId: "turn" } });
    state = withSessionPatch(state, { requests: { approvals: [approval(1)] } });
    state = withSessionPatch(state, { requests: { pendingUserInputs: [userInput(2)] } });
    state = withStableItems(state, [dialogueItem("kept")]);
    state = withSessionPatch(state, { ui: { disclosures: { approvalDetails: new Set([approvalDetailsDisclosureId(1)]) } } });
    state = withSessionPatch(state, { ui: { disclosures: { textDetails: new Set(["kept:details"]) } } });
    state = transitionSession(state, {
      type: "subagent-activity.tracked",
      threadId: "child",
      parentTurnId: "turn",
    });

    const next = transitionSession(state, { type: "connection.scoped-cleared" });

    expect(next.hasTag("turn-busy")).toBe(false);
    expect(next.context.activeTurn.turnId).toBeNull();
    expect(next.context.requests.approvals).toEqual([]);
    expect(next.context.requests.pendingUserInputs).toEqual([]);
    expect(sessionStreamItems(next)).toEqual([dialogueItem("kept")]);
    expect(next.context.activeTurn.subagents.byThreadId.size).toBe(0);
    expect([...next.context.ui.disclosures.approvalDetails]).toEqual([]);
    expect([...next.context.ui.disclosures.textDetails]).toEqual(["kept:details"]);
  });

  it("resolves requests while optionally appending a result item", () => {
    let state = sessionFixture({ requests: { approvals: [approval(1)] } });
    state = withSessionPatch(state, { requests: { pendingUserInputs: [userInput(2)] } });
    state = withStableItems(state, [dialogueItem("existing")]);
    state = withSessionPatch(state, { ui: { disclosures: { approvalDetails: new Set([approvalDetailsDisclosureId(1)]) } } });
    state = withSessionPatch(state, { ui: { disclosures: { textDetails: new Set(["existing:details"]) } } });

    const withoutResult = transitionSession(state, { type: "request.resolved", requestId: 1 });
    expect(withoutResult.context.requests.approvals).toEqual([]);
    expect(withoutResult.context.requests.pendingUserInputs).toEqual([userInput(2)]);
    expect(sessionStreamItems(withoutResult)).toEqual([dialogueItem("existing")]);
    expect([...withoutResult.context.ui.disclosures.approvalDetails]).toEqual([]);
    expect([...withoutResult.context.ui.disclosures.textDetails]).toEqual(["existing:details"]);

    const resultItem = dialogueItem("result");
    const withResult = transitionSession(withoutResult, { type: "request.resolved", requestId: 2, resultItem });
    expect(withResult.context.requests.pendingUserInputs).toEqual([]);
    expect(sessionStreamItems(withResult)).toEqual([dialogueItem("existing"), resultItem]);
    expect([...withResult.context.ui.disclosures.textDetails]).toEqual(["existing:details"]);
  });

  it("ignores stale request resolutions without appending result items", () => {
    let state = sessionFixture();
    state = withStableItems(state, [dialogueItem("existing")]);
    state = withSessionPatch(state, { ui: { disclosures: { textDetails: new Set(["existing:details"]) } } });

    const next = transitionSession(state, { type: "request.resolved", requestId: 99, resultItem: dialogueItem("stale result") });

    expect(sessionStreamItems(next)).toEqual([dialogueItem("existing")]);
    expect([...next.context.ui.disclosures.textDetails]).toEqual(["existing:details"]);
  });

  it("keeps an earlier prompt when the next turn completes with the same text and no client ID", () => {
    const prompt = userItem("local-user");
    let state = transitionSession(sessionFixture({ activeThread: { id: "thread" } }), {
      type: "turn.optimistic-started",
      target: { threadId: "thread", revision: 0 },
      item: prompt,
    });
    state = transitionSession(state, { type: "turn.started", threadId: "thread", turnId: "first" });
    state = transitionSession(state, { type: "turn.completed", turnId: "first", outcome: "completed", turnItems: [] });
    const late = transitionSession(state, {
      type: "turn.start-acknowledged",
      target: { threadId: "thread", revision: state.context.panelTargetRevision },
      turnId: "first",
      anchorItemId: prompt.id,
    });
    expect(late).toBe(state);

    const server = userDialogueFixture("server-user", prompt.text, { turnId: "second" });
    state = transitionSession(state, { type: "turn.started", threadId: "thread", turnId: "second" });
    state = transitionSession(state, { type: "turn.completed", turnId: "second", outcome: "completed", turnItems: [server] });
    expect(sessionStreamItems(state)).toEqual([{ ...prompt, turnId: "first" }, server]);
  });

  it("marks the service tier returned by activation as known", () => {
    const state = transitionSession(
      sessionFixture(),
      resumedThreadFixture("thread", { model: "gpt-5.1", reasoningEffort: "high", approvalsReviewer: "user" }),
    );

    expect(state.context.runtime.active.serviceTier).toBeNull();
    expect(state.context.runtime.active.serviceTierKnown).toBe(true);
  });

  it("keeps panel-local thread, request, and composer state isolated across stores", () => {
    const panelA = createChatSessionActor();
    const panelB = createChatSessionActor();

    panelA.send(resumedThreadFixture("thread-a"));
    panelA.send({ type: "composer.draft-set", draft: "panel A draft" });
    panelA.send({ type: "request.user-input-queued", input: userInput(1) });
    panelA.send({
      type: "request.user-input-draft-set",
      requestId: 1,
      questionId: "note",
      autoResolutionAtMs: null,
      value: "panel A answer",
    });

    panelB.send(resumedThreadFixture("thread-b"));
    panelB.send({ type: "composer.draft-set", draft: "panel B draft" });
    panelB.send({ type: "request.user-input-queued", input: userInput(2) });
    panelB.send({
      type: "request.user-input-draft-set",
      requestId: 2,
      questionId: "note",
      autoResolutionAtMs: null,
      value: "panel B answer",
    });

    panelA.send({ type: "request.resolved", requestId: 1 });
    panelA.send({ type: "active-thread.cleared" });

    expect(panelA.getSnapshot().matches("empty")).toBe(true);
    expect(panelA.getSnapshot().context).toMatchObject({
      composer: { draft: "" },
      requests: { pendingUserInputs: [] },
    });

    expect(panelB.getSnapshot().matches("active")).toBe(true);
    expect(panelB.getSnapshot().context.panel).toMatchObject({ thread: { id: "thread-b" } });
    expect(panelB.getSnapshot().context).toMatchObject({
      composer: { draft: "panel B draft" },
      requests: { pendingUserInputs: [expect.objectContaining({ requestId: 2 })] },
    });
    expect(panelB.getSnapshot().context.requests.pendingUserInputs[0]?.params.questions[0]?.draft).toBe("panel B answer");
  });
});

function dialogueItem(id: string): ThreadStreamItem {
  return assistantDialogueFixture(id, id);
}

function withPending(snapshot: ChatSessionSnapshot, id: string, phase: "cancellable" | "committed") {
  const pending = transitionSession(snapshot, { type: "web-submission.pending", submission: pendingWebSubmission(id) });
  return phase === "committed" ? transitionSession(pending, { type: "web-submission.committed", submissionId: id }) : pending;
}
function pendingWebSubmission(id: string) {
  const item = pendingWebSubmissionItem(id, "https://example.com", "summarize");
  if (!item) throw new Error("Expected pending web submission");
  return {
    id,
    item,
    targetThreadId: null,
  };
}

function threadScopedResidue(options: { threadId?: string; turnId?: string; draft?: string; itemId?: string } = {}): ChatSessionSnapshot {
  const threadId = options.threadId ?? "thread";
  const turnId = options.turnId ?? "turn";
  let state = sessionFixture({
    activeThread: { id: threadId },
    activeTurn: { turnId: turnId },
    runtime: {
      active: { collaborationMode: "plan" },
      pending: { collaborationMode: setCollaborationModeIntent("plan") },
    },
    threadStream: {
      historyCursor: "cursor",
      historyRequest: Symbol(),
      turnDiffs: new Map([[turnId, "@@"]]),
    },
    requests: {
      approvals: [approval(1)],
      pendingUserInputs: [userInput(2)],
    },
    composer: {
      draft: options.draft ?? "previous draft",
      suggestSelected: 1,
      suggestions: [suggestion("/plan")],
      suggestionsDismissedSignature: "dismissed",
    },
    ui: {
      disclosures: {
        approvalDetails: new Set([approvalDetailsDisclosureId(1)]),
        textDetails: new Set(["previous:details"]),
      },
      forkMenuItemId: "previous",
      goalEditor: { threadId, objectiveDraft: "draft", tokenBudgetDraft: null },
    },
  });
  state = withStableItems(state, [dialogueItem(options.itemId ?? "previous-message")]);
  return state;
}

function expectThreadScopeReset(state: ChatSessionSnapshot, options: { items: readonly ThreadStreamItem[] }): void {
  expect(state.context.activeTurn.turnId).toBeNull();
  expect(sessionStreamItems(state)).toEqual(options.items);
  expect(state.context.threadStream.turnDiffs.size).toBe(0);
  expect(state.context.threadStream.historyCursor).toBeNull();
  expect(state.context.threadStream.historyRequest !== null).toBe(false);
  expect(state.context.requests.approvals).toEqual([]);
  expect(state.context.requests.pendingUserInputs).toEqual([]);
  expect(state.context.composer.draft).toBe("");
  expect(state.context.composer.suggestSelected).toBe(0);
  expect(state.context.composer.suggestions).toEqual([]);
  expect(state.context.composer.suggestionsDismissedSignature).toBeNull();
  expect(uiDisclosureCount(state)).toBe(0);
  expect(state.context.ui.forkMenuItemId).toBeNull();
  expect(state.context.ui.goalEditor).toBeNull();
}

function suggestion(display: string): ChatSessionSnapshot["context"]["composer"]["suggestions"][number] {
  return { display, detail: "Plan mode", replacement: display, start: 0, appendSpaceOnInsert: true };
}

function approval(requestId: number): ChatSessionSnapshot["context"]["requests"]["approvals"][number] {
  return {
    requestId,
    threadId: "thread",
    kind: "fileChange",
    turnId: "turn",
    title: "File change approval",
    summary: "Need access",
    resultSummary: "Need access",
    details: [],
    actionOptions: null,
  };
}

function userInput(requestId: number): ChatSessionSnapshot["context"]["requests"]["pendingUserInputs"][number] {
  return {
    requestId,
    autoResolutionAtMs: null,
    params: {
      turnId: "turn",
      isBlocking: true,
      questions: [{ id: "note", header: "Note", question: "What now?", isOther: false, isSecret: false, options: null }],
    },
  };
}

function uiDisclosureCount(state: ChatSessionSnapshot): number {
  return Object.values(state.context.ui.disclosures).reduce((count, bucket) => count + bucket.size, 0);
}

function userItem(id: string) {
  return localUserDialogueItemFromInput({ id, text: id, codexInput: [{ type: "text", text: id }] });
}

function sendAndRead(session: ChatSessionActor, event: ChatSessionEvent): ChatSessionSnapshot {
  session.send(event);
  return session.getSnapshot();
}
