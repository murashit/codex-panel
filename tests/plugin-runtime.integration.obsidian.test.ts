// @vitest-environment jsdom

import { setImmediate as nextTask } from "node:timers/promises";
import * as obsidian from "obsidian";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import * as structuredTurn from "../src/app-server/services/ephemeral-structured-turn";
import { VIEW_TYPE_CODEX_PANEL, VIEW_TYPE_CODEX_THREADS, VIEW_TYPE_CODEX_TURN_DIFF } from "../src/constants";
import { sideChatDraft } from "../src/features/chat/application/threads/fork-draft";
import type { ChatRuntimeView, CodexChatHost } from "../src/features/chat/host/contracts";
import { CodexChatView } from "../src/features/chat/host/view.obsidian";
import { CodexThreadsView } from "../src/features/threads-view/view.obsidian";
import { CodexTurnDiffView } from "../src/features/turn-diff/view.obsidian";
import type CodexPanelPlugin from "../src/main";
import { CodexPanelSettingTab } from "../src/settings/host/tab.obsidian";
import type { FakeTransport } from "./app-server/connection/fake-transport";
import {
  completedTurn,
  connectedClient,
  editToolbarGoal,
  requiredTextArea,
  resumedThread,
  submitComposerByEnter,
} from "./features/chat/host/view-connection-harness";
import { notices } from "./mocks/obsidian";
import { installAppServerTransport } from "./support/app-server-transport";
import { deferred, waitForAsyncWork } from "./support/async";
import { installObsidianDomShims, textContents } from "./support/dom";
import { attachChatHost, chatView, leaf, pluginWithLeaves, publishCodexPath, type TestLeaf } from "./support/plugin-fixtures";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

installObsidianDomShims();

const connectServer = vi.fn();

function threadCatalog(plugin: CodexPanelPlugin) {
  return currentChatHost(plugin).threadCatalog;
}

function threadFacts(plugin: CodexPanelPlugin) {
  return currentChatHost(plugin).threadFacts;
}

let transport: FakeTransport;

function currentChatHost(plugin: CodexPanelPlugin): CodexChatHost {
  return attachChatHost(plugin.runtime);
}

