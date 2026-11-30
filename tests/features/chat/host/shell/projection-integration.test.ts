// @vitest-environment jsdom

import { h } from "preact";
import { describe, expect, it, vi } from "vitest";
import { codexTextInput } from "../../../../../src/domain/input/input";
import type { ThreadGoal } from "../../../../../src/domain/threads/goal";
import type { Thread } from "../../../../../src/domain/threads/model";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ChatSessionSnapshot } from "../../../../../src/features/chat/application/state/model";
import { threadStreamActiveState } from "../../../../../src/features/chat/application/state/thread-stream";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import { createGoalCommands } from "../../../../../src/features/chat/application/threads/goal-commands";
import { setCollaborationModeIntent } from "../../../../../src/features/chat/domain/runtime/intent";
import type { ChatPanelComposerRuntimeActions } from "../../../../../src/features/chat/host/composer/view-projection";
import {
  type ChatPanelComposerSharedValues,
  projectChatPanelComposer,
  selectChatPanelComposer,
} from "../../../../../src/features/chat/host/composer/view-projection";
import {
  type ChatPanelGoalDependencies,
  projectChatPanelGoal,
  selectChatPanelGoal,
} from "../../../../../src/features/chat/host/goal/view-projection";
import {
  projectHistoryDuringTurn,
  projectThreadStreamBlocks,
  selectChatPanelThreadStream,
} from "../../../../../src/features/chat/host/thread-stream/view-projection";
import {
  type ChatPanelToolbarDependencies,
  type ChatPanelToolbarSharedValues,
  projectChatPanelToolbar,
  selectChatPanelToolbar,
} from "../../../../../src/features/chat/host/toolbar/view-projection";
import { GoalPanel } from "../../../../../src/features/chat/ui/goal/goal";
import { textNode } from "../../../../../src/features/chat/ui/thread-stream/text.dom";
import { Toolbar, type ToolbarActions } from "../../../../../src/features/chat/ui/toolbar/toolbar";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";
import { changeInputValue, installObsidianDomShims } from "../../../../support/dom";
import { modelMetadataFixture } from "../../../../support/model-metadata";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { runtimeConfigFromAppServerFixture } from "../../../../support/runtime-config";
import { threadGoalFixture } from "../../../../support/thread-goal";
import { assistantDialogueFixture, planDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { chatComposerSharedValuesFixture, chatToolbarSharedValuesFixture } from "../../support/shared-display-values";
import { sessionFixture, transitionSession, withSessionPatch } from "../../support/state";
import { withStableItems } from "../../support/thread-stream";
import { projectThreadStream, threadStreamDependenciesFixture } from "../../support/thread-stream-dependencies";
import { toolbarActionsFixture } from "../../support/toolbar-actions";

installObsidianDomShims();

const emptyComposerShared = chatComposerSharedValuesFixture();
const emptyToolbarShared = chatToolbarSharedValuesFixture();
const EXPECTED_EMPTY_CONTEXT_CELLS = [
  { text: "⣀", placeholder: true },
  { text: "⣀", placeholder: true },
  { text: "⣀", placeholder: true },
  { text: "⣀", placeholder: true },
];

describe("chat panel projection integration", () => {
  it("reuses completed blocks across deltas and rebuilds actions when the turn settles", () => {
    const stableItems = [assistantDialogueFixture("old", "Previous answer", { turnId: "previous" })];
    const base = selectChatPanelThreadStream(withStableItems(sessionFixture({ activeThread: { id: "thread" } }), stableItems));
    const dependencies = threadStreamDependenciesFixture();
    const history = projectHistoryDuringTurn(stableItems, "current", true, dependencies.vaultPath, base.threadStream.turnDiffs);
    expect(history).toHaveLength(1);
    for (const text of ["x", "xy"]) {
      const tail = assistantDialogueFixture("live", text, { turnId: "current", dialogueState: "streaming" });
      const model = {
        ...base,
        activeTurn: { ...base.activeTurn, turnId: "current" },
        turnBusy: true,
        threadStream: { ...base.threadStream, ...threadStreamActiveState("current", [tail]) },
      };
      const blocks = projectThreadStreamBlocks(model, dependencies, null, history);
      expect(blocks).toEqual(projectThreadStreamBlocks(model, dependencies, null));
      expect(blocks[0]).toBe(history?.[0]);
    }
    expect(projectHistoryDuringTurn(stableItems, "current", false, dependencies.vaultPath, base.threadStream.turnDiffs)).toBeUndefined();
    expect(projectHistoryDuringTurn(stableItems, "previous", true, dependencies.vaultPath, base.threadStream.turnDiffs)).toBeUndefined();
  });

  it("routes the rendered Implement plan action through the host projection", () => {
    let state = sessionFixture({ activeThread: { id: "thread-plan" } });
    state = withSessionPatch(state, { runtime: { pending: { collaborationMode: setCollaborationModeIntent("plan") } } });
    state = withStableItems(state, [planDialogueFixture("plan-item", "# Plan", { turnId: "plan-turn" })]);
    const dependencies = threadStreamDependenciesFixture();
    const projection = projectThreadStream(state, dependencies);
    const block = projection.blocks.find((item) => item.kind === "text");
    if (block?.kind !== "text") throw new Error("Expected a rendered plan");
    const parent = document.createElement("div");
    renderUiRoot(parent, textNode(block.view, projection.context));
    clickLabeledButton(parent, "Implement plan");
    expect(dependencies.actions.implementPlan).toHaveBeenCalledExactlyOnceWith("plan-item");
    unmountUiRoot(parent);
  });
  it("keeps the optimistic prompt visible before acknowledgement and through turn completion", () => {
    const { store, prompt, blocks } = optimisticThreadStream();

    expect(blocks()).toMatchObject([{ kind: "text", key: "item:local-user-1", view: { body: "Start this work" } }]);

    store.send({
      type: "turn.start-acknowledged",
      target: { threadId: "thread", revision: store.getSnapshot().context.panelTargetRevision },
      turnId: "turn",
      anchorItemId: prompt.id,
    });
    expect(blocks()).toMatchObject([{ kind: "text", key: "item:local-user-1", view: { body: "Start this work" } }]);
    store.send({
      type: "turn.completed",
      turnId: "turn",
      outcome: "completed",
      turnItems: [{ ...prompt, turnId: "turn" }, assistantDialogueFixture("assistant", "Finished", { turnId: "turn" })],
    });
    expect(blocks()).toMatchObject([
      { kind: "text", key: "item:local-user-1", view: { body: "Start this work" } },
      { kind: "text", key: "item:assistant", view: { body: "Finished" } },
    ]);
  });

  it("removes the optimistic prompt when turn start fails", () => {
    const { store, prompt, blocks } = optimisticThreadStream();

    expect(blocks()).toMatchObject([{ kind: "text", key: "item:local-user-1", view: { body: "Start this work" } }]);
    store.send({
      type: "turn.start-failed",
      target: { threadId: "thread", revision: store.getSnapshot().context.panelTargetRevision },
      anchorItemId: prompt.id,
    });
    expect(blocks()).toEqual([{ kind: "empty", key: "empty" }]);
  });

  it("selects the visible replacement row and disables archive only for the actual busy targets", () => {
    const state = withSessionPatch(sessionFixture({ activeThread: { id: "replacement" } }), {
      activeTurn: { turnId: "turn" },
      ui: { toolbarPanel: "history" },
    });
    const shared = chatToolbarSharedValuesFixture({
      activeThreads: { ...emptyToolbarShared.activeThreads, threads: [threadFixture("source", "Source"), threadFixture("other", "Other")] },
    });
    const parent = renderToolbar(
      state,
      shared,
      toolbarSurfaceFixture({ visibleThreadId: () => "source" }),
      undefined,
      new Set(["replacement", "other"]),
    );

    expect(parent.querySelector(".codex-panel__thread-row--selected")?.textContent).toContain("Source");
    const archive = [...parent.querySelectorAll<HTMLButtonElement>('[aria-label="Archive thread"]')];
    const rename = [...parent.querySelectorAll<HTMLButtonElement>('[aria-label="Rename thread"]')];
    expect(archive.map((button) => button.disabled)).toEqual([false, true]);
    expect(rename.map((button) => button.disabled)).toEqual([false, false]);
    unmountUiRoot(parent);
  });

  it("disables compact context without an active thread", () => {
    const state = sessionFixture({ ui: { toolbarPanel: "chat-actions" } });
    const actions = toolbarActionsFixture();
    const parent = renderToolbar(state, emptyToolbarShared, toolbarSurfaceFixture(), actions);

    const compact = [...parent.querySelectorAll<HTMLElement>(".codex-panel__chat-actions-panel-item")].find(
      (item) => item.textContent === "Compact context",
    );
    expect(compact?.classList.contains("is-disabled")).toBe(true);
    compact?.click();
    expect(actions.chat.compactContext).not.toHaveBeenCalled();
    unmountUiRoot(parent);
  });

  it("disables other rename actions while a rename save is pending", () => {
    let state = sessionFixture({ activeThread: { id: "thread" } });
    const shared = chatToolbarSharedValuesFixture({
      activeThreads: { ...emptyToolbarShared.activeThreads, threads: [threadFixture("thread", "Thread"), threadFixture("other", "Other")] },
    });
    state = withSessionPatch(state, {
      ui: {
        toolbarPanel: "history",
      },
    });
    const parent = renderToolbar(state, shared, toolbarSurfaceFixture(), toolbarActionsFixture(), new Set(), {
      kind: "saving",
      threadId: "thread",
      draft: "Thread",
      autoName: { kind: "unavailable" },
    });

    const renameButtons = [...parent.querySelectorAll<HTMLButtonElement>('[aria-label="Rename thread"]')];
    expect(renameButtons).toHaveLength(1);
    expect(renameButtons[0]?.disabled).toBe(true);
    unmountUiRoot(parent);
  });

  it("disables subagent chat actions except starting a new chat", () => {
    const state = sessionFixture({
      activeThread: {
        id: "child",
        provenance: {
          kind: "subagent",
          parentThreadId: "parent",
        },
      },
      activeTurn: { turnId: "child-turn" },
      ui: { toolbarPanel: "chat-actions" },
    });
    const actions = toolbarActionsFixture();
    const parent = renderToolbar(state, emptyToolbarShared, toolbarSurfaceFixture(), actions);

    const items = [...parent.querySelectorAll<HTMLElement>(".codex-panel__chat-actions-panel-item")];
    expect(items.map((item) => [item.textContent, item.classList.contains("is-disabled")])).toEqual([
      ["Start new chat", false],
      ["Start side chat", true],
      ["Compact context", true],
      ["Set goal...", true],
    ]);
    unmountUiRoot(parent);
  });

  it("routes draft fork and rollback actions to the source without claiming an active thread", () => {
    const initial = sessionFixture();
    const state = transitionSession(initial, {
      type: "panel.fork-draft-applied",
      preparation: {
        draft: {
          kind: "persistent",
          sourceThreadId: "source",
          boundary: { kind: "through-turn", turnId: "turn" },
        },
        runtime: initial.context.runtime,
        display: {
          items: [
            userDialogueFixture("user", "Question", { turnId: "turn" }),
            {
              id: "assistant",
              kind: "dialogue",
              dialogueKind: "assistantResponse",
              role: "assistant",
              text: "Answer",
              dialogueState: "completed",
              turnId: "turn",
            },
          ],
          turnDiffs: new Map(),
        },
      },
    });
    const dependencies = threadStreamDependenciesFixture();
    const projection = projectThreadStream(state, dependencies);
    expect(projection.context.activeThreadId).toBeNull();
    const targets = projection.blocks.flatMap((block) => (block.kind === "text" ? [block.view.actionTargets] : []));
    expect(targets.some((target) => target.rollback)).toBe(true);
    const fork = targets.find((target) => target.fork)?.fork;
    expect(fork).toBeDefined();
    projection.context.onRollback();
    if (fork) projection.context.onFork(fork, true);
    expect(dependencies.actions.rollbackThread).toHaveBeenCalledWith("source");
    expect(dependencies.actions.forkThreadFromTurn).toHaveBeenCalledWith("source", "turn", true);
  });

  it("does not project rollback actions for side chats", () => {
    let state = sessionFixture({
      activeThread: {
        id: "side-thread",
        lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: "Source" },
      },
    });
    state = withStableItems(state, [
      userDialogueFixture("user", "Question", { turnId: "turn" }),
      {
        id: "assistant",
        kind: "dialogue",
        dialogueKind: "assistantResponse",
        dialogueState: "completed",
        role: "assistant",
        text: "Answer",
        turnId: "turn",
      },
    ]);

    const projection = projectThreadStream(state, threadStreamDependenciesFixture());
    const textBlocks = projection.blocks.filter((block) => block.kind === "text");
    expect(textBlocks.map((block) => ({ body: block.view.body, rollback: block.view.actionTargets.rollback }))).toEqual([
      { body: "Question", rollback: undefined },
      { body: "Answer", rollback: undefined },
    ]);
  });

  it("projects the latest direct subagent activity into the live agent summary", () => {
    let state = sessionFixture({ activeThread: { id: "parent" } });
    state = transitionSession(state, {
      type: "turn.started",
      threadId: "parent",
      turnId: "parent-turn",
    });
    state = transitionSession(state, {
      type: "thread-stream.item-added",
      item: {
        id: "agent",
        kind: "agent",
        role: "tool",
        coordinationUpdate: "snapshot",
        turnId: "parent-turn",
        action: "wait",
        status: "inProgress",
        senderThreadId: "parent",
        targets: [{ threadId: "child" }],
        prompt: null,
        model: null,
        reasoningEffort: null,
        agents: [{ threadId: "child", status: "running", executionState: "running", message: null }],
        executionState: "running",
      },
    });
    state = transitionSession(state, {
      type: "subagent-activity.tracked",
      threadId: "child",
      parentTurnId: "parent-turn",
    });
    state = transitionSession(state, {
      type: "subagent-activity.runtime-fact",
      threadId: "child",
      fact: {
        type: "thread-stream.item-text-appended",
        turnId: "child-turn",
        itemId: "reasoning",
        label: "reasoning",
        delta: "Inspecting notification routing",
        kind: "reasoning",
        source: "summary",
      },
    });

    const projection = projectThreadStream(state, threadStreamDependenciesFixture());
    const summary = projection.blocks.find((block) => block.kind === "liveAgentSummary");

    expect(summary).toMatchObject({
      kind: "liveAgentSummary",
      view: {
        summary: "Agents 1 running",
        rows: [{ threadId: "child", status: "Inspecting notification routing" }],
      },
    });
  });

  it("keeps side-chat settings and compact available while disabling saved goals", () => {
    const state = sessionFixture({
      activeThread: {
        id: "side",
        lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: "Source" },
      },
      ui: { toolbarPanel: "chat-actions" },
    });
    const parent = renderToolbar(state, emptyToolbarShared);

    const items = [...parent.querySelectorAll<HTMLElement>(".codex-panel__chat-actions-panel-item")];
    expect(items.map((item) => [item.textContent, item.classList.contains("is-disabled")])).toEqual([
      ["Start new chat", false],
      ["Start side chat", true],
      ["Compact context", false],
      ["Set goal...", true],
    ]);
    const composer = selectChatPanelComposer(state, emptyComposerShared);
    expect(composer.inputReadOnly).toBe(false);
    expect(composer.runtimeSettingsDisabled).toBe(false);
    unmountUiRoot(parent);
  });

  it("keeps Set goal enabled while a restored thread still needs hydration", () => {
    const store = createChatSessionActor();
    store.send({ type: "panel.restored-thread-applied", threadId: "restored", fallbackTitle: "Restored" });
    store.send({ type: "ui.panel-set", panel: "chat-actions" });
    const restored = store.getSnapshot();
    const parent = renderToolbar(restored, emptyToolbarShared);

    const goalAction = [...parent.querySelectorAll<HTMLElement>(".codex-panel__chat-actions-panel-item")].find(
      (item) => item.textContent === "Set goal...",
    );
    expect(goalAction?.classList.contains("is-disabled")).toBe(false);
    expect(selectChatPanelGoal(restored).readOnly).toBe(true);
    unmountUiRoot(parent);
  });

  it("renders new thread permission baseline in the status panel before a thread is active", () => {
    let state = sessionFixture({ ui: { toolbarPanel: "status-panel" } });
    const shared = chatToolbarSharedValuesFixture({
      runtimeConfig: runtimeConfigFromAppServerFixture({
        default_permissions: ":workspace",
        approval_policy: "on-request",
        approvals_reviewer: "user",
      }),
    });
    state = withSessionPatch(state, {
      runtime: {
        pending: {
          approvalsReviewer: { kind: "set", value: "auto_review" },
          permissionProfile: { kind: "unchanged" },
        },
      },
    });

    const parent = renderToolbar(state, shared);

    expect(parent.textContent).toContain("Permissions & Approvals");
    expect(parent.textContent).toContain("Permissions");
    expect(parent.textContent).toContain("Approvals");
    expect(parent.textContent).toContain(":workspace");
    expect(parent.textContent).toContain("on-request");
    expect(parent.textContent).toContain("off");
    expect(parent.textContent).not.toContain("auto_review");
    expect(parent.textContent).not.toContain("user -> auto_review");
    unmountUiRoot(parent);
  });

  it("projects usage-limit reset labels from the supplied current time", () => {
    const state = sessionFixture();
    const shared = chatToolbarSharedValuesFixture({
      rateLimit: {
        limitId: "codex",
        limitName: "Codex",
        primary: { usedPercent: 72.4, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: null,
        individualLimit: null,
        rateLimitReachedType: null,
      },
    });

    const projection = projectChatPanelToolbar(
      selectChatPanelToolbar(state, shared, { kind: "idle" }),
      toolbarSurfaceFixture(),
      1_799_991_600_000,
      new Set(),
    );

    expect(projection.rateLimit?.rows).toEqual([expect.objectContaining({ label: "5h", value: "72%", resetLabel: "reset in 2h 20m" })]);
    const later = projectChatPanelToolbar(
      selectChatPanelToolbar(state, shared, { kind: "idle" }),
      toolbarSurfaceFixture(),
      1_799_995_200_000,
      new Set(),
    );
    expect(later.rateLimit?.rows).toEqual([expect.objectContaining({ resetLabel: "reset in 1h 20m" })]);
  });

  it("builds composer meta from context and runtime state", () => {
    let state = sessionFixture({ activeThread: { id: "thread-1" } });
    state = withSessionPatch(state, { runtime: { pending: { collaborationMode: setCollaborationModeIntent("plan") } } });
    const shared = chatComposerSharedValuesFixture({
      runtimeConfig: runtimeConfigFromAppServerFixture({
        model: "gpt-5.5",
        model_reasoning_effort: "minimal",
        approvals_reviewer: "auto_review",
        service_tier: "fast",
      }),
      models: [modelFixture("gpt-5.5", "fast")],
    });
    state = withSessionPatch(state, {
      activeThread: {
        tokenUsage: {
          last: { inputTokens: 42, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0, totalTokens: 44 },
          total: { inputTokens: 40, cachedInputTokens: 0, outputTokens: 2, reasoningOutputTokens: 0, totalTokens: 42 },
          modelContextWindow: 100,
        },
      },
    });

    expect(composerProjectionFromState(composerProjectionActionsFixture(), state, shared).meta).toMatchObject({
      fatal: null,
      context: {
        cells: [
          { text: "⣿", placeholder: false },
          { text: "⣶", placeholder: false },
          { text: "⣀", placeholder: true },
          { text: "⣀", placeholder: true },
        ],
        percent: "42%",
      },
      statusSummary: "Context 42%, plan on, auto-review on, fast on, model gpt-5.5, reasoning effort min",
      model: "gpt-5.5",
      effort: "min",
      planActive: true,
      autoReviewActive: true,
      fastAvailable: true,
      fastActive: true,
    });
  });

  it("uses a neutral composer context indicator when usage is unavailable", () => {
    let state = sessionFixture({ activeThread: { id: "thread-1" } });
    state = withStableItems(state, [assistantDialogueFixture("item", "Existing turn", { turnId: "turn-1" })]);
    const shared = chatComposerSharedValuesFixture({ runtimeConfig: runtimeConfigFromAppServerFixture({ model: "gpt-5.5" }) });

    expect(composerProjectionFromState(composerProjectionActionsFixture(), state, shared).meta).toMatchObject({
      fatal: null,
      context: {
        cells: EXPECTED_EMPTY_CONTEXT_CELLS,
        percent: "--%",
      },
      statusSummary: "Context unavailable, plan off, auto-review off, fast off, model gpt-5.5, reasoning effort default",
      model: "gpt-5.5",
      effort: null,
    });
  });

  it("shows zero percent composer context before a thread starts", () => {
    expect(composerProjectionFromState(composerProjectionActionsFixture(), sessionFixture(), emptyComposerShared).meta).toMatchObject({
      fatal: null,
      context: {
        cells: EXPECTED_EMPTY_CONTEXT_CELLS,
        percent: " 0%",
      },
      statusSummary: "Context 0%, plan off, auto-review off, fast off, model default, reasoning effort default",
    });
  });

  it("projects reported zero context usage as placeholder cells and 0%", () => {
    let state = sessionFixture({ activeThread: { id: "thread-1" } });
    state = withSessionPatch(state, {
      activeThread: {
        tokenUsage: {
          last: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 },
          total: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 },
          modelContextWindow: 100,
        },
      },
    });

    expect(composerProjectionFromState(composerProjectionActionsFixture(), state, emptyComposerShared).meta).toMatchObject({
      context: {
        cells: EXPECTED_EMPTY_CONTEXT_CELLS,
        percent: " 0%",
      },
      statusSummary: "Context 0%, plan off, auto-review off, fast off, model default, reasoning effort default",
    });
  });

  it("replaces composer meta with fatal connection state", () => {
    const state = sessionFixture({ connection: { phase: { kind: "failed", message: "Connection failed." } } });

    expect(composerProjectionFromState(composerProjectionActionsFixture(), state, emptyComposerShared).meta).toMatchObject({
      fatal: "Codex app-server disconnected",
      context: {
        cells: EXPECTED_EMPTY_CONTEXT_CELLS,
        percent: "--%",
      },
      statusSummary: "Codex app-server disconnected",
      model: "",
      effort: null,
      planActive: false,
      autoReviewActive: false,
    });
  });

  it("builds runtime composer choices from a shared resource snapshot", () => {
    const state = sessionFixture();
    const shared = chatComposerSharedValuesFixture({
      runtimeConfig: runtimeConfigFromAppServerFixture({ model: "gpt-5.5", model_reasoning_effort: "high" }),
      models: [modelFixture("gpt-5.5"), modelFixture("gpt-5-mini")],
    });
    const selectedModels: string[] = [];
    const selectedEfforts: string[] = [];

    const choices = composerProjectionFromState(
      composerProjectionActionsFixture({
        requestModel: async (model) => {
          selectedModels.push(model);
        },
        requestReasoningEffort: async (effort) => {
          selectedEfforts.push(effort);
        },
      }),
      state,
      shared,
    ).meta;

    const modelChoices = choices.modelChoices ?? [];
    const effortChoices = choices.effortChoices ?? [];

    expect(modelChoices).toMatchObject([{ label: "gpt-5-mini" }, { label: "gpt-5.5" }]);
    expect(effortChoices).toMatchObject([{ label: "high" }]);

    modelChoices[0]?.onClick();
    effortChoices[0]?.onClick();
    expect(selectedModels).toEqual(["gpt-5-mini"]);
    expect(selectedEfforts).toEqual(["high"]);
  });

  it("routes goal status actions to the rendered goal thread", () => {
    const state = sessionFixture({ activeThread: { id: "thread-current" } });
    const statuses: [string, string][] = [];
    const clears: string[] = [];
    const edits: [string | null, string | null, number | null][] = [];
    const surface = {
      sendShortcut: () => "enter",
      actions: {
        saveObjective: async () => true,
        setStatus: async (threadId, status) => {
          statuses.push([threadId, status]);
        },
        clear: async (threadId) => {
          clears.push(threadId);
        },
        startEditing: (threadId, objective, tokenBudget) => {
          edits.push([threadId, objective, tokenBudget]);
        },
        updateObjectiveDraft: () => undefined,
        setObjectiveExpanded: () => undefined,
        closeEditor: () => undefined,
      },
    } satisfies ChatPanelGoalDependencies;

    const parent = renderGoal(state, { ...goalFixture("thread-rendered"), tokenBudget: 250 }, surface);
    clickLabeledButton(parent, "Edit goal");
    clickLabeledButton(parent, "Pause goal");
    clickLabeledButton(parent, "Clear goal");

    const resumeParent = renderGoal(state, { ...goalFixture("thread-rendered"), status: "paused" }, surface);
    clickLabeledButton(resumeParent, "Resume goal");

    expect(statuses).toEqual([
      ["thread-rendered", "paused"],
      ["thread-rendered", "active"],
    ]);
    expect(clears).toEqual(["thread-rendered"]);
    expect(edits).toEqual([["thread-rendered", "Ship it", 250]]);
    unmountUiRoot(parent);
    unmountUiRoot(resumeParent);
  });

  it("renders persistent subagent goals without mutation controls", () => {
    const state = sessionFixture({
      activeThread: {
        id: "child",
        provenance: {
          kind: "subagent",
          parentThreadId: "parent",
        },
      },
    });

    const parent = renderGoal(state, goalFixture("child"), goalSurfaceFixture());

    expect(parent.querySelector('[aria-label="Edit goal"]')).toBeNull();
    expect(parent.querySelector('[aria-label="Pause goal"]')).toBeNull();
    expect(parent.querySelector('[aria-label="Clear goal"]')).toBeNull();
    unmountUiRoot(parent);
  });

  it.each([false, true])("derives normal and side-chat placeholders without conversation titles (side chat=%s)", (sideChat) => {
    const state = sessionFixture({
      activeThread: {
        id: "thread",
        ...(sideChat ? { lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: null } } : {}),
      },
    });
    expect(composerProjectionFromState(composerProjectionActionsFixture(), state, emptyComposerShared).placeholder).toBe(
      sideChat ? "Ask in side chat..." : "Ask Codex...",
    );
  });

  it("projects direct-input capability independently of conversation placeholders", () => {
    let activeState = sessionFixture({ activeThread: { id: "thread" } });
    const shared = emptyComposerShared;
    activeState = withSessionPatch(activeState, { activeThread: { canAcceptDirectInput: false } });
    expect(selectChatPanelComposer(activeState, shared).inputReadOnly).toBe(true);
    expect(composerProjectionFromState(composerProjectionActionsFixture(), activeState, shared).placeholder).toBe(
      "This thread cannot accept messages.",
    );
    const writableSubagentState = sessionFixture({
      activeThread: {
        id: "child",
        canAcceptDirectInput: true,
        provenance: {
          kind: "subagent",
          parentThreadId: "parent",
        },
      },
    });
    expect(selectChatPanelComposer(writableSubagentState, shared).inputReadOnly).toBe(false);
    expect(composerProjectionFromState(composerProjectionActionsFixture(), writableSubagentState, shared).placeholder).toBe("Ask Codex...");
  });

  it("edits and saves a goal through its real owner without inheriting a refreshed budget", async () => {
    const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread-1" } }));
    let currentGoal = goalFixture("thread-1");
    const setThreadGoal = vi.fn(async () => ({ kind: "completed" as const, value: undefined }));
    const commands = createGoalCommands({
      sessionActor,
      effects: { setThreadGoal, clearThreadGoal: vi.fn() },
      goalQueries: { snapshot: () => currentGoal },
      ensureConnected: async () => true,
      ensureRestoredThreadLoaded: async () => true,
      startThread: vi.fn(),
      addSystemMessage: vi.fn(),
    });
    let shortcut: "enter" | "mod-enter" = "enter";
    const dependencies: ChatPanelGoalDependencies = { sendShortcut: () => shortcut, actions: commands };
    const parent = document.body.appendChild(document.createElement("div"));
    const render = () =>
      renderUiRoot(parent, h(GoalPanel, projectChatPanelGoal(selectChatPanelGoal(sessionActor.getSnapshot(), currentGoal), dependencies)));
    try {
      render();
      clickLabeledButton(parent, "Edit goal");
      currentGoal = { ...currentGoal, tokenBudget: 1234 };
      render();
      const textarea = parent.querySelector<HTMLTextAreaElement>("textarea");
      if (!textarea) throw new Error("Expected goal editor");
      expect(document.activeElement).toBe(textarea);
      expect(textarea.value).toBe("Ship it");
      changeInputValue(textarea, "Draft goal");
      render();
      expect(parent.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Draft goal");
      shortcut = "mod-enter";
      const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      textarea.dispatchEvent(enter);
      expect(enter.defaultPrevented).toBe(false);
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
      await vi.waitFor(() => expect(sessionActor.getSnapshot().context.ui.goalEditor).toBeNull());
      expect(setThreadGoal).toHaveBeenCalledExactlyOnceWith("thread-1", { objective: "Draft goal", status: "active", tokenBudget: null });
      render();
      expect(parent.querySelector("textarea")).toBeNull();

      clickLabeledButton(parent, "Edit goal");
      render();
      const reopened = parent.querySelector<HTMLTextAreaElement>("textarea");
      if (!reopened) throw new Error("Expected reopened goal editor");
      changeInputValue(reopened, "Discard this draft");
      render();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      render();
      expect(parent.querySelector("textarea")).toBeNull();
      expect(parent.textContent).toContain("Ship it");
      expect(setThreadGoal).toHaveBeenCalledOnce();
    } finally {
      unmountUiRoot(parent);
      parent.remove();
    }
  });
});

