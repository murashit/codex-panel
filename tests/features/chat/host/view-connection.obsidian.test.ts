// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import type { ServerNotification } from "../../../../src/app-server/connection/rpc-messages";
import { sideChatDraft } from "../../../../src/features/chat/application/threads/fork-draft";
import { initialChatRuntimeState } from "../../../../src/features/chat/domain/runtime/state";
import type { ThreadGoal } from "../../../../src/generated/app-server/v2/ThreadGoal";
import { notices } from "../../../mocks/obsidian";
import { appServerAgentMessageFixture, appServerTurnFixture } from "../../../support/app-server-records";
import { deferred, expectPending, waitForAsyncWork } from "../../../support/async";
import { changeInputValue, popoutWindow } from "../../../support/dom";
import { modelMetadataFixture } from "../../../support/model-metadata";
import { commandApprovalRequestFixture, userInputRequestFixture } from "../../../support/server-requests";
import { threadGoalFixture } from "../../../support/thread-goal";
import { assistantDialogueFixture } from "../support/dialogue";
import { transcriptFromItems } from "../support/transcript";
import {
  chatHost,
  chatView,
  chatViewForClient,
  chatViewRuntimeOwner,
  completedTurn,
  composerElement,
  connectedClient,
  connectionMockState,
  editToolbarGoal,
  expectMetadataRequestedOnce,
  expectRequestTimes,
  openedChatView,
  requestMethods,
  requiredButton,
  requiredTextArea,
  resumedThread,
  setupViewConnectionHarness,
  submitComposerByEnter,
  threadFixture,
} from "./view-connection-harness";