describe("CodexPanelPlugin runtime integration", () => {
  beforeEach(() => {
    vi.useRealTimers();
    connectServer.mockReset().mockImplementation(() => connectedClient());
    installAppServerTransport(({ codexPath, cwd }, nextTransport) => {
      transport = nextTransport;
      let server: ReturnType<typeof connectedClient>;
      return async (request) => {
        if (request.method === "initialize") {
          server = await connectServer(codexPath, cwd);
          return { codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" };
        }
        return server.request(request.method, request.params);
      };
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("restores the foreground conversation on startup and the background conversation when its leaf becomes active", async () => {
    const resume = resumeRequestedThread();
    const client = connectedClient({
      "thread/resume": resume,
      "thread/turns/list": vi.fn().mockResolvedValue({ data: [completedTurn("saved-turn")], nextCursor: null }),
    });
    connectServer.mockReturnValue(client);
    const front = leaf({ state: { threadId: "front" } });
    const back = leaf({ state: { threadId: "back" } });
    const plugin = await pluginWithLeaves([front, back]);
    vi.spyOn(plugin, "loadData").mockResolvedValue({ showToolbar: false, sendShortcut: "mod-enter" });
    let activate: ((target: TestLeaf) => void) | undefined;
    (plugin.app.workspace.on as ReturnType<typeof vi.fn>).mockImplementation((event: string, handler: (target: TestLeaf) => void) => {
      if (event === "active-leaf-change") activate = handler;
      return {} as never;
    });
    vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(front as never);
    for (const target of [front, back]) {
      target.loadIfDeferred.mockImplementation(async () => {
        const view = chatView(CodexChatView, target, plugin.runtime);
        target.view = view;
        await view.setState(target.getViewState().state, { history: false });
        await view.onOpen();
      });
    }
    try {
      await plugin.onload();
      expect(plugin.preferences.peek()).toMatchObject({ showToolbar: false, sendShortcut: "mod-enter" });
      expect(front.view).toBeNull();
      expect(back.view).toBeNull();
      await vi.waitFor(() => expect(conversationRoles(front)).toEqual(["You", "Codex"]));
      expect(resume.mock.calls.map(([params]) => resumeThreadId(params))).toEqual(["front"]);
      expect(conversationRoles(back)).toEqual([]);
      if (!activate) throw new Error("Missing Obsidian active-leaf-change handler");
      activate(back);
      await vi.waitFor(() => expect(conversationRoles(back)).toEqual(["You", "Codex"]));
      expect(resume.mock.calls.map(([params]) => resumeThreadId(params))).toEqual(["front", "back"]);
    } finally {
      for (const target of [front, back]) await (target.view as CodexChatView | null)?.onClose();
      plugin.onunload();
    }
  });

  it("restores one copy of a conversation when two attached leaves claim it on startup", async () => {
    const client = connectedClient({
      "thread/turns/list": vi.fn().mockResolvedValue({ data: [completedTurn("saved-turn")], nextCursor: null }),
    });
    connectServer.mockReturnValue(client);
    const owner = leaf();
    const duplicate = leaf();
    const leaves = [owner, duplicate];
    const plugin = await pluginWithLeaves(leaves);
    const first = attachTestPanel(plugin, owner);
    const second = attachTestPanel(plugin, duplicate);
    for (const view of [first, second]) await view.setState({ threadId: "thread-1" }, { history: false });
    duplicate.detach.mockImplementation(() => leaves.splice(leaves.indexOf(duplicate), 1));
    vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(owner as never);
    try {
      await plugin.onload();
      await first.onOpen();
      await vi.waitFor(() => expect(conversationRoles(owner)).toEqual(["You", "Codex"]));
      expect(leaves).toEqual([owner]);
      expect(client.request.mock.calls.filter(([method]) => method === "thread/resume")).toEqual([
        ["thread/resume", expect.objectContaining({ threadId: "thread-1" })],
      ]);
    } finally {
      plugin.onunload();
    }
  });

  it("keeps the second panel on its conversation when both panels select the same thread during resume", async () => {
    const pending = deferred<ReturnType<typeof resumedThread>>();
    const resume = resumeRequestedThread((threadId) =>
      threadId === "target" ? pending.promise : Promise.resolve(resumedThread(threadId)),
    );
    connectServer.mockReturnValue(connectedClient({ "thread/resume": resume }));
    const { first, second, workspace } = await twoAvailablePanels();
    await first.surface.activateThread("one");
    await second.surface.activateThread("two");
    const firstSelection = workspace.openThreadFromPanel("target", first.surface.openPanelSnapshot().viewId, true);
    await vi.waitFor(() => expect(resume.mock.calls.map(([params]) => resumeThreadId(params))).toContain("target"));
    const secondSelection = workspace.openThreadFromPanel("target", second.surface.openPanelSnapshot().viewId, true);
    pending.resolve(resumedThread("target"));
    await Promise.all([firstSelection, secondSelection]);
    expect(first.getState()).toMatchObject({ threadId: "target" });
    expect(second.getState()).toMatchObject({ threadId: "two" });
    expect(resume.mock.calls.filter(([params]) => resumeThreadId(params) === "target")).toHaveLength(1);
  });

  it("keeps a deleted selection out of the panel and shared catalog when its RPC arrives late", async () => {
    const reply = deferred<ReturnType<typeof resumedThread>>();
    const resume = resumeRequestedThread((id) => (id === "target" ? reply.promise : Promise.resolve(resumedThread(id))));
    const client = connectedClient({ "thread/resume": resume });
    connectServer.mockReturnValue(client);
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const panel = attachTestPanel(plugin, target);
    await panel.surface.activateThread("original");
    const catalog = threadCatalog(plugin);
    await catalog.fetchActiveThreads();
    const opening = panel.surface.activateThread("target");
    await waitForAsyncWork(() => expect(resume.mock.calls.map(([params]) => resumeThreadId(params))).toContain("target"));
    threadFacts(plugin).apply({ type: "thread-deleted", threadId: "target" });
    await expect(opening).resolves.toBe(false);
    reply.resolve(resumedThread("target"));
    await waitForAsyncWork(() =>
      expect(client.request).toHaveBeenCalledWith("thread/unsubscribe", expect.objectContaining({ threadId: "target" })),
    );
    expect(panel.getState()).toMatchObject({ threadId: "original" });
    expect(catalog.activeThreadsSnapshot()?.map((row) => row.id)).not.toContain("target");
  });

  it("sends the initial /btw question literally in a separate ephemeral fork", async () => {
    const client = connectedClient();
    connectServer.mockReturnValue(client);
    const origin = leaf();
    const side = leaf();
    const leaves = [origin];
    const plugin = await pluginWithLeaves(leaves);
    const source = attachTestPanel(plugin, origin);
    vi.mocked(plugin.app.workspace.getRightLeaf).mockReturnValue(side as never);
    side.setViewState.mockImplementation(async () => {
      const view = attachTestPanel(plugin, side);
      leaves.push(side);
      await view.onOpen();
    });
    await source.onOpen();
    await source.surface.activateThread("thread-1");
    const prompt = "/clear [[Note]] @active";
    source.surface.setComposerText(`/btw ${prompt}`);
    await submitComposerByEnter(source);
    await vi.waitFor(() =>
      expect(client.request).toHaveBeenCalledWith(
        "turn/start",
        expect.objectContaining({
          threadId: "thread-forked",
          input: [expect.objectContaining({ type: "text", text: prompt })],
        }),
      ),
    );
    expect(client.request).toHaveBeenCalledWith("thread/fork", expect.objectContaining({ threadId: "thread-1", ephemeral: true }));
    expect(source.getState()).toMatchObject({ threadId: "thread-1" });
    expect((side.view as CodexChatView).getState()).toEqual({ version: 1 });
  });

  it("drops old pending and queued selections while accepting navigation from the replacement", async () => {
    const pending = deferred<ReturnType<typeof resumedThread>>();
    const oldClient = connectedClient({ "thread/resume": vi.fn(() => pending.promise) });
    const nextClient = connectedClient();
    connectServer.mockImplementation((path: string) => (path === "codex" ? oldClient : nextClient));
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const view = attachTestPanel(plugin, target);
    const old = currentChatHost(plugin).workspace;
    const opening = old.openThreadInAvailableView("thread-1");
    await vi.waitFor(() => {
      expect(oldClient.request).toHaveBeenCalledWith("thread/resume", expect.anything());
    });
    const queued = old.openThreadInAvailableView("thread-1");
    await publishCodexPath(plugin, "codex-next");
    pending.resolve(resumedThread("thread-1"));
    await Promise.all([opening, queued]);
    expect(nextClient.request).not.toHaveBeenCalledWith("thread/resume", expect.anything());
    expect(view.surface.openPanelSnapshot().threadId).toBeNull();
    await currentChatHost(plugin).workspace.openThreadInAvailableView("thread-1");
    expect(view.surface.openPanelSnapshot().threadId).toBe("thread-1");
  });

  it.each([false, true])("uses activation-owned loading to allocate panels, clear=%s", async (clear) => {
    const pending = deferred<ReturnType<typeof resumedThread>>();
    const client = connectedClient({
      "thread/resume": vi.fn((params: unknown) =>
        params && typeof params === "object" && "threadId" in params && params.threadId === "one"
          ? pending.promise
          : Promise.resolve(resumedThread("two")),
      ),
    });
    connectServer.mockReturnValue(client);
    const first = leaf();
    const leaves = [first];
    const plugin = await pluginWithLeaves(leaves);
    const view = chatView(CodexChatView, first, plugin.runtime);
    first.view = view;
    const additional = leaf();
    const other = chatView(CodexChatView, additional, plugin.runtime);
    additional.setViewState.mockImplementation(async (state: { state: unknown }) => {
      additional.view = other;
      leaves.push(additional);
      await other.setState(state.state, { history: false });
    });
    (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValue(additional);
    onTestFinished(async () => {
      await view.onClose();
      await other.onClose();
      plugin.runtime.reset();
    });
    const workspace = currentChatHost(plugin).workspace;
    const one = workspace.openThreadInAvailableView("one");
    await vi.waitFor(() => {
      expect(client.request).toHaveBeenCalledWith("thread/resume", expect.objectContaining({ threadId: "one" }));
    });
    if (clear) await view.surface.startNewThread({ focus: false });
    await workspace.openThreadInAvailableView("two");
    pending.resolve(resumedThread("one"));
    await one;
    expect(
      [view, other]
        .filter((panel) => leaves.some((entry) => entry.view === panel))
        .map((panel) => panel.surface.openPanelSnapshot().threadId),
    ).toEqual(clear ? ["two"] : ["one", "two"]);
  });

  it("keeps an unsaved goal in its panel when another thread opens in an available panel", async () => {
    const { first, second, workspace } = await twoAvailablePanels();
    await editToolbarGoal(first, "Finish the release notes");

    await workspace.openThreadInAvailableView("thread-1");

    expect(second.getState()).toMatchObject({ threadId: "thread-1" });
    expect(first.getState()).toEqual({ version: 1 });
    expect(requiredTextArea(first.containerEl, ".codex-panel__goal-objective-input").value).toBe("Finish the release notes");
  });

  it("keeps a pending web submission in its panel when another thread opens in an available panel", async () => {
    const { first, second, workspace } = await twoAvailablePanels();
    const page = deferred<never>();
    const request = vi
      .spyOn(obsidian, "requestUrl")
      .mockReturnValue(Object.assign(page.promise, { arrayBuffer: page.promise, json: page.promise, text: page.promise }));
    const draft = "/web https://example.org Summarize the page";
    first.surface.setComposerText(draft);
    try {
      await submitComposerByEnter(first);
      await waitForAsyncWork(() => expect(request).toHaveBeenCalledOnce());
      expect(requiredTextArea(first.containerEl, ".codex-panel__composer-input").value).toBe("");

      await workspace.openThreadInAvailableView("thread-1");

      expect(second.getState()).toMatchObject({ threadId: "thread-1" });
      expect(first.getState()).toEqual({ version: 1 });
    } finally {
      page.reject(new Error("Page unavailable"));
    }
    await waitForAsyncWork(() => expect(requiredTextArea(first.containerEl, ".codex-panel__composer-input").value).toBe(draft));
  });

  it("keeps scoped navigation usable after a failed save and revokes it across A-to-B-to-A replacement", async () => {
    const resume = resumeRequestedThread();
    connectServer.mockReturnValue(connectedClient({ "thread/resume": resume }));
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const view = attachTestPanel(plugin, target);
    const original = currentChatHost(plugin).workspace;
    vi.spyOn(plugin, "saveData").mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    await expect(publishCodexPath(plugin, "codex-next")).rejects.toThrow("disk full");
    expect(plugin.preferences.peek().codexPath).toBe("codex");
    const { viewId } = view.surface.openPanelSnapshot();
    await original.openThreadFromPanel("first", viewId, true);
    expect(view.getState()).toMatchObject({ threadId: "first" });
    await publishCodexPath(plugin, "codex-next");
    expect(plugin.preferences.peek().codexPath).toBe("codex-next");
    await publishCodexPath(plugin, "codex");
    await original.openThreadFromPanel("stale", viewId, true);
    expect(resume.mock.calls.map(([params]) => resumeThreadId(params))).not.toContain("stale");
    await currentChatHost(plugin).workspace.openThreadFromPanel("fresh", viewId, true);
    expect(view.getState()).toMatchObject({ threadId: "fresh" });
  });

  it.each(["replace", "reset"])("keeps static diff presentation workspace-owned during %s", async (action) => {
    const plugin = await pluginWithLeaves([]);
    onTestFinished(() => {
      plugin.runtime.reset();
    });
    const diffLeaf = leaf();
    const diffView = new CodexTurnDiffView({ ...diffLeaf, containerEl: document.createElement("div") } as never);
    diffLeaf.view = diffView;
    const loading = deferred<void>();
    diffLeaf.loadIfDeferred.mockReturnValue(loading.promise);
    Object.assign(plugin.app.workspace, { getLeaf: () => diffLeaf });
    const payload = { threadId: "thread", turnId: "turn", files: ["Snapshot.md"], diff: "@@\n+saved change" };
    const opening = currentChatHost(plugin).workspace.openTurnDiff(payload);
    await vi.waitFor(() => {
      expect(diffLeaf.loadIfDeferred).toHaveBeenCalledOnce();
    });
    if (action === "replace") await publishCodexPath(plugin, "codex-next");
    else {
      plugin.runtime.reset();
      plugin.runtime.initialize();
    }
    loading.resolve();
    await opening;
    expect(diffView.contentEl.textContent?.includes("Snapshot.md")).toBe(action === "replace");
    expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledTimes(action === "replace" ? 1 : 0);
  });

  it("publishes panel status immediately and repairs duplicates only for ownership changes", async () => {
    const first = leaf({ state: { threadId: "same" } });
    const duplicate = leaf({ state: { threadId: "same" } });
    const plugin = await pluginWithLeaves([first, duplicate]);
    const host = currentChatHost(plugin);
    const activity = vi.fn();
    const stop = host.threadActivity.subscribe(activity);
    activity.mockClear();
    host.workspace.notifyPanelActivityChanged("status");
    expect(activity).toHaveBeenCalledOnce();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(duplicate.setViewState).not.toHaveBeenCalled();
    expect(activity).toHaveBeenCalledOnce();

    host.workspace.notifyPanelActivityChanged("ownership");
    host.workspace.notifyPanelActivityChanged("ownership");
    stop();
    expect(duplicate.setViewState).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(duplicate.setViewState).toHaveBeenCalledOnce();
    expect(first.loadIfDeferred).not.toHaveBeenCalled();
    expect(duplicate.loadIfDeferred).not.toHaveBeenCalled();
    plugin.runtime.reset();
  });

  it("waits for the host to activate the threads view", async () => {
    const plugin = await pluginWithLeaves([]);
    const activation = deferred<TestLeaf>();
    const ensureSideLeaf = vi.fn(() => activation.promise);
    Object.assign(plugin.app.workspace, { ensureSideLeaf });
    const activated = vi.fn();

    const opening = plugin.runtime.activateThreadsView().then(activated);

    expect(ensureSideLeaf).toHaveBeenCalledWith(VIEW_TYPE_CODEX_THREADS, "left", { active: true, reveal: true });
    await nextTask();
    expect(activated).not.toHaveBeenCalled();
    activation.resolve(leaf());
    await opening;
    expect(activated).toHaveBeenCalledOnce();
    plugin.runtime.reset();
  });

  it.each(["new", "existing"])("shows the requested diff when a %s leaf finishes loading", async (kind) => {
    const diffLeaf = leaf();
    const plugin = await pluginWithLeaves([], { turnDiffLeaves: kind === "existing" ? [diffLeaf] : [] });
    const getLeaf = vi.fn(() => diffLeaf);
    Object.assign(plugin.app.workspace, { getLeaf });
    const view = new CodexTurnDiffView({ ...diffLeaf, containerEl: document.createElement("div") } as never);
    const load = deferred<void>();
    diffLeaf.loadIfDeferred.mockImplementation(async () => {
      await load.promise;
      diffLeaf.view = view;
    });
    const payload = { threadId: "thread", turnId: "turn", files: ["Note.md"], diff: "@@\n-old\n+replacement" };

    const opening = currentChatHost(plugin).workspace.openTurnDiff(payload);
    await vi.waitFor(() => expect(diffLeaf.loadIfDeferred).toHaveBeenCalled());
    expect(plugin.app.workspace.revealLeaf).not.toHaveBeenCalled();
    expect(getLeaf.mock.calls).toEqual(kind === "new" ? [["tab"]] : []);
    expect(diffLeaf.setViewState.mock.calls).toEqual(kind === "new" ? [[{ type: VIEW_TYPE_CODEX_TURN_DIFF, active: true }]] : []);
    load.resolve();
    await opening;
    expect(view.contentEl.textContent).toContain("Note.md");
    expect(view.contentEl.textContent).toContain("replacement");
    expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledWith(diffLeaf);
    await view.onClose();
    plugin.runtime.reset();
  });

  it("clears an archived thread from open and restored panels and cancels its pending rename in Threads", async () => {
    const record = threadListRecord({ id: "thread-1", name: "Original title" });
    let archived = false;
    const listing = threadListClient(async (readArchived) => (readArchived === archived ? [record] : []));
    connectServer.mockReturnValue(
      connectedClient({
        "thread/list": vi.fn((params: unknown) => listing.request("thread/list", params as ClientRequestParams<"thread/list">)),
        "thread/resume": resumeRequestedThread(),
      }),
    );
    const restored = leaf({ state: { threadId: "thread-1", threadTitle: "Restored" } });
    const matching = leaf();
    const unrelated = leaf();
    const threadsLeaf = leaf();
    const plugin = await pluginWithLeaves([restored, matching, unrelated], { threadsLeaves: [threadsLeaf] });
    const matchingView = attachTestPanel(plugin, matching);
    const unrelatedView = attachTestPanel(plugin, unrelated);
    await matchingView.surface.activateThread(record.id);
    expect(matchingView.getState()).toMatchObject({ threadId: record.id });
    await unrelatedView.setState({ threadId: "other", threadTitle: "Other title" }, {} as never);
    const view = new CodexThreadsView({ ...threadsLeaf, containerEl: document.createElement("div") } as never, plugin.runtime);
    threadsLeaf.view = view;
    onTestFinished(() => view.onClose());
    await view.onOpen();
    const rename = '[aria-label="Rename thread"]';
    await vi.waitFor(() => expect(view.containerEl.querySelector(rename)).not.toBeNull());
    view.containerEl.querySelector<HTMLButtonElement>(rename)?.click();
    await vi.waitFor(() => expect(view.containerEl.querySelector("input")).not.toBeNull());

    archived = true;
    threadFacts(plugin).apply({ type: "thread-archived", threadId: record.id });
    await vi.waitFor(() => expect(view.containerEl.querySelector(".codex-panel-threads__row")).toBeNull());
    expect(matchingView.getState()).toEqual({ version: 1 });
    expect(unrelatedView.getState()).toMatchObject({ threadId: "other", threadTitle: "Other title" });
    expect(restored.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_CODEX_PANEL, state: { version: 1 } });
    for (const panel of [restored, matching, unrelated]) expect(panel.detach).not.toHaveBeenCalled();

    archived = false;
    threadFacts(plugin).apply({ type: "thread-unarchived", threadId: record.id });
    await view.refresh();
    await vi.waitFor(() => expect(view.containerEl.querySelector(rename)).not.toBeNull());
    expect(view.containerEl.querySelector("input")).toBeNull();
  });

  it("publishes rename and delayed toolbar Pin notifications across catalogs and panels", async () => {
    const moved = deferred<object>();
    const move = vi.fn(() => moved.promise);
    const listClient = threadListClient(async (archived) =>
      archived
        ? [threadListRecord({ id: "archived" })]
        : [threadListRecord({ id: "unrelated", name: "Other thread" }), threadListRecord({ id: "thread-1" })],
    );
    const client = connectedClient({
      "thread/list": vi.fn((params: unknown) => listClient.request("thread/list", params as ClientRequestParams<"thread/list">)),
      "thread/section/move": move,
      "thread/resume": resumeRequestedThread(),
    });
    connectServer.mockReturnValue(client);
    const firstLeaf = leaf();
    const secondLeaf = leaf();
    const plugin = await pluginWithLeaves([firstLeaf, secondLeaf]);
    const first = chatView(CodexChatView, firstLeaf, plugin.runtime);
    const second = chatView(CodexChatView, secondLeaf, plugin.runtime);
    firstLeaf.view = first;
    secondLeaf.view = second;
    try {
      await first.onOpen();
      await first.surface.activateThread("thread-1");
      const catalog = threadCatalog(plugin);
      const archivedCatalog = plugin.runtime.settingTabHost().resources.threadCatalog;
      await catalog.fetchActiveThreads();
      await archivedCatalog.refreshArchivedThreads();
      await second.setState({ threadId: "unrelated", threadTitle: "Other thread" }, {} as never);
      threadFacts(plugin).apply({ type: "thread-renamed", threadId: "thread-1", name: "Renamed thread" });
      expect(first.getDisplayText()).toContain("Renamed thread");
      expect(second.getState()).toMatchObject({ threadId: "unrelated", threadTitle: "Other thread" });

      first.containerEl.querySelector<HTMLButtonElement>('[aria-label="Show thread list"]')?.click();
      const pinSelector = '.codex-panel__thread-row--selected [aria-label="Pin thread"]';
      await vi.waitFor(() => expect(first.containerEl.querySelector(pinSelector)).not.toBeNull());
      first.containerEl.querySelector<HTMLButtonElement>(pinSelector)?.click();
      await waitForAsyncWork(() => expect(move).toHaveBeenCalledOnce());
      expect(client.request).toHaveBeenCalledWith("thread/section/move", {
        threadId: "thread-1",
        sectionId: "01984de2-8f74-7c91-a3b2-5c5e937cf318",
      });
      await first.surface.activateThread("thread-2");
      moved.resolve({});
      await nextTask();
      expect(catalog.activeThreadsSnapshot()?.find((row) => row.id === "thread-1")?.isPinned).not.toBe(true);
      transport.emitLine({
        method: "thread/section/changed",
        params: { threadId: "thread-1", sectionId: "01984de2-8f74-7c91-a3b2-5c5e937cf318" },
      });
      await vi.waitFor(() =>
        expect(catalog.activeThreadsSnapshot()?.find((row) => row.id === "thread-1")).toMatchObject({ isPinned: true }),
      );

      expect(catalog.activeThreadsSnapshot()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "thread-1", name: "Renamed thread", isPinned: true }),
          expect.objectContaining({ id: "unrelated", name: "Other thread" }),
        ]),
      );
      expect(catalog.activeThreadsSnapshot()?.find((row) => row.id === "unrelated")?.isPinned).not.toBe(true);
      expect(archivedCatalog.archivedThreadsSnapshot()).toMatchObject([{ id: "archived", name: null }]);
      expect(second.getState()).toMatchObject({ threadId: "unrelated", threadTitle: "Other thread" });
      expect(first.surface.openPanelSnapshot().threadId).toBe("thread-2");
      first.containerEl.querySelector<HTMLButtonElement>('[aria-label="Show thread list"]')?.click();
      await vi.waitFor(() => expect(first.containerEl.querySelector('[aria-label="Unpin thread"]')).not.toBeNull());
    } finally {
      await first.onClose();
      await second.onClose();
      plugin.runtime.reset();
    }
  });

  it("keeps shared thread list refreshes separate across app-server cache contexts", async () => {
    const firstThreads = deferred<ReturnType<typeof threadListRecord>[]>();
    const plugin = await pluginWithLeaves([]);
    await publishCodexPath(plugin, "codex-a");
    connectServer.mockImplementation((codexPath: string) =>
      threadListClient(() => (codexPath === "codex-a" ? firstThreads.promise : Promise.resolve([threadListRecord({ id: "second" })]))),
    );

    const first = threadCatalog(plugin).refreshActiveThreads();
    await nextTask();
    await publishCodexPath(plugin, "codex-b");
    await expect(first).rejects.toThrow("Codex execution runtime is no longer active.");
    const second = threadCatalog(plugin).refreshActiveThreads();
    await nextTask();

    expect(connectServer).toHaveBeenCalledTimes(2);
    expect(connectServer).toHaveBeenNthCalledWith(1, "codex-a", "/vault");
    expect(connectServer).toHaveBeenNthCalledWith(2, "codex-b", "/vault");
    await second;
    expect(threadCatalog(plugin).activeThreadsSnapshot()).toMatchObject([{ id: "second" }]);

    firstThreads.resolve([threadListRecord({ id: "first" })]);
    await nextTask();
    expect(threadCatalog(plugin).activeThreadsSnapshot()).toMatchObject([{ id: "second" }]);
    await publishCodexPath(plugin, "codex-a");
    expect(threadCatalog(plugin).activeThreadsSnapshot()).toBeNull();
  });

  it("applies external preferences before saving a queued edit from the settings tab", async () => {
    const plugin = await pluginWithLeaves([]);
    const registerTab = vi.spyOn(plugin, "addSettingTab");
    const read = vi.spyOn(plugin, "loadData").mockResolvedValue(plugin.preferences.peek());
    await plugin.onload();
    onTestFinished(() => plugin.onunload());
    const tab = registerTab.mock.calls[0]?.[0];
    if (!(tab instanceof CodexPanelSettingTab)) throw new Error("Expected the registered Panel settings tab");
    const external = deferred<unknown>();
    read.mockReturnValueOnce(external.promise);
    const write = vi.spyOn(plugin, "saveData");
    const reload = plugin.onExternalSettingsChange();
    const edit = tab.setControlValue("showToolbar", false);
    external.resolve({ ...plugin.preferences.peek(), codexPath: "  external-codex  ", sendShortcut: "mod-enter" });
    await Promise.all([reload, edit]);
    expect(write).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        codexPath: "external-codex",
        sendShortcut: "mod-enter",
        showToolbar: false,
      }),
    );
    expect(currentChatHost(plugin).appServerContext.codexPath).toBe("external-codex");
    expect(tab.getControlValue("showToolbar")).toBe(false);
  });

  it("persists the new context before restarting its runtime", async () => {
    const plugin = await pluginWithLeaves([]);
    const firstContext = currentChatHost(plugin).appServerContext;
    const save = deferred<void>();
    const saveSettings = vi.spyOn(plugin, "saveData").mockReturnValue(save.promise);

    const publication = plugin.runtime.settingTabHost().publishSettings({ ...plugin.preferences.peek(), codexPath: "codex-next" });
    await Promise.resolve();

    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ codexPath: "codex-next" }));
    expect(plugin.preferences.peek().codexPath).toBe(firstContext.codexPath);
    expect(currentChatHost(plugin).appServerContext).toEqual(firstContext);

    save.resolve(undefined);
    await publication;

    expect(plugin.preferences.peek().codexPath).toBe("codex-next");
    expect(currentChatHost(plugin).appServerContext).toEqual({ codexPath: "codex-next", vaultPath: "/vault" });
  });

  it("automatically connects an empty panel after correcting an executable that failed on startup", async () => {
    notices.length = 0;
    const client = connectedClient();
    failInitialExecutable(client);
    const panelLeaf = leaf();
    const plugin = await pluginWithLeaves([panelLeaf]);
    const view = attachTestPanel(plugin, panelLeaf);
    try {
      await view.onOpen();
      await vi.waitFor(() => expect(view.containerEl.textContent).toContain("Obsidian could not start Codex"));
      expect(client.request).not.toHaveBeenCalled();
      expect(notices).toContain("Codex app-server connection failed.");

      await publishCodexPath(plugin, "corrected-codex");
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledWith("config/read", expect.anything()));

      expect(connectServer).toHaveBeenCalledWith("corrected-codex", "/vault");
      expect(view.containerEl.textContent).not.toContain("Obsidian could not start Codex");
      expect(view.getState()).toEqual({ version: 1 });
    } finally {
      notices.length = 0;
    }
  });

  it("automatically resumes the foreground restored thread after correcting a failed executable", async () => {
    notices.length = 0;
    const client = connectedClient({
      "thread/resume": resumeRequestedThread(),
      "thread/turns/list": vi.fn().mockResolvedValue({ data: [completedTurn("saved-turn")], nextCursor: null }),
    });
    failInitialExecutable(client);
    const leaves: TestLeaf[] = [];
    const plugin = await pluginWithLeaves(leaves);
    const foregroundLeaf = leaf();
    const backgroundLeaf = leaf();
    const foreground = chatView(CodexChatView, foregroundLeaf, plugin.runtime);
    const background = chatView(CodexChatView, backgroundLeaf, plugin.runtime);
    foregroundLeaf.view = foreground;
    backgroundLeaf.view = background;
    leaves.push(foregroundLeaf, backgroundLeaf);
    (plugin.app.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>).mockReturnValue(foreground);
    try {
      await foreground.setState({ threadId: "foreground", threadTitle: "Saved foreground" }, {} as never);
      await background.setState({ threadId: "background", threadTitle: "Saved background" }, {} as never);
      await foreground.onOpen();
      await background.onOpen();
      plugin.runtime.activeWorkspaceLeafChanged(foregroundLeaf as never);
      await vi.waitFor(() => expect(foreground.containerEl.textContent).toContain("Obsidian could not start Codex"));
      expect(foreground.getState()).toMatchObject({ threadId: "foreground", threadTitle: "Saved foreground" });

      await publishCodexPath(plugin, "corrected-codex");
      await vi.waitFor(() => {
        const roles = [...foreground.containerEl.querySelectorAll(".codex-panel__stream-item-role")].map((element) => element.textContent);
        expect(roles).toEqual(["You", "Codex"]);
      });

      expect(connectServer).toHaveBeenCalledWith("corrected-codex", "/vault");
      expect(foreground.getState()).toMatchObject({ threadId: "foreground" });
      expect(background.getState()).toMatchObject({ threadId: "background", threadTitle: "Saved background" });
      expect(client.request.mock.calls.filter(([method]) => method === "thread/resume")).toEqual([
        ["thread/resume", expect.objectContaining({ threadId: "foreground" })],
      ]);
      expect(client.request).toHaveBeenCalledWith("thread/turns/list", expect.objectContaining({ threadId: "foreground" }));
      expect(foreground.containerEl.textContent).not.toContain("Obsidian could not start Codex");
    } finally {
      await foreground.onClose();
      await background.onClose();
      plugin.runtime.reset();
      notices.length = 0;
    }
  });

  it.each(["resolve", "reject"] as const)(
    "ignores a pending old initialization that later %ss after the executable is corrected",
    async (outcome) => {
      notices.length = 0;
      const oldInitialization = deferred<ReturnType<typeof connectedClient>>();
      const nextClient = connectedClient();
      const oldClient = connectedClient();
      connectServer.mockImplementation((path: string) => (path === "codex" ? oldInitialization.promise : nextClient));
      const panelLeaf = leaf();
      const plugin = await pluginWithLeaves([panelLeaf]);
      const view = attachTestPanel(plugin, panelLeaf);
      try {
        await view.onOpen();
        await vi.waitFor(() => expect(connectServer).toHaveBeenCalledWith("codex", "/vault"));
        await publishCodexPath(plugin, "corrected-codex");
        await vi.waitFor(() => expect(nextClient.request).toHaveBeenCalledWith("config/read", expect.anything()));
        if (outcome === "resolve") {
          oldInitialization.resolve(oldClient);
        } else {
          oldInitialization.reject(new Error("late old startup failure"));
        }
        await nextTask();

        expect(view.containerEl.textContent).not.toContain("Could not connect to Codex");
        expect(notices).not.toContain("Codex app-server connection failed.");
        view.surface.setComposerText("Continue after correcting the executable");
        await submitComposerByEnter(view);
        await vi.waitFor(() =>
          expect(nextClient.request).toHaveBeenCalledWith("turn/start", expect.objectContaining({ threadId: "thread-new" })),
        );
        expect(oldClient.request).not.toHaveBeenCalled();
      } finally {
        notices.length = 0;
      }
    },
  );

  it.each([{ showToolbar: false }, { codexPath: "codex-next" }])(
    "rejects late completion and new saves from a retired settings tab (%j)",
    async (changes) => {
      const plugin = await pluginWithLeaves([]);
      const host = plugin.runtime.settingTabHost();
      const original = { ...plugin.preferences.peek() };
      const candidate = { ...original, ...changes };
      const write = deferred<void>();
      const save = vi.spyOn(plugin, "saveData").mockReturnValue(write.promise);
      const pending = host.publishSettings(candidate);
      expect(save).toHaveBeenCalledExactlyOnceWith(candidate);
      plugin.runtime.reset();
      plugin.runtime.initialize();
      await expect(host.publishSettings(candidate)).rejects.toThrow("runtime reset");
      write.resolve();
      await expect(pending).rejects.toThrow("runtime reset");
      expect(save).toHaveBeenCalledOnce();
      expect(plugin.preferences.peek()).toEqual(original);
      expect(currentChatHost(plugin).appServerContext.codexPath).toBe(original.codexPath);
      plugin.runtime.reset();
    },
  );

  it("does not publish a replacement after a synchronous reset during view detachment", async () => {
    let plugin!: CodexPanelPlugin;
    let detached = false;
    const attachRuntime = vi.fn();
    const runtimeView = Object.assign(Object.create(CodexChatView.prototype), {
      attachRuntime,
      detachRuntime: vi.fn(() => {
        if (detached) return Promise.resolve();
        detached = true;
        plugin.runtime.reset();
        return Promise.reject(new Error("cleanup failed"));
      }),
      isRuntimeAttached: () => !detached,
    }) as ChatRuntimeView;
    const runtimeLeaf = leaf();
    runtimeLeaf.view = runtimeView;
    plugin = await pluginWithLeaves([runtimeLeaf]);
    plugin.runtime.attachChatView(runtimeView);
    attachRuntime.mockClear();

    await expect(publishCodexPath(plugin, "codex-next")).rejects.toThrow("runtime reset");

    expect(plugin.preferences.peek().codexPath).toBe("codex");
    expect(attachRuntime).not.toHaveBeenCalled();
  });

  it.each([
    { action: "reset", removed: true, stage: "fork" },
    { action: "replace", removed: false, stage: "start" },
  ] as const)(
    "retires its context without interrupting temporary work ($action, prior close=$removed, $stage)",
    async ({ action, removed, stage }) => {
      const forked = deferred<unknown>();
      const started = deferred<unknown>();
      const original = connectedClient({
        ...(stage === "fork" ? { "thread/fork": vi.fn(() => forked.promise) } : {}),
        ...(stage === "start" ? { "turn/start": vi.fn(() => started.promise) } : {}),
      });
      connectServer.mockReturnValueOnce(original).mockImplementation(() => connectedClient());
      const leaves: TestLeaf[] = [];
      const plugin = await pluginWithLeaves(leaves);
      const panelLeaf = leaf();
      const view = attachTestPanel(plugin, panelLeaf);
      leaves.push(panelLeaf);
      await view.onOpen();
      const opening = view.surface.applyForkDraft(sideChatDraft("source", "Source"), "A side question");
      await vi.waitFor(() =>
        expect(original.request).toHaveBeenCalledWith(stage === "fork" ? "thread/fork" : "turn/start", expect.anything()),
      );
      const originalTransport = transport;
      const closing = removed ? view.onClose() : null;
      if (removed) leaves.length = 0;
      if (action === "replace") await publishCodexPath(plugin, "codex-next");
      else plugin.runtime.reset();
      expect(originalTransport.isRunning()).toBe(false);
      const replacementSnapshot = action === "replace" ? view.surface.openPanelSnapshot() : null;
      const requestCount = original.request.mock.calls.length;
      if (stage === "fork") forked.resolve({ thread: threadListRecord({ id: "late-side" }) });
      else started.resolve({ turn: { id: "late-turn" } });
      await closing;
      await expect(opening).resolves.toBe(false);
      expect(action === "replace" ? view.surface.openPanelSnapshot() : null).toEqual(replacementSnapshot);
      expect(original.request.mock.calls.length).toBe(requestCount);
      expect(original.request.mock.calls.some(([method]) => method === "turn/interrupt")).toBe(false);
      expect(plugin.preferences.peek().codexPath).toBe(action === "replace" ? "codex-next" : "codex");
      expect(view.isRuntimeAttached()).toBe(action === "replace" && !removed);
    },
  );

  it("shows threads from the replacement executable in every open Threads view", async () => {
    const leaves = [leaf(), leaf()];
    const plugin = await pluginWithLeaves([], { threadsLeaves: leaves });
    connectServer.mockImplementation((path: string) =>
      threadListClient(async () => [threadListRecord({ id: path, name: `From ${path}` })]),
    );
    const views = leaves.map((target) => {
      const view = new CodexThreadsView({ ...target, containerEl: document.createElement("div") } as never, plugin.runtime);
      target.view = view;
      onTestFinished(() => view.onClose());
      return view;
    });
    await Promise.all(views.map((view) => view.onOpen()));
    const titles = () => views.map((view) => view.containerEl.querySelector(".codex-panel-threads__row-title")?.textContent);
    await vi.waitFor(() => expect(titles()).toEqual(["From codex", "From codex"]));

    await publishCodexPath(plugin, "codex-next");
    await vi.waitFor(() => expect(titles()).toEqual(["From codex-next", "From codex-next"]));
  });

  it("closes existing rewrites and sends the next request through the replacement runtime", async () => {
    const plugin = await pluginWithLeaves([]);
    const generate = plugin.runtime.generateSelectionRewrite;
    const runner = vi.spyOn(structuredTurn, "runEphemeralStructuredTurn").mockResolvedValue('{"replacementText":"updated"}');
    const pathsAtClose: string[] = [];
    const closeAll = vi.fn(() => {
      pathsAtClose.push(plugin.preferences.peek().codexPath);
    });
    plugin.runtime.setSelectionRewriteController({ closeAll });

    await publishCodexPath(plugin, "codex-next");

    expect(pathsAtClose).toEqual(["codex"]);
    await expect(
      generate({
        prompt: "Rewrite this",
        onProgress: vi.fn(),
        runtimeSettings: plugin.preferences.peek(),
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("updated");
    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({ codexPath: "codex-next", cwd: "/vault" }),
      expect.objectContaining({ prompt: expect.stringContaining("Rewrite this") }),
    );
  });

  it("updates open panels from saved preferences while retaining a local conversation choice", async () => {
    connectServer.mockReturnValue(connectedClient());
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const view = chatView(CodexChatView, target, plugin.runtime);
    target.view = view;
    onTestFinished(async () => {
      await view.onClose();
      plugin.runtime.reset();
    });
    await view.onOpen();
    const tab = plugin.runtime.settingTabHost();
    expect(view.containerEl.querySelector(".codex-panel__toolbar")).not.toBeNull();
    await tab.publishSettings({ ...plugin.preferences.peek(), showToolbar: false, newConversationsEphemeral: true });
    const toggle = (label: string) => view.containerEl.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    await waitForAsyncWork(() => {
      expect(view.containerEl.querySelector(".codex-panel__toolbar")).toBeNull();
      expect(toggle("Use regular conversation")).not.toBeNull();
    });
    toggle("Use regular conversation")?.click();
    await tab.publishSettings({ ...plugin.preferences.peek(), archiveExportEnabled: true });
    await waitForAsyncWork(() => expect(toggle("Use temporary conversation")).not.toBeNull());
  });
});