function optimisticThreadStream() {
  const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
  const prompt = localUserDialogueItemFromInput({
    id: "local-user-1",
    text: "Start this work",
    codexInput: codexTextInput("Start this work"),
  });
  const dependencies = threadStreamDependenciesFixture();
  store.send({ type: "turn.optimistic-started", target: { threadId: "thread", revision: 0 }, item: prompt });
  return {
    store,
    prompt,
    blocks: () => projectThreadStream(store.getSnapshot(), dependencies).blocks,
  };
}

function renderGoal(state: ChatSessionSnapshot, goal: ThreadGoal | null, dependencies: ChatPanelGoalDependencies): HTMLElement {
  const parent = document.createElement("div");
  renderUiRoot(parent, h(GoalPanel, projectChatPanelGoal(selectChatPanelGoal(state, goal), dependencies)));
  return parent;
}

function composerProjectionFromState(
  actions: ChatPanelComposerRuntimeActions,
  state: ChatSessionSnapshot,
  shared: ChatPanelComposerSharedValues,
) {
  return projectChatPanelComposer(selectChatPanelComposer(state, shared), actions);
}

function clickLabeledButton(parent: HTMLElement, label: string): void {
  const button = Array.from(parent.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.getAttribute("aria-label") === label);
  if (!button) throw new Error(`Expected button: ${label}`);
  button.click();
}