describe("CodexChatView connection lifecycle", () => {
  setupViewConnectionHarness();

  it("opens an empty composer and lets the reader reopen the original conversation with its history", async () => {
    const client = connectedClient({
      "thread/turns/list": vi.fn().mockResolvedValue({ data: [completedTurn("old-turn")], nextCursor: null }),
    });
    const view = await openedChatView(client);
    await view.surface.activateThread("thread-1");
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("hello"));
    view.surface.setComposerText("/clear");
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => {
      expect(view.containerEl.textContent).not.toContain("hello");
      expect(composerElement(view).value).toBe("");
    });
    expectRequestTimes(client, "thread/start", 0);
    expectRequestTimes(client, "thread/archive", 0);
    expectRequestTimes(client, "thread/delete", 0);
    await view.surface.activateThread("thread-1");
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("hello"));
  });

  it("reads older source pages in an unsent persistent fork without creating a new thread", async () => {
    const older = vi.fn().mockResolvedValue({
      data: [{ ...completedTurn("earlier"), items: [appServerAgentMessageFixture("older-note", "Earlier source message")] }],
      nextCursor: null,
    });
    const client = connectedClient({ "thread/turns/list": older });
    const view = await openedChatView(client);
    await view.surface.connect();
    await view.surface.applyForkDraft({
      runtime: initialChatRuntimeState(),
      draft: { kind: "persistent", sourceThreadId: "source", boundary: { kind: "through-turn", turnId: "boundary" } },
      display: {
        history: transcriptFromItems([assistantDialogueFixture("current-note", "Boundary message", { turnId: "boundary" })]),
        historyCursor: "before-boundary",
      },
    });
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Boundary message"));
    requiredButton(view.containerEl, ".codex-panel__history-bar button").click();
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Earlier source message"));
    expect(older.mock.calls.map(([params]) => params)).toEqual([
      expect.objectContaining({ threadId: "source", cursor: "before-boundary" }),
    ]);
    expect(view.containerEl.querySelector(".codex-panel__history-bar button")).toBeNull();
    expectRequestTimes(client, "thread/fork", 0);
  });

  it("returns keyboard focus to the composer after skipping an optional question", async () => {
    const view = await openedChatView(connectedClient());
    await view.surface.activateThread("thread-1", { focus: false });
    connectionMockState().onNotification?.({
      method: "turn/started",
      params: { threadId: "thread-1", turn: appServerTurnFixture({ id: "turn", status: "inProgress", items: [], itemsView: "full" }) },
    });
    const respond = vi.fn();
    connectionMockState().onServerRequest?.(
      userInputRequestFixture(71, {
        threadId: "thread-1",
        turnId: "turn",
        itemId: "question",
        isBlocking: false,
        questions: [{ id: "note", header: "Note", question: "Add any details?", isOther: false, isSecret: false, options: null }],
      }),
      { respond, reject: vi.fn() },
    );
    const skipButton = () => [...view.containerEl.querySelectorAll("button")].find((b) => b.textContent === "Skip");
    await waitForAsyncWork(() => expect(skipButton()).toBeDefined());
    const skip = skipButton();
    if (!skip) throw new Error("Missing Skip action");
    skip.focus();
    expect(document.activeElement).toBe(skip);
    skip.click();
    await waitForAsyncWork(() => expect(respond).toHaveBeenCalledExactlyOnceWith({ answers: {} }));
    expect(document.activeElement).toBe(composerElement(view));
  });

  it("applies reviewer constraints through both controls", async () => {
    const update = vi.fn();
    const view = await openedChatView(
      connectedClient({
        "configRequirements/read": vi.fn().mockResolvedValue({ requirements: { allowedApprovalsReviewers: ["user"] } }),
        "thread/settings/update": update,
      }),
    );
    await view.surface.activateThread("thread-1", { focus: false });
    const input = requiredTextArea(view.containerEl, ".codex-panel__composer-input");
    input.focus();
    const shield = () => view.containerEl.querySelector(".codex-panel__composer-meta-modes")?.children[1];
    shield()?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(input);
    expect(shield()?.classList.contains("is-active")).toBe(false);
    changeInputValue(input, "/auto-review");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await submitComposerByEnter(view);
    expect(shield()?.classList.contains("is-active")).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("projects official receipts through panel snapshots and acknowledges foreground activation", async () => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const markRead = vi.fn().mockResolvedValue({ readState: { revision: "read", firstUnread: null } });
    const client = connectedClient({
      "thread/read": vi.fn().mockResolvedValue({ thread: threadFixture("thread-1"), readState: null }),
      "thread/readState/update": markRead,
    });
    const notifyPanelActivityChanged = vi.fn();
    const view = await openedChatView(client, { host: chatHost({ notifyPanelActivityChanged }) });
    await view.surface.activateThread("thread-1", { focus: false });
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/read", 1));

    // Goal and lifecycle events never manufacture unread; Codex's receipt policy owns eligibility.
    connectionMockState().onNotification?.({
      method: "thread/goal/updated",
      params: {
        threadId: "thread-1",
        turnId: null,
        goal: goalSnapshot("Keep working", 1),
      },
    });
    connectionMockState().onNotification?.({
      method: "turn/started",
      params: {
        threadId: "thread-1",
        turn: appServerTurnFixture({ id: "goal-turn", status: "inProgress", items: [], itemsView: "full" }),
      },
    });
    expect(view.surface.openPanelSnapshot()).toMatchObject({ turnBusy: true, unread: false });
    connectionMockState().onNotification?.({
      method: "turn/completed",
      params: {
        threadId: "thread-1",
        turn: appServerTurnFixture({ id: "goal-turn", status: "completed", items: [], itemsView: "full" }),
      },
    });
    expect(view.surface.openPanelSnapshot()).toMatchObject({ turnBusy: false, unread: false });

    notifyPanelActivityChanged.mockClear();
    connectionMockState().onNotification?.({
      method: "thread/readState/changed",
      params: {
        threadId: "thread-1",
        readState: { revision: "unseen", firstUnread: { type: "turn", turnId: "goal-turn" } },
      },
    });
    expect(view.surface.openPanelSnapshot().unread).toBe(true);
    expect(notifyPanelActivityChanged).toHaveBeenCalledOnce();
    expect(markRead).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    const activeLeafChanged = (view.app.workspace.on as ReturnType<typeof vi.fn>).mock.calls
      .slice()
      .reverse()
      .find(([name]) => name === "active-leaf-change")?.[1];
    activeLeafChanged();
    expect(markRead).toHaveBeenCalledExactlyOnceWith(
      { threadId: "thread-1", expectedRevision: "unseen", operation: { type: "read" } },
      undefined,
    );
    await waitForAsyncWork(() => expect(view.surface.openPanelSnapshot().unread).toBe(false));

    const popout = popoutWindow();
    popout.document.body.appendChild(view.containerEl);
    const popoutFocus = vi.spyOn(popout.document, "hasFocus").mockReturnValue(false);
    vi.spyOn(popout.document, "visibilityState", "get").mockReturnValue("visible");
    const layoutChanged = (view.app.workspace.on as ReturnType<typeof vi.fn>).mock.calls
      .slice()
      .reverse()
      .find(([name]) => name === "layout-change")?.[1];
    layoutChanged();
    connectionMockState().onNotification?.({
      method: "thread/readState/changed",
      params: {
        threadId: "thread-1",
        readState: { revision: "next", firstUnread: { type: "turn", turnId: "next-turn" } },
      },
    });
    expect(markRead).toHaveBeenCalledTimes(1);
    popoutFocus.mockReturnValue(true);
    popout.dispatchEvent(new Event("focus"));
    await waitForAsyncWork(() => expect(markRead).toHaveBeenCalledTimes(2));
    const surface = view.surface;
    await view.onClose();
    expect(surface.openPanelSnapshot().threadId).toBeNull();
  });

  it("can answer a replayed human approval before history loads", async () => {
    const history = deferred<unknown>();
    const client = connectedClient({ "thread/turns/list": vi.fn(() => history.promise) });
    const view = await openedChatView(client);
    const opening = view.surface.activateThread("thread-1", { focus: false });
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/turns/list", 1));
    const responder = { respond: vi.fn(), reject: vi.fn() };
    connectionMockState().onServerRequest?.(
      commandApprovalRequestFixture(901, { threadId: "thread-1", kind: "humanCommand", availableDecisions: ["accept"] }),
      responder,
    );
    try {
      await waitForAsyncWork(() => expect(view.containerEl.querySelector(".codex-panel__pending-request-button")).not.toBeNull());
      requiredButton(view.containerEl, ".codex-panel__pending-request-button").click();
      expect(responder.respond).toHaveBeenCalledExactlyOnceWith({ decision: "accept" });
    } finally {
      history.resolve({ data: [], nextCursor: null });
      await opening;
      await view.onClose();
    }
  });

  it("restores a warm running Plan turn before coalesced replay and keeps its live result", async () => {
    const response = deferred<unknown>();
    const turn = appServerTurnFixture({
      id: "running",
      status: "inProgress",
      itemsView: "full",
      items: [appServerAgentMessageFixture("answer", "Snapshot")],
    });
    let receiveResponse: (value: unknown) => void = () => {
      throw new Error("Expected pending resume");
    };
    const client = connectedClient({
      "thread/resume": vi.fn((_params, options) => {
        receiveResponse = (options as { onResponse: (value: unknown) => void }).onResponse;
        return response.promise;
      }),
    });
    const view = await openedChatView(client);
    const opening = view.surface.activateThread("thread-1", { focus: false });
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/resume", 1));
    // App-server sends the snapshot before replay, without a turn/started notification.
    connectionMockState().onNotification?.({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", turnId: "running", itemId: "answer", delta: "Snapshot" },
    });
    const snapshot = {
      ...resumedThread("thread-1"),
      collaborationMode: { mode: "plan", settings: { model: "gpt-test", reasoning_effort: null, developer_instructions: null } },
      initialTurnsPage: { data: [turn, completedTurn("previous")], nextCursor: null, backwardsCursor: null },
    };
    receiveResponse(snapshot);
    response.resolve(snapshot);
    connectionMockState().onNotification?.({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", turnId: "running", itemId: "answer", delta: " plus live" },
    });
    const responder = { respond: vi.fn(), reject: vi.fn() };
    connectionMockState().onServerRequest?.(
      userInputRequestFixture(901, {
        threadId: "thread-1",
        turnId: "running",
        itemId: "question",
        isBlocking: true,
        questions: [{ id: "next", header: "Next", question: "What now?", isOther: false, isSecret: false, options: null }],
      }),
      responder,
    );
    await opening;
    await waitForAsyncWork(() => {
      expect(view.surface.openPanelSnapshot()).toMatchObject({ turnBusy: true, pending: true });
      expect(view.containerEl.textContent).toContain("Snapshot plus live");
      expect(view.containerEl.textContent).toContain("What now?");
      expect(view.containerEl.querySelector(".codex-panel__composer-meta-summary")?.textContent).toContain("plan on");
      expect(view.containerEl.querySelector('[aria-label="Interrupt"]')).not.toBeNull();
    });
    const previousAnswer = () => view.containerEl.querySelector('[data-codex-panel-block-key="item:agent-1"]');
    const history = previousAnswer();
    expect(history?.textContent).toContain("done");
    expect(history?.querySelector('[aria-label="Fork from here"]')).toBeNull();
    connectionMockState().onNotification?.({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", turnId: "running", itemId: "answer", delta: " update" },
    });
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("Snapshot plus live update"));
    expect(previousAnswer()).toBe(history);
    expect(responder.reject).not.toHaveBeenCalled();
    expectRequestTimes(client, "thread/turns/list", 0);
    connectionMockState().onNotification?.({ method: "serverRequest/resolved", params: { threadId: "thread-1", requestId: 901 } });
    await waitForAsyncWork(() => expect(view.surface.openPanelSnapshot().pending).toBe(false));
    requiredButton(view.containerEl, '[aria-label="Interrupt"]').click();
    await waitForAsyncWork(() =>
      expect(client.request).toHaveBeenCalledWith("turn/interrupt", { threadId: "thread-1", turnId: "running" }),
    );
    const finishedTurn = appServerTurnFixture({
      ...turn,
      status: "completed",
      items: [appServerAgentMessageFixture("answer", "Final result")],
    });
    connectionMockState().onNotification?.({ method: "turn/completed", params: { threadId: "thread-1", turn: finishedTurn } });
    await waitForAsyncWork(() => {
      expect(view.surface.openPanelSnapshot().turnBusy).toBe(false);
      expect(view.containerEl.textContent).toContain("Final result");
      expect(previousAnswer()?.querySelector('[aria-label="Fork from here"]')).toBeInstanceOf(HTMLButtonElement);
      expect(view.containerEl.textContent).not.toContain("Snapshot plus live");
    });
    view.surface.setComposerText("Continue in Plan");
    submitComposerByEnter(view);
    await waitForAsyncWork(() => expectRequestTimes(client, "turn/start", 1));
    expect(requestMethods(client)).not.toContain("thread/settings/update");

    const notify = connectionMockState().onNotification;
    notify?.({
      method: "turn/started",
      params: { threadId: "thread-1", turn: appServerTurnFixture({ id: "turn-1", status: "inProgress", items: [], itemsView: "full" }) },
    });
    notify?.({ method: "turn/completed", params: { threadId: "thread-1", turn: finishedTurn } });
    notify?.({
      method: "item/agentMessage/delta",
      params: { threadId: "thread-1", turnId: "turn-1", itemId: "next-answer", delta: "Continuing the plan" },
    });
    await waitForAsyncWork(() => {
      expect(view.surface.openPanelSnapshot().turnBusy).toBe(true);
      expect(view.containerEl.textContent).toContain("Continuing the plan");
    });
  });

  it("shares post-initialize metadata loading across concurrent connect calls", async () => {
    const client = connectedClient();
    const view = await chatViewForClient(client);

    await Promise.all([view.surface.connect(), view.surface.connect()]);

    expect(connectionMockState().connectCalls).toBe(1);
    expectMetadataRequestedOnce(client);
    expectRequestTimes(client, "thread/list", 2);
  });

  it("shows history and resumes while metadata is still loading without reconnecting", async () => {
    const config = deferred<unknown>();
    const client = connectedClient({
      "config/read": vi.fn(() => config.promise),
      "thread/list": vi.fn().mockResolvedValue({ data: [{ ...threadFixture("history"), name: "History before metadata" }] }),
    });
    const view = await chatViewForClient(client);
    await view.onOpen();
    const fullyConnected = view.surface.connect();
    requiredButton(view.containerEl, ".codex-panel__history-toggle").click();
    await waitForAsyncWork(() => {
      expectRequestTimes(client, "config/read", 1);
      expect(view.containerEl.querySelector(".codex-panel__threads")?.textContent).toContain("History before metadata");
    });

    const opening = view.surface.activateThread("thread-1");
    await waitForAsyncWork(() => {
      expectRequestTimes(client, "config/read", 1);
      expect(client.request).toHaveBeenCalledWith("thread/resume", expect.objectContaining({ threadId: "thread-1", cwd: "/vault" }), {
        onResponse: expect.any(Function),
      });
    });
    await opening;

    expect(connectionMockState().connected).toBe(true);
    expect(connectionMockState().connectCalls).toBe(1);
    await expectPending(fullyConnected);
    expect(view.getState()).toMatchObject({ threadId: "thread-1" });

    config.resolve({});
    await fullyConnected;

    expectRequestTimes(client, "config/read", 1);
  });

  it("refreshes the resumed provider's model choices and keeps cached suggestions when a skill refresh fails", async () => {
    let model = "provider-first";
    const skill = { name: "writer", description: "Edit notes", scope: "repo", enabled: true, path: "/vault/skills/writer", pluginId: null };
    const skills = vi.fn().mockResolvedValue({ data: [{ skills: [skill] }] });
    const client = connectedClient({
      "skills/list": skills,
      "thread/resume": vi.fn().mockResolvedValue({ ...resumedThread("thread-1"), modelProvider: "custom" }),
      "model/list": vi.fn(async (params) => ({
        data: [modelMetadataFixture((params as { modelProvider?: string }).modelProvider === "custom" ? model : "default-model")],
        nextCursor: null,
      })),
    });
    const view = await openedChatView(client);
    await view.surface.activateThread("thread-1");
    const toggleModels = () => {
      requiredButton(view.containerEl, ".codex-panel__composer-meta-model").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    };
    const models = () => view.containerEl.querySelector(".codex-panel__composer-meta-popover")?.textContent;
    toggleModels();
    await waitForAsyncWork(() => expect(models()).toContain("provider-first"));
    toggleModels();

    model = "provider-refreshed";
    skills.mockRejectedValue(new Error("skills offline"));
    requiredButton(view.containerEl, ".codex-panel__status-menu-toggle").click();
    const refresh = await vi.waitFor(() => {
      const button = [...view.containerEl.querySelectorAll<HTMLElement>(".codex-panel__status-panel-item")].find(
        (row) => row.textContent === "Refresh",
      );
      if (!button) throw new Error("Expected status refresh");
      return button;
    });
    refresh.click();
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("skills offline"));
    toggleModels();
    await waitForAsyncWork(() => {
      expect(models()).toContain("provider-refreshed");
      expect(models()).not.toContain("provider-first");
      expect(models()).not.toContain("default-model");
    });
    toggleModels();
    composerElement(view).focus();
    changeInputValue(composerElement(view), "$wri");
    await waitForAsyncWork(() =>
      expect(view.containerEl.querySelector(".codex-panel__composer-suggestion")?.textContent).toContain("writer"),
    );
  });

  it("reconnects the current thread from the toolbar and reloads its history", async () => {
    const client = connectedClient({
      "thread/turns/list": vi
        .fn()
        .mockResolvedValueOnce({ data: [], nextCursor: null })
        .mockResolvedValue({ data: [completedTurn("turn-1")], nextCursor: null }),
    });
    const view = await openedChatView(client);
    await view.surface.activateThread("thread-1");
    requiredButton(view.containerEl, ".codex-panel__status-menu-toggle").click();
    const reconnect = await vi.waitFor(() => {
      const item = [...view.containerEl.querySelectorAll<HTMLElement>(".codex-panel__status-panel-item")].find(
        (row) => row.textContent === "Reconnect",
      );
      if (!item) throw new Error("Reconnect action is missing");
      return item;
    });
    reconnect.click();
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("hello"));
    expectRequestTimes(client, "thread/turns/list", 2);
    expect(view.getState()).toMatchObject({ threadId: "thread-1" });
  });

  it("reserves an empty panel while opening a thread and releases it on failure", async () => {
    const pending = deferred<never>();
    const resume = vi.fn(() => pending.promise);
    const view = await openedChatView(connectedClient({ "thread/resume": resume }));
    const opening = view.surface.activateThread("target");
    await waitForAsyncWork(() => expect(resume).toHaveBeenCalledOnce());
    expect(view.surface.openPanelSnapshot().availableForReuse).toBe(false);
    pending.reject(new Error("unavailable"));
    await expect(opening).resolves.toBe(false);
    expect(view.surface.openPanelSnapshot().availableForReuse).toBe(true);
    await view.onClose();
  });

  it("keeps the newest target when another activation starts during adoption", async () => {
    const client = connectedClient({
      "thread/resume": vi.fn((params) => Promise.resolve(resumedThread((params as { threadId: string }).threadId))),
    });
    connectionMockState().client = client;
    let view: Awaited<ReturnType<typeof chatView>>;
    let newerActivation: Promise<boolean> | null = null;
    const notifyPanelActivityChanged = vi.fn(() => {
      if (newerActivation || view?.surface.openPanelSnapshot().threadId !== "thread-b") return;
      newerActivation = view.surface.activateThread("thread-c", { focus: false });
    });
    view = await chatView({ host: chatHost({ notifyPanelActivityChanged }) });
    await view.onOpen();
    await view.surface.activateThread("thread-a", { focus: false });

    await view.surface.activateThread("thread-b", { focus: false });
    await newerActivation;

    expect(view.surface.openPanelSnapshot().threadId).toBe("thread-c");
    expect(client.request).not.toHaveBeenCalledWith("thread/unsubscribe", { threadId: "thread-c" }, expect.anything());
  });

  it("restores the thread without its draft after context replacement", async () => {
    const owner = chatViewRuntimeOwner(chatHost());
    connectionMockState().client = connectedClient();
    const view = await chatView({ runtimeOwner: owner });
    await view.onOpen();
    await view.surface.connect();
    await view.surface.activateThread("thread-1");
    view.surface.setComposerText("Keep this draft");

    const nextHost = chatHost();
    nextHost.settingsSource.value = { ...nextHost.settingsSource.value, codexPath: "codex-next" };
    const resumed = deferred<ReturnType<typeof resumedThread>>();
    const nextClient = connectedClient({
      "thread/resume": vi.fn(() => resumed.promise),
    });
    owner.replace(nextHost, () => {
      connectionMockState().client = nextClient;
    });

    expect(requestMethods(nextClient)).not.toContain("thread/resume");
    expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: "thread-1" });
    await waitForAsyncWork(() => {
      expect(requiredTextArea(view.containerEl, ".codex-panel__composer-input").value).toBe("");
    });

    view.surface.setComposerText("Edited while reconnecting");

    const restoring = view.surface.activateThread();
    await waitForAsyncWork(() => {
      expect(nextClient.request).toHaveBeenCalledWith("thread/resume", expect.objectContaining({ threadId: "thread-1", cwd: "/vault" }), {
        onResponse: expect.any(Function),
      });
    });
    resumed.resolve(resumedThread("thread-1"));
    await restoring;

    await waitForAsyncWork(() => {
      expect(requiredTextArea(view.containerEl, ".codex-panel__composer-input").value).toBe("Edited while reconnecting");
      expect(view.getState()).toMatchObject({ threadId: "thread-1" });
    });
  });

  it("returns from a replacement draft without creating or archiving a thread", async () => {
    const client = connectedClient({
      "thread/resume": vi.fn((params) => {
        const { threadId } = params as { threadId: string };
        return Promise.resolve({
          ...resumedThread(threadId),
          initialTurnsPage: {
            data: [completedTurn("turn-1")],
            nextCursor: null,
            backwardsCursor: null,
          },
        });
      }),
    });
    const view = await openedChatView(client);
    await view.surface.activateThread("thread-1", { focus: false });

    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__fork-dialogue")).not.toBeNull();
    });
    requiredButton(view.containerEl, ".codex-panel__fork-dialogue").click();
    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__fork-and-archive-dialogue")).not.toBeNull();
    });
    requiredButton(view.containerEl, ".codex-panel__fork-and-archive-dialogue").click();
    expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: null, availableForReuse: false });
    expect(requestMethods(client)).not.toContain("thread/fork");
    await view.surface.activateThread("thread-1", { focus: false });

    expect(view.surface.openPanelSnapshot().threadId).toBe("thread-1");
    expect(requestMethods(client)).not.toContain("thread/archive");
  });

  it("does not restore a preserved draft into a different explicit target", async () => {
    const owner = chatViewRuntimeOwner(chatHost());
    connectionMockState().client = connectedClient();
    const view = await chatView({ runtimeOwner: owner });
    await view.onOpen();
    await view.surface.activateThread("thread-a");
    view.surface.setComposerText("Thread A draft");

    const nextClient = connectedClient({
      "thread/resume": vi.fn((params) => Promise.resolve(resumedThread((params as { threadId: string }).threadId))),
    });
    owner.replace(chatHost(), () => {
      connectionMockState().client = nextClient;
    });

    await view.surface.activateThread("thread-b");

    expect(view.surface.openPanelSnapshot().threadId).toBe("thread-b");
    expect(requiredTextArea(view.containerEl, ".codex-panel__composer-input").value).toBe("");
  });

  it("drops a side chat on context replacement", async () => {
    const owner = chatViewRuntimeOwner(chatHost());
    const firstClient = connectedClient({
      "config/read": vi.fn().mockResolvedValue({ config: { developer_instructions: null } }),
      "thread/fork": vi
        .fn()
        .mockResolvedValue({ thread: threadFixture("ephemeral-a"), model: "independent-side-model", reasoningEffort: "high" }),
      "thread/unsubscribe": vi.fn().mockResolvedValue({}),
    });
    connectionMockState().client = firstClient;
    const view = await chatView({ runtimeOwner: owner });
    await view.onOpen();
    await view.surface.connect();
    await view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    view.surface.setComposerText("Side draft");

    const nextHost = chatHost();
    nextHost.settingsSource.value = { ...nextHost.settingsSource.value, codexPath: "codex-next" };
    const nextClient = connectedClient({
      "config/read": vi.fn().mockResolvedValue({ config: { developer_instructions: null } }),
      "thread/fork": vi.fn().mockResolvedValue({ thread: threadFixture("ephemeral-b") }),
    });
    owner.replace(nextHost, () => {
      connectionMockState().client = nextClient;
    });

    await waitForAsyncWork(() =>
      expect(firstClient.request).toHaveBeenCalledWith(
        "thread/unsubscribe",
        { threadId: "ephemeral-a" },
        expect.objectContaining({ timeoutMs: 5_000 }),
      ),
    );

    await waitForAsyncWork(() => {
      expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: null, availableForReuse: true });
      expect(requiredTextArea(view.containerEl, ".codex-panel__composer-input").value).toBe("");
    });
    expectRequestTimes(nextClient, "thread/fork", 0);
  });

  it("does not request saved goals for side chats", async () => {
    const client = connectedClient({
      "config/read": vi.fn().mockResolvedValue({ config: { developer_instructions: null } }),
      "thread/fork": vi.fn().mockResolvedValue({ thread: threadFixture("ephemeral-a") }),
    });
    const view = await openedChatView(client);

    await view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    await waitForAsyncWork(() => {
      expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: "ephemeral-a" });
    });

    expectRequestTimes(client, "thread/goal/get", 0);
    expect(view.containerEl.querySelector(".codex-panel__goal-load-error")).toBeNull();
  });

  it.each(["draft", "active"] as const)("blocks changing a busy side chat to a %s target", async (target) => {
    const client = connectedClient({
      "thread/fork": vi.fn().mockResolvedValue({ thread: threadFixture("side") }),
      "thread/resume": vi.fn().mockResolvedValue(resumedThread("other")),
    });
    const view = await openedChatView(client);
    await view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    expect(view.surface.openPanelSnapshot().turnBusy).toBe(true);
    const switching =
      target === "draft" ? view.surface.applyForkDraft(sideChatDraft("another", "Another")) : view.surface.activateThread("other");
    await expect(switching).resolves.toBe(false);
    expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: "side", turnBusy: true });
    expectRequestTimes(client, "thread/unsubscribe", 0);
    expectRequestTimes(client, "turn/interrupt", 0);
  });

  it("keeps the current conversation when New chat is requested during turn startup", async () => {
    const started = deferred<{ turn: { id: string } }>();
    const client = connectedClient({
      "thread/fork": vi.fn().mockResolvedValue({ thread: threadFixture("side") }),
      "turn/start": vi.fn(() => started.promise),
    });
    const view = await openedChatView(client);
    const opening = view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    await waitForAsyncWork(() => expectRequestTimes(client, "turn/start", 1));
    await view.surface.startNewThread();
    expect(view.surface.openPanelSnapshot().threadId).toBe("side");
    started.resolve({ turn: { id: "turn" } });
    await expect(opening).resolves.toBe(true);
    expectRequestTimes(client, "thread/unsubscribe", 0);
    expectRequestTimes(client, "turn/interrupt", 0);
  });

  it("keeps a late MCP inventory read scoped to its original thread", async () => {
    const threadA = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const threadB = deferred<{ data: ReturnType<typeof mcpStatus>[]; nextCursor: null }>();
    const mcpServers = vi.fn((params?: unknown) =>
      (params as { threadId?: string } | undefined)?.threadId === "thread-a" ? threadA.promise : threadB.promise,
    );
    const client = connectedClient({
      "thread/resume": vi.fn((params?: unknown) => resumedThread((params as { threadId: string }).threadId)),
      "mcpServerStatus/list": mcpServers,
    });
    connectionMockState().client = client;
    const host = chatHost();
    const view = await chatView({ host });
    await view.onOpen();
    await view.surface.activateThread("thread-a", { focus: false });
    requiredButton(view.containerEl, '[aria-label="Show status"]').click();
    await waitForAsyncWork(() => expect(view.containerEl.querySelector('[aria-label="Hide status"]')).not.toBeNull());
    await waitForAsyncWork(() => expect(mcpServers).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thread-a" }), undefined));

    const openingB = view.surface.activateThread("thread-b", { focus: false });
    await openingB;
    view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Show status"]')?.click();
    await waitForAsyncWork(() => expect(mcpServers).toHaveBeenCalledWith(expect.objectContaining({ threadId: "thread-b" }), undefined));
    threadB.resolve({ data: [mcpStatus("thread-b-server")], nextCursor: null });
    await waitForAsyncWork(() => expect(view.containerEl.textContent).toContain("thread-b-server"));

    threadA.resolve({ data: [mcpStatus("thread-a-server")], nextCursor: null });
    await host.toolInventoryQueries.ensure("thread-a");
    expect(view.containerEl.textContent).not.toContain("thread-a-server");
  });

  it("closes a completed side chat without treating its terminal turn as active", async () => {
    const client = connectedClient({
      "thread/fork": vi.fn().mockResolvedValue({ thread: threadFixture("side") }),
      "turn/interrupt": vi.fn(async (params) => {
        if ((params as { turnId: string }).turnId) throw new Error("no active turn to interrupt");
        return {};
      }),
    });
    const view = await openedChatView(client);
    await view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    connectionMockState().onNotification?.({
      method: "turn/completed",
      params: { threadId: "side", turn: completedTurn("turn-1") },
    } as ServerNotification);
    await view.onClose();
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/unsubscribe", 1));
    expectRequestTimes(client, "turn/interrupt", 0);
  });

  it("settles a pending side chat request when its view closes", async () => {
    const fork = deferred<{ thread: ReturnType<typeof threadFixture> }>();
    const client = connectedClient({
      "config/read": vi.fn().mockResolvedValue({ config: { developer_instructions: null } }),
      "thread/fork": vi.fn(() => fork.promise),
    });
    const view = await openedChatView(client);

    const opening = view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/fork", 1));
    await view.onClose();
    fork.reject(new Error("Codex app-server disconnected."));

    await expect(opening).resolves.toBe(false);
  });

  it.each(["", "Next draft"])("restores failed side-chat input alongside the next draft %j", async (nextDraft) => {
    const turn = deferred<unknown>();
    const client = connectedClient({
      "config/read": vi.fn().mockResolvedValue({ config: { developer_instructions: null } }),
      "thread/fork": vi.fn().mockResolvedValue({ thread: threadFixture("side") }),
      "turn/start": vi.fn(() => turn.promise),
    });
    const view = await openedChatView(client);
    const opening = view.surface.applyForkDraft(sideChatDraft("source", "Source"), "First message");
    await waitForAsyncWork(() => expectRequestTimes(client, "turn/start", 1));
    const input = requiredTextArea(view.containerEl, ".codex-panel__composer-input");
    expect(input.disabled).toBe(false);
    input.value = nextDraft;
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    turn.reject(new Error("offline"));
    await expect(opening).resolves.toBe(false);
    expect(requiredTextArea(view.containerEl, ".codex-panel__composer-input").value).toBe(
      nextDraft ? `First message\n\n${nextDraft}` : "First message",
    );
  });

  it("opens a local side-chat draft and creates the latest source fork on first send", async () => {
    const fork = deferred<{ thread: ReturnType<typeof threadFixture> }>();
    const client = connectedClient({
      "config/read": vi.fn().mockResolvedValue({ config: { developer_instructions: null } }),
      "thread/fork": vi.fn(() => fork.promise),
      "thread/resume": vi.fn().mockResolvedValue(resumedThread("source")),
    });
    connectionMockState().client = client;
    const host = chatHost();
    const source = await chatView({ host });
    await source.onOpen();
    await source.surface.activateThread("source");
    // The parent may be outside the loaded pages when a side chat is opened.
    host.receiveActiveThreads([]);
    connectionMockState().onNotification?.({
      method: "turn/started",
      params: {
        threadId: "source",
        turn: appServerTurnFixture({
          id: "parent-turn",
          status: "inProgress",
          startedAt: 1,
          itemsView: "full",
          items: [],
        }),
      },
    });
    expect(source.surface.openPanelSnapshot().turnBusy).toBe(true);

    const view = await chatView();
    await view.onOpen();
    vi.mocked(host.workspace.openForkDraft).mockImplementation(async (preparation) => {
      await view.surface.applyForkDraft(preparation);
    });
    requiredButton(source.containerEl, '[aria-label="Show chat actions"]').click();
    await waitForAsyncWork(() => expect(source.containerEl.textContent).toContain("Start side chat"));
    const start = [...source.containerEl.querySelectorAll<HTMLElement>(".codex-panel__chat-actions-panel-item")].find(
      (button) => button.textContent === "Start side chat",
    );
    expect(start?.classList.contains("is-disabled")).toBe(false);
    start?.click();
    const heading = (panel: typeof source) => panel.containerEl.querySelector(".codex-panel__conversation-title")?.textContent;
    await waitForAsyncWork(() => expect(heading(view)).toBe("Side chat — Restored thread"));
    expect(heading(source)).toBe("Restored thread");
    expectRequestTimes(client, "thread/fork", 0);
    expect(view.getDisplayText()).toBe("Side chat");
    expect(view.getState()).toEqual({ version: 1 });
    expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: null, availableForReuse: false });

    view.surface.setComposerText("First message");
    await submitComposerByEnter(view);
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/fork", 1));
    expect(client.request).toHaveBeenCalledWith(
      "thread/fork",
      expect.objectContaining({
        threadId: "source",
        ephemeral: true,
        excludeTurns: true,
      }),
    );
    const forkParams = client.request.mock.calls.find(([method]) => method === "thread/fork")?.[1];
    expect(forkParams).not.toHaveProperty("lastTurnId");
    expect(forkParams).not.toHaveProperty("beforeTurnId");
    expect(forkParams).not.toHaveProperty("deferGoalContinuation");
    fork.resolve({ thread: threadFixture("side") });
    await waitForAsyncWork(() => expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: "side" }));
  });

  it("creates one thread for a toolbar goal and keeps a concurrent message for retry", async () => {
    vi.useFakeTimers();
    const goal = { ...threadGoalFixture({ threadId: "thread-new", objective: "Ship the feature" }), createdAt: 1, updatedAt: 1 };
    const start = deferred<{ thread: ReturnType<typeof threadFixture> }>();
    const client = connectedClient({
      "thread/start": vi.fn(() => start.promise),
      "thread/goal/set": vi.fn().mockResolvedValue({ goal }),
    });
    const view = await openedChatView(client);
    view.surface.setComposerText("Keep my unsent prompt");

    await editToolbarGoal(view, "Ship the feature");
    await waitForAsyncWork(() => {
      const save = view.containerEl.querySelector<HTMLButtonElement>('[aria-label="Save goal"]');
      expect(save?.disabled).toBe(false);
    });
    const save = requiredButton(view.containerEl, '[aria-label="Save goal"]');
    save.click();
    await waitForAsyncWork(() => expectRequestTimes(client, "thread/start", 1));
    save.click();
    await submitComposerByEnter(view);
    await vi.advanceTimersByTimeAsync(0);
    expectRequestTimes(client, "thread/start", 1);
    expectRequestTimes(client, "turn/start", 0);
    start.resolve({ thread: threadFixture("thread-new") });

    await waitForAsyncWork(() => {
      expect(client.request).toHaveBeenCalledWith("thread/start", {
        cwd: "/vault",
        dynamicTools: expect.any(Array),
        historyMode: "paginated",
        serviceName: "codex-panel",
      });
      expect(client.request).toHaveBeenCalledWith("thread/goal/set", {
        origin: "user",
        threadId: "thread-new",
        objective: "Ship the feature",
      });
    });
    expectRequestTimes(client, "thread/start", 1);
    expect(requiredTextArea(view.containerEl, ".codex-panel__composer-input").value).toBe("Keep my unsent prompt");
    expect(client.request).not.toHaveBeenCalledWith("thread/inject_items", expect.anything());
    expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: "thread-new" });
    connectionMockState().onNotification?.({
      method: "thread/goal/updated",
      params: { threadId: "thread-new", turnId: null, goal },
    });
    await waitForAsyncWork(() => {
      expect(view.containerEl.textContent).toContain("Ship the feature");
      expect(view.containerEl.querySelector(".codex-panel__stream-summary")?.textContent).toBe("set: Ship the feature");
    });
    expectRequestTimes(client, "turn/start", 0);
    await submitComposerByEnter(view);
    await waitForAsyncWork(() =>
      expect(client.request).toHaveBeenCalledWith(
        "turn/start",
        expect.objectContaining({ threadId: "thread-new", input: [expect.objectContaining({ text: "Keep my unsent prompt" })] }),
      ),
    );
    expectRequestTimes(client, "thread/start", 1);
  });

  it("keeps the active thread visible when its initial goal read fails", async () => {
    const client = connectedClient({
      "thread/goal/get": vi.fn().mockRejectedValue(new Error("goal unavailable")),
    });
    const view = await openedChatView(client);

    await view.surface.activateThread("thread-1", { focus: false });
    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__goal-load-error")?.textContent).toContain("goal unavailable");
    });

    expect(view.getState()).toMatchObject({ threadId: "thread-1" });
  });

  it("keeps a goal update notification over an earlier in-flight goal read", async () => {
    const { client, oldRead } = pendingGoalReadClient();
    const view = await openedChatView(client);

    const opening = view.surface.activateThread("thread-1", { focus: false });
    await waitForAsyncWork(() => {
      expect(client.request).toHaveBeenCalledWith("thread/goal/get", { threadId: "thread-1" });
    });
    connectionMockState().onNotification?.({
      method: "thread/goal/updated",
      params: {
        threadId: "thread-1",
        turnId: null,
        goal: goalSnapshot("Latest", 2),
      },
    } satisfies Extract<ServerNotification, { method: "thread/goal/updated" }>);
    await waitForAsyncWork(() => {
      expect(view.containerEl.textContent).toContain("Latest");
    });

    oldRead.resolve({ goal: goalSnapshot("Old", 1) });
    await opening;

    expect(view.containerEl.textContent).toContain("Latest");
    expect(view.containerEl.textContent).not.toContain("Old");
  });

  it("ignores stale connection work after the view closes", async () => {
    const config = deferred<unknown>();
    const client = connectedClient({
      "config/read": vi.fn(() => config.promise),
    });
    const view = await chatViewForClient(client);
    await view.onOpen();

    const connecting = view.surface.connect();
    await waitForAsyncWork(() => {
      expectRequestTimes(client, "config/read", 1);
    });
    const startedRequestCount = client.request.mock.calls.length;
    await view.onClose();
    config.resolve({});
    await connecting;

    expect(notices).toEqual([]);
    expect(client.request).toHaveBeenCalledTimes(startedRequestCount);
  });

  it("publishes closure once and ignores late panel activity", async () => {
    const notifyPanelActivityChanged = vi.fn();
    connectionMockState().client = connectedClient();
    const view = await chatView({ host: chatHost({ notifyPanelActivityChanged }) });

    await view.onOpen();
    await view.surface.activateThread("thread-1");
    notifyPanelActivityChanged.mockClear();
    await view.onClose();

    expect(notifyPanelActivityChanged).toHaveBeenCalledExactlyOnceWith("ownership");

    connectionMockState().onNotification?.({
      method: "turn/started",
      params: {
        threadId: "thread-1",
        turn: appServerTurnFixture({
          id: "late-turn",
          status: "inProgress",
          startedAt: 1,
          itemsView: "full",
          items: [],
        }),
      },
    } satisfies Extract<ServerNotification, { method: "turn/started" }>);
    expect(notifyPanelActivityChanged).toHaveBeenCalledOnce();
  });

  it("ignores both pending hydration results after the app-server exits", async () => {
    const config = deferred<unknown>();
    const threads = deferred<unknown>();
    const client = connectedClient({
      "config/read": vi.fn(() => config.promise),
      "thread/list": vi.fn(() => threads.promise),
    });
    const view = await chatViewForClient(client);
    await view.onOpen();

    const connecting = view.surface.connect();
    await waitForAsyncWork(() => {
      expectRequestTimes(client, "config/read", 1);
      expectRequestTimes(client, "thread/list", 2);
    });
    requiredButton(view.containerEl, ".codex-panel__history-toggle").click();
    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__threads")?.textContent).toContain("Loading threads");
    });
    connectionMockState().connected = false;
    connectionMockState().onExit?.();

    config.resolve({});
    threads.resolve({ data: [{ ...threadFixture("obsolete"), name: "Obsolete history" }] });
    await connecting;

    expectRequestTimes(client, "thread/list", 2);
    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__threads")?.textContent).toContain("No threads");
      expect(view.containerEl.textContent).not.toContain("Obsolete history");
    });
    requiredButton(view.containerEl, ".codex-panel__status-menu-toggle").click();
    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__status-panel-item")?.textContent).toBe("Connect");
    });
  });
});

function goalSnapshot(objective: string, updatedAt: number): ThreadGoal {
  return { ...threadGoalFixture({ threadId: "thread-1", objective }), createdAt: 1, updatedAt };
}

function mcpStatus(name: string) {
  return {
    name,
    tools: {},
    resources: [],
    resourceTemplates: [],
    authStatus: "oAuth" as const,
    runtimeStatus: "connected" as const,
  };
}

function pendingGoalReadClient() {
  const oldRead = deferred<{ goal: ThreadGoal | null }>();
  const client = connectedClient({ "thread/goal/get": vi.fn(() => oldRead.promise) });
  return { client, oldRead };
}