function resumeThreadId(params: unknown): string {
  return (params as ClientRequestParams<"thread/resume">).threadId;
}

function resumeRequestedThread(respond = (id: string) => Promise.resolve(resumedThread(id))) {
  return vi.fn((params: unknown) => respond(resumeThreadId(params)));
}

function conversationRoles(target: TestLeaf) {
  return target.view instanceof CodexChatView ? textContents(target.view.contentEl, ".codex-panel__stream-item-role") : [];
}

async function twoAvailablePanels() {
  const firstLeaf = leaf();
  const secondLeaf = leaf();
  const plugin = await pluginWithLeaves([firstLeaf, secondLeaf]);
  const first = attachTestPanel(plugin, firstLeaf);
  const second = attachTestPanel(plugin, secondLeaf);
  await first.onOpen();
  return { first, second, workspace: currentChatHost(plugin).workspace };
}

function attachTestPanel(plugin: CodexPanelPlugin, target: TestLeaf) {
  const view = chatView(CodexChatView, target, plugin.runtime);
  target.view = view;
  onTestFinished(async () => {
    await view.onClose();
    plugin.runtime.reset();
  });
  return view;
}

function failInitialExecutable(client: ReturnType<typeof connectedClient>): void {
  connectServer.mockImplementation((codexPath: string) => {
    if (codexPath === "codex") transport.emitError(Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" }));
    return client;
  });
}