function toolbarSurfaceFixture(
  overrides: { archiveExportEnabled?: boolean; visibleThreadId?: ChatPanelToolbarDependencies["visibleThreadId"] } = {},
) {
  return {
    connection: {
      connected: () => true,
    },
    visibleThreadId: overrides.visibleThreadId ?? ((_threads: readonly Thread[], threadId: string | null) => threadId),
    appServerContext: { vaultPath: "/vault", codexPath: "codex" },
    archiveExportEnabled: () => overrides.archiveExportEnabled ?? false,
  };
}

function goalSurfaceFixture(): ChatPanelGoalDependencies {
  return {
    sendShortcut: () => "enter",
    actions: {
      saveObjective: async () => true,
      setStatus: async () => undefined,
      clear: async () => undefined,
      startEditing: () => undefined,
      updateObjectiveDraft: () => undefined,
      setObjectiveExpanded: () => undefined,
      closeEditor: () => undefined,
    },
  };
}

function composerProjectionActionsFixture(overrides: Partial<ChatPanelComposerRuntimeActions> = {}): ChatPanelComposerRuntimeActions {
  return {
    requestModel: async () => undefined,
    requestReasoningEffort: async () => undefined,
    ...overrides,
  };
}

function threadFixture(id: string, name: string | null): Thread {
  return panelThreadFixture({
    id,
    name,
  });
}

function modelFixture(model: string, fastTierId?: string) {
  return modelMetadataFixture(model, { serviceTiers: fastTierId ? [{ id: fastTierId, name: "Fast" }] : [] });
}

function goalFixture(threadId: string): ThreadGoal {
  return threadGoalFixture({ threadId, objective: "Ship it" });
}

function renderToolbar(
  state: ChatSessionSnapshot,
  shared: ChatPanelToolbarSharedValues,
  dependencies: ChatPanelToolbarDependencies = toolbarSurfaceFixture(),
  actions: ToolbarActions = toolbarActionsFixture(),
  archiveBlockedThreadIds: ReadonlySet<string> = new Set(),
  rename: Parameters<typeof selectChatPanelToolbar>[2] = { kind: "idle" },
): HTMLElement {
  const parent = document.createElement("div");
  const model = projectChatPanelToolbar(selectChatPanelToolbar(state, shared, rename), dependencies, 0, archiveBlockedThreadIds);
  renderUiRoot(parent, h(Toolbar, { model, actions }));
  return parent;
}
