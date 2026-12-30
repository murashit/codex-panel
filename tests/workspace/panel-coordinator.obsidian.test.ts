// @vitest-environment jsdom
import { ItemView } from "obsidian";
import { describe, expect, it, vi } from "vitest";
import { VIEW_TYPE_CODEX_PANEL } from "../../src/constants";
import type { ForkDraftPreparation } from "../../src/features/chat/application/threads/fork-draft";
import { sideChatDraft } from "../../src/features/chat/application/threads/fork-draft";
import { ThreadTranscript } from "../../src/features/chat/domain/thread-stream/transcript";
import { CodexChatView } from "../../src/features/chat/host/view.obsidian";
import { sessionFixture } from "../features/chat/support/state";
import { deferred, expectPending } from "../support/async";
import { installObsidianDomShims } from "../support/dom";
import { chatView, leaf, pluginWithLeaves } from "../support/plugin-fixtures";
import { panels } from "./panel-coordinator.fixture";

installObsidianDomShims();

describe("WorkspacePanelCoordinator", () => {
  it.each(["tab group", "mobile drawer"])("appends a new panel to its existing right sidebar %s", async (parent) => {
    const existing = leaf();
    const leaves = [existing];
    const plugin = await pluginWithLeaves(leaves);
    if (parent === "mobile drawer") existing.parent = plugin.app.workspace.rightSplit;
    existing.getRoot.mockReturnValue(plugin.app.workspace.rightSplit);
    const next = leaf();
    const view = chatView(CodexChatView, next);
    installLeafView(next, view, leaves);
    vi.spyOn(view.surface, "connect").mockResolvedValue(undefined);
    const append = plugin.app.workspace.createLeafInParent as ReturnType<typeof vi.fn>;
    append.mockReturnValue(next);

    expect(await plugin.runtime.activateNewPanel()).toBe(view);
    expect(append).toHaveBeenCalledExactlyOnceWith(existing.parent, Number.MAX_SAFE_INTEGER);
    expect(append.mock.contexts[0]).toBe(plugin.app.workspace);
    expect(leaves).toEqual([existing, next]);
    plugin.runtime.reset();
  });

  it("drops a scoped selection after empty-leaf creation without persisting its thread", async () => {
    const target = leaf();
    const leaves: ReturnType<typeof leaf>[] = [];
    const plugin = await pluginWithLeaves(leaves);
    const view = chatView(CodexChatView, target);
    const activated = vi.spyOn(view.surface, "activateThread").mockResolvedValue(true);
    const pending = deferred();
    target.setViewState.mockImplementation(async () => {
      target.view = view;
      leaves.push(target);
      await pending.promise;
    });
    (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValue(target);
    const controller = new AbortController();
    const scoped = panels(plugin).forRuntime(controller.signal);
    const opening = scoped.openThreadInNewView("old-thread");
    await vi.waitFor(() => {
      expect(target.setViewState).toHaveBeenCalledOnce();
    });
    controller.abort();
    pending.resolve();
    await opening;
    expect(target.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_CODEX_PANEL, active: false, state: { version: 1 } });
    expect(activated).not.toHaveBeenCalled();
    expect(target.detach).not.toHaveBeenCalled();
    plugin.runtime.reset();
  });

  it("keeps thread opens independent while the first panel materializes", async () => {
    const first = leaf();
    const second = leaf();
    const leaves: ReturnType<typeof leaf>[] = [];
    const plugin = await pluginWithLeaves(leaves);
    const firstView = chatView(CodexChatView, first);
    const secondView = chatView(CodexChatView, second);
    const pending = deferred();
    const firstActivation = vi.spyOn(firstView.surface, "activateThread").mockResolvedValue(true);
    const secondActivation = vi.spyOn(secondView.surface, "activateThread").mockResolvedValue(true);
    first.setViewState.mockImplementation(async () => {
      first.view = firstView;
      leaves.push(first);
      await pending.promise;
    });
    installLeafView(second, secondView, leaves);
    (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValueOnce(first).mockReturnValueOnce(second);
    const coordinator = panels(plugin);
    const one = coordinator.openThreadInNewView("one");
    await vi.waitFor(() => {
      expect(first.setViewState).toHaveBeenCalledOnce();
    });
    await coordinator.openThreadInAvailableView("two");
    expect(secondActivation).toHaveBeenCalledWith("two", { focus: false });
    await expectPending(one);
    pending.resolve();
    await one;
    expect(firstActivation).toHaveBeenCalledTimes(1);
    expect(firstActivation).toHaveBeenCalledWith("one", { focus: false });
    plugin.runtime.reset();
  });

  it("records focus on activation while snapshot reads stay passive", async () => {
    const restored = leaf({ state: { threadId: "same" } });
    const active = leaf();
    const view = chatView(CodexChatView, active);
    active.view = view;
    await view.setState({ threadId: "same" }, { history: false });
    const independent = leaf({ state: { threadId: "other" } });
    const plugin = await pluginWithLeaves([restored, independent, active]);
    const activeView = plugin.app.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>;
    activeView.mockReturnValue(active.view);
    const coordinator = panels(plugin);
    expect(coordinator.getOpenPanelSnapshots()).toMatchObject([
      { threadId: "other", lastFocused: false, turnBusy: false, pending: false },
      { threadId: "same", lastFocused: true },
    ]);
    activeView.mockReturnValue(null);
    expect(coordinator.getOpenPanelSnapshots()).toMatchObject([
      { threadId: "other", lastFocused: false },
      { threadId: "same", lastFocused: false },
    ]);
    for (const target of [restored, independent, active]) {
      expect(target.detach).not.toHaveBeenCalled();
      expect(target.setViewState).not.toHaveBeenCalled();
      expect(target.loadIfDeferred).not.toHaveBeenCalled();
    }

    vi.spyOn((active.view as CodexChatView).surface, "activateThread").mockResolvedValue(true);
    coordinator.activeLeafChanged(active as never);
    expect(coordinator.getOpenPanelSnapshots()).toMatchObject([
      { threadId: "other", lastFocused: false },
      { threadId: "same", lastFocused: true },
    ]);
  });

  it.each([true, false])("preserves full restoration when repair is requested %s first", async (repairFirst) => {
    const restored = leaf({ state: { threadId: "one" } });
    const coordinator = panels(await pluginWithLeaves([restored]));
    coordinator.scheduleWorkspacePanelReconcile({ restore: !repairFirst });
    coordinator.scheduleWorkspacePanelReconcile({ restore: repairFirst });
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(restored.loadIfDeferred).toHaveBeenCalledOnce();
  });

  it("repairs a duplicate once when the host reports another layout change during the write", async () => {
    const first = leaf({ state: { threadId: "shared" } });
    const owner = chatView(CodexChatView, first);
    first.view = owner;
    await owner.setState({ threadId: "shared" }, { history: false });
    const duplicate = leaf({ state: { threadId: "shared" } });
    const coordinator = panels(await pluginWithLeaves([first, duplicate]));
    duplicate.setViewState.mockImplementationOnce(async (next: ReturnType<typeof duplicate.getViewState>) => {
      coordinator.reconcileWorkspacePanels(null, "repair");
      duplicate.getViewState.mockReturnValue(next);
    });
    coordinator.reconcileWorkspacePanels(null, "repair");
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(first.getViewState().state).toMatchObject({ threadId: "shared" });
    expect(duplicate.getViewState().state).toEqual({ version: 1 });
    expect(duplicate.setViewState).toHaveBeenCalledOnce();
  });

  it("suppresses outstanding restoration writes and allows an independent repair after failure", async () => {
    const first = leaf({ state: { threadId: "same" } });
    const owner = chatView(CodexChatView, first);
    first.view = owner;
    await owner.setState({ threadId: "same" }, { history: false });
    const duplicate = leaf({ state: { threadId: "same" } });
    const write = deferred();
    duplicate.setViewState.mockReturnValueOnce(write.promise);
    const coordinator = panels(await pluginWithLeaves([first, duplicate]));
    coordinator.reconcileWorkspacePanels();
    coordinator.reconcileWorkspacePanels();
    expect(duplicate.setViewState).toHaveBeenCalledOnce();
    expect(duplicate.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_CODEX_PANEL, state: { version: 1 } });
    write.reject(new Error("Host write failed"));
    await write.promise.catch(() => undefined);
    expect(coordinator.getOpenPanelSnapshots()).toHaveLength(1);
    expect(duplicate.setViewState).toHaveBeenCalledOnce();
    coordinator.reconcileWorkspacePanels();
    expect(duplicate.setViewState).toHaveBeenCalledTimes(2);
  });

  it("creates and connects a side panel when no panel is available", async () => {
    const { plugin, view, connect, focus } = await sidePanelFixture();

    const activated = await panels(plugin).activateView();

    expect(activated).toBe(view);
    expect(plugin.app.workspace.ensureSideLeaf).toHaveBeenCalledWith(VIEW_TYPE_CODEX_PANEL, "right", {
      active: false,
      reveal: false,
    });
    expect(connect).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledWith({ force: true });
  });

  it.each(["open", "new chat"] as const)("uses the restored recent panel for %s with another panel available", async (command) => {
    const restored = leaf({ state: { threadId: "saved" } });
    const other = await materializedPanel("independent");
    const leaves = [other.panelLeaf, restored];
    const plugin = await pluginWithLeaves(leaves);
    const view = chatView(CodexChatView, restored);
    const connecting = deferred();
    const connect = vi.spyOn(view.surface, "connect").mockReturnValue(connecting.promise);
    const hydrate = vi.spyOn(view.surface, "activateThread").mockResolvedValue(true);
    const start = vi.spyOn(view.surface, "startNewThread").mockResolvedValue(undefined);
    const focus = vi.spyOn(view.surface, "focusComposer");
    vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(restored as never);
    vi.mocked(plugin.app.workspace.revealLeaf).mockImplementation(async (target) => {
      if (target === (restored as unknown)) restored.view = view;
    });
    const coordinator = panels(plugin);
    const opening = command === "open" ? coordinator.activateView() : coordinator.startNewChat();
    await vi.waitFor(() => expect(connect).toHaveBeenCalled());
    expect(focus).not.toHaveBeenCalled();
    connecting.resolve();
    await opening;
    expect(hydrate).toHaveBeenCalledWith(undefined, { focus: false });
    expect(start.mock.calls.length > 0).toBe(command === "new chat");
    expect(focus).toHaveBeenCalledWith({ force: true });
    expect(other.activateThread).not.toHaveBeenCalled();
  });

  it("leaves a retired session alone when its connection settles", async () => {
    const panel = leaf();
    const plugin = await pluginWithLeaves([panel]);
    const view = chatView(CodexChatView, panel);
    panel.view = view;
    const connecting = deferred();
    const connect = vi.spyOn(view.surface, "connect").mockReturnValue(connecting.promise);
    const hydrate = vi.spyOn(view.surface, "activateThread");
    const focus = vi.spyOn(view.surface, "focusComposer");
    const opening = panels(plugin).activateView();
    await vi.waitFor(() => expect(connect).toHaveBeenCalled());
    await view.detachRuntime();
    plugin.runtime.attachChatView(view);
    connecting.resolve();
    await expect(opening).resolves.toBeNull();
    expect(hydrate).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it("does not connect a panel that was replaced during reveal", async () => {
    const { leaves, plugin, connect, focus } = await sidePanelFixture();
    (plugin.app.workspace.revealLeaf as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      leaves.splice(0, 1);
    });

    await expect(panels(plugin).activateView()).resolves.toBeNull();

    expect(connect).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });

  it.each(["open", "closed"])("retries a failed panel load only in an open workspace (%s)", async (state) => {
    const restored = leaf({ state: { threadId: "recoverable" } });
    const plugin = await pluginWithLeaves([restored]);
    const lifetime = new AbortController();
    const coordinator = panels(plugin, lifetime);
    const pending = deferred();
    const view = chatView(CodexChatView, restored);
    const activate = vi.spyOn(view.surface, "activateThread").mockResolvedValue(true);
    restored.loadIfDeferred.mockReturnValueOnce(pending.promise).mockImplementationOnce(async () => {
      restored.view = view;
    });

    coordinator.reconcileWorkspacePanels(null, "restore");
    expect(restored.loadIfDeferred).toHaveBeenCalledOnce();
    pending.reject(new Error("Transient host failure"));
    await pending.promise.catch(() => undefined);
    if (state === "closed") lifetime.abort();
    coordinator.reconcileWorkspacePanels(null, "restore");
    await Promise.resolve();

    expect(restored.loadIfDeferred).toHaveBeenCalledTimes(state === "closed" ? 1 : 2);
    if (state === "closed") {
      plugin.runtime.reset();
      return;
    }
    expect(restored.view).toBe(view);
    coordinator.activeLeafChanged(restored as never);
    expect(activate).toHaveBeenCalledWith(undefined, { focus: false });
    plugin.runtime.reset();
  });

  it("restores the active deferred panel before the recent sidebar panel and keeps its claim on the thread", async () => {
    const duplicate = leaf({ state: { threadId: "saved" } });
    const active = leaf({ state: { threadId: "saved" } });
    active.view = Object.create(ItemView.prototype);
    const recent = await materializedPanel("other");
    const plugin = await pluginWithLeaves([duplicate, active, recent.panelLeaf]);
    const coordinator = panels(plugin);
    const view = chatView(CodexChatView, active);
    await view.setState(active.getViewState().state, { history: false });
    const activate = vi.spyOn(view.surface, "activateThread").mockResolvedValue(true);
    active.loadIfDeferred.mockImplementation(async () => {
      active.view = view;
    });
    vi.mocked(plugin.app.workspace.getActiveViewOfType).mockImplementation((type) => (active.view instanceof type ? active.view : null));
    vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(recent.panelLeaf as never);

    coordinator.reconcileWorkspacePanels(null, "restore");
    await vi.waitFor(() => expect(activate).toHaveBeenCalledOnce());
    expect(duplicate.setViewState).toHaveBeenCalledOnce();
    expect(active.setViewState).not.toHaveBeenCalled();
    expect(recent.activateThread).not.toHaveBeenCalled();
    expect(coordinator.getOpenPanelSnapshots().find((panel) => panel.lastFocused)?.threadId).toBe("saved");
    plugin.runtime.reset();
  });

  it.each(["still selected", "new selection", "reset"] as const)(
    "uses the current foreground when a restored panel finishes loading (%s)",
    async (outcome) => {
      const restored = leaf({ state: { threadId: "restored" } });
      const restoredView = chatView(CodexChatView, restored);
      await restoredView.setState(restored.getViewState().state, { history: false });
      const activate = vi.spyOn(restoredView.surface, "activateThread").mockResolvedValue(true);
      const other = await materializedPanel("other");
      const plugin = await pluginWithLeaves([restored, other.panelLeaf]);
      const lifetime = new AbortController();
      const coordinator = panels(plugin, lifetime);
      const loading = deferred();
      restored.loadIfDeferred.mockImplementation(async () => {
        await loading.promise;
        restored.view = restoredView;
      });
      vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(restored as never);
      coordinator.reconcileWorkspacePanels(null, "restore");

      if (outcome === "new selection") {
        vi.mocked(plugin.app.workspace.getActiveViewOfType).mockReturnValue(other.panelLeaf.view as CodexChatView);
        coordinator.activeLeafChanged(other.panelLeaf as never);
      } else if (outcome === "reset") {
        lifetime.abort();
        coordinator.reset();
        vi.mocked(plugin.app.workspace.getMostRecentLeaf).mockReturnValue(null);
      }
      loading.resolve();
      await restored.loadIfDeferred.mock.results[0]?.value;
      expect(activate).toHaveBeenCalledTimes(outcome === "still selected" ? 1 : 0);
      const focused = coordinator.getOpenPanelSnapshots().find((panel) => panel.lastFocused);
      const expectedFocus = { "still selected": "restored", "new selection": "other", reset: undefined };
      expect(focused?.threadId).toBe(expectedFocus[outcome]);
      plugin.runtime.reset();
    },
  );

  it("deduplicates concurrent restored-panel loads for each leaf", async () => {
    const firstLeaf = leaf({ state: { threadId: "first" } });
    const secondLeaf = leaf({ state: { threadId: "second" } });
    const firstLoad = deferred();
    const secondLoad = deferred();
    firstLeaf.loadIfDeferred.mockReturnValue(firstLoad.promise);
    secondLeaf.loadIfDeferred.mockReturnValue(secondLoad.promise);
    const plugin = await pluginWithLeaves([firstLeaf, secondLeaf]);
    const coordinator = panels(plugin);

    coordinator.reconcileWorkspacePanels(null, "restore");
    coordinator.reconcileWorkspacePanels(null, "restore");

    expect(firstLeaf.loadIfDeferred).toHaveBeenCalledOnce();
    expect(secondLeaf.loadIfDeferred).toHaveBeenCalledOnce();
    firstLoad.resolve();
    secondLoad.resolve();
    await Promise.all([firstLoad.promise, secondLoad.promise]);
  });

  it("opens the active owner while a detached duplicate is still listed", async () => {
    const duplicate = await materializedPanel("shared");
    const owner = await materializedPanel("shared");
    const plugin = await pluginWithLeaves([duplicate.panelLeaf, owner.panelLeaf]);
    vi.mocked(plugin.app.workspace.getActiveViewOfType).mockReturnValue(owner.view);

    await panels(plugin).openThreadInAvailableView("shared");

    expect(duplicate.panelLeaf.detach).toHaveBeenCalledOnce();
    expect(duplicate.activateThread).not.toHaveBeenCalled();
    expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledWith(owner.panelLeaf);
    expect(owner.activateThread).toHaveBeenCalledWith("shared", { focus: false });
  });

  it("opens the replacement owner when detaching a duplicate swaps the layout", async () => {
    const original = await materializedPanel("shared");
    const duplicate = await materializedPanel("shared");
    const replacement = await materializedPanel("shared");
    const leaves = [original.panelLeaf, duplicate.panelLeaf, replacement.panelLeaf];
    const plugin = await pluginWithLeaves(leaves);
    duplicate.panelLeaf.detach.mockImplementation(() => leaves.splice(0, 2));

    await panels(plugin).openThreadInAvailableView("shared");

    expect(original.activateThread).not.toHaveBeenCalled();
    expect(replacement.panelLeaf.detach).not.toHaveBeenCalled();
    expect(replacement.activateThread).toHaveBeenCalledWith("shared", { focus: false });
  });

  it.each(["openThreadInAvailableView", "openThreadInNewView"] as const)(
    "%s reveals the existing owner even with an idle panel",
    async (open) => {
      const owner = await materializedPanel("thread-1");
      const idle = await materializedPanel(null);
      const plugin = await pluginWithLeaves([idle.panelLeaf, owner.panelLeaf]);

      await panels(plugin)[open]("thread-1");

      expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledWith(owner.panelLeaf);
      expect(owner.activateThread).toHaveBeenCalledWith("thread-1", { focus: false });
      expect(idle.activateThread).not.toHaveBeenCalled();
      expect(plugin.app.workspace.getRightLeaf).not.toHaveBeenCalled();
    },
  );

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])("returns from a fork only after source activation succeeds (other panel=%s, success=%s)", async (otherPanel, success) => {
    const origin = leaf();
    const destination = otherPanel ? leaf() : origin;
    origin.view = chatView(CodexChatView, origin);
    if (otherPanel) destination.view = chatView(CodexChatView, destination);
    const originView = origin.view as CodexChatView;
    const targetView = destination.view as CodexChatView;
    await originView.surface.applyForkDraft(sideChatDraft("source", "Source"));
    if (otherPanel) await targetView.setState({ threadId: "source" }, { history: false });
    const pending = deferred<boolean>();
    vi.spyOn(targetView.surface, "activateThread").mockImplementation(async () => {
      const activated = await pending.promise;
      if (activated && !otherPanel) await originView.setState({ threadId: "source" }, { history: false });
      return activated;
    });
    const coordinator = panels(await pluginWithLeaves(otherPanel ? [origin, destination] : [origin]));
    const returning = coordinator.returnFromForkDraft("source", originView.surface.openPanelSnapshot().viewId, () => true);
    expect(origin.detach).not.toHaveBeenCalled();
    pending.resolve(success);
    await expect(returning).resolves.toBe(success);
    expect(origin.detach).toHaveBeenCalledTimes(otherPanel && success ? 1 : 0);
  });

  it.each(["queued", "opening", "replaced"])("does not return a fork panel that changed while %s", async (stage) => {
    const origin = leaf();
    const target = leaf();
    origin.view = chatView(CodexChatView, origin);
    target.view = chatView(CodexChatView, target);
    const originView = origin.view as CodexChatView;
    await originView.surface.applyForkDraft(sideChatDraft("source", "Source"));
    await (target.view as CodexChatView).setState({ threadId: "source" }, { history: false });
    let current = true;
    const pending = deferred<boolean>();
    const activate = vi.spyOn((target.view as CodexChatView).surface, "activateThread").mockImplementation(async () => {
      if (stage === "queued") return pending.promise;
      if (stage === "replaced") origin.view = chatView(CodexChatView, origin);
      else current = false;
      return true;
    });
    const coordinator = panels(await pluginWithLeaves([origin, target]));
    const preceding = stage === "queued" ? coordinator.openThreadInAvailableView("source") : Promise.resolve();
    const returning = coordinator.returnFromForkDraft("source", originView.surface.openPanelSnapshot().viewId, () => current);
    if (stage === "queued") {
      current = false;
      pending.resolve(true);
    }
    await preceding;
    await expect(returning).resolves.toBe(false);
    expect(activate).toHaveBeenCalledOnce();
    expect(origin.detach).not.toHaveBeenCalled();
  });

  it("uses a switchable origin before another empty panel", async () => {
    const { panelLeaf: originLeaf, activateThread: originOpen, view } = await materializedPanel("source");
    const { panelLeaf: emptyLeaf, activateThread: emptyOpen } = await materializedPanel(null);

    await panels(await pluginWithLeaves([originLeaf, emptyLeaf])).openThreadFromPanel(
      "target",
      view.surface.openPanelSnapshot().viewId,
      true,
    );

    expect(originOpen).toHaveBeenCalledWith("target", { focus: false });
    expect(emptyOpen).not.toHaveBeenCalled();
  });

  it("opens a restored current panel after reveal materializes it", async () => {
    const restoredLeaf = leaf({ state: { threadId: "restored-thread" } });
    const plugin = await pluginWithLeaves([restoredLeaf]);
    (plugin.app.workspace.getMostRecentLeaf as ReturnType<typeof vi.fn>).mockReturnValue(restoredLeaf);
    const view = chatView(CodexChatView, restoredLeaf);
    const open = vi.spyOn(view.surface, "activateThread").mockResolvedValue(true);
    (plugin.app.workspace.revealLeaf as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      restoredLeaf.view = view;
    });

    await panels(plugin).openThreadInCurrentView("selected-thread");

    expect(open).toHaveBeenCalledWith("selected-thread", { focus: false });
  });

  it("keeps deferred content work independent across different panels", async () => {
    const firstLeaf = leaf({ state: { threadId: "first" } });
    const secondLeaf = leaf({ state: { threadId: "second" } });
    const plugin = await pluginWithLeaves([firstLeaf, secondLeaf]);
    const firstView = chatView(CodexChatView, firstLeaf);
    const secondView = chatView(CodexChatView, secondLeaf);
    const firstFocusThread = vi.spyOn(firstView.surface, "activateThread").mockResolvedValue(true);
    const secondFocusThread = vi.spyOn(secondView.surface, "activateThread").mockResolvedValue(true);
    const firstFocusComposer = vi.spyOn(firstView.surface, "focusComposer");
    const secondFocusComposer = vi.spyOn(secondView.surface, "focusComposer");
    const firstReveal = deferred();
    const secondReveal = deferred();
    (plugin.app.workspace.revealLeaf as ReturnType<typeof vi.fn>).mockImplementation(async (target) => {
      if (target === firstLeaf) {
        await firstReveal.promise;
        firstLeaf.view = firstView;
      } else {
        await secondReveal.promise;
        secondLeaf.view = secondView;
      }
    });
    vi.spyOn(firstLeaf, "loadIfDeferred").mockImplementation(async () => {
      await firstReveal.promise;
      firstLeaf.view = firstView;
    });
    const coordinator = panels(plugin);

    const firstOpen = coordinator.openThreadInAvailableView("first");
    const secondOpen = coordinator.openThreadInAvailableView("second");
    secondReveal.resolve();
    await secondOpen;
    expect(secondFocusThread).toHaveBeenCalledWith("second", { focus: false });
    expect(secondFocusComposer).toHaveBeenCalledOnce();
    expect(firstFocusThread).not.toHaveBeenCalled();
    expect(firstFocusComposer).not.toHaveBeenCalled();

    firstReveal.resolve();
    await firstOpen;

    expect(firstFocusThread).toHaveBeenCalledWith("first", { focus: false });
    expect(firstFocusComposer).not.toHaveBeenCalled();
  });

  it.each([false, true])("starts a new chat through the current panel with a competing recent panel=%s", async (hasActivePanel) => {
    const panelLeaf = leaf();
    panelLeaf.view = chatView(CodexChatView, panelLeaf);
    const view = panelLeaf.view as CodexChatView;
    const start = vi.spyOn(view.surface, "startNewThread").mockResolvedValue(undefined);
    const focus = vi.spyOn(view.surface, "focusComposer");
    const recentLeaf = leaf();
    recentLeaf.view = chatView(CodexChatView, recentLeaf);
    const recentStart = vi.spyOn((recentLeaf.view as CodexChatView).surface, "startNewThread").mockResolvedValue(undefined);
    const plugin = await pluginWithLeaves([recentLeaf, panelLeaf]);
    (plugin.app.workspace.getMostRecentLeaf as ReturnType<typeof vi.fn>).mockReturnValue(hasActivePanel ? recentLeaf : panelLeaf);
    (plugin.app.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>).mockReturnValue(hasActivePanel ? view : null);
    (plugin.app.workspace.revealLeaf as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      expect(start).toHaveBeenCalledWith({ focus: false });
    });

    await panels(plugin).startNewChat();

    expect(start).toHaveBeenCalledWith({ focus: false });
    expect(recentStart).not.toHaveBeenCalled();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("lets independent new-panel requests both complete", async () => {
    const firstLeaf = leaf();
    const secondLeaf = leaf();
    const leaves = [] as ReturnType<typeof leaf>[];
    const plugin = await pluginWithLeaves(leaves);
    (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValueOnce(firstLeaf).mockReturnValueOnce(secondLeaf);
    const firstView = chatView(CodexChatView, firstLeaf);
    const secondView = chatView(CodexChatView, secondLeaf);
    const firstOpen = vi.spyOn(firstView.surface, "activateThread").mockResolvedValue(true);
    const secondOpen = vi.spyOn(secondView.surface, "activateThread").mockResolvedValue(true);
    const firstFocus = vi.spyOn(firstView.surface, "focusComposer");
    const secondFocus = vi.spyOn(secondView.surface, "focusComposer");
    installLeafView(firstLeaf, firstView, leaves);
    installLeafView(secondLeaf, secondView, leaves);
    const coordinator = panels(plugin);

    await Promise.all([coordinator.openThreadInNewView("first"), coordinator.openThreadInNewView("second")]);

    expect(firstOpen).toHaveBeenCalledWith("first", { focus: false });
    expect(secondOpen).toHaveBeenCalledWith("second", { focus: false });
    expect(firstFocus).not.toHaveBeenCalled();
    expect(secondFocus).toHaveBeenCalledOnce();
  });

  it.each(["persistent", "side-chat"] as const)(
    "opens separate unsaved %s drafts from the same source without claiming its thread",
    async (kind) => {
      const leaves: ReturnType<typeof leaf>[] = [];
      const plugin = await pluginWithLeaves(leaves);
      const firstLeaf = leaf();
      const secondLeaf = leaf();
      const firstView = chatView(CodexChatView, firstLeaf);
      const secondView = chatView(CodexChatView, secondLeaf);
      (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValueOnce(firstLeaf).mockReturnValueOnce(secondLeaf);
      installLeafView(firstLeaf, firstView, leaves);
      installLeafView(secondLeaf, secondView, leaves);
      const preparation: ForkDraftPreparation =
        kind === "side-chat"
          ? sideChatDraft("source", "Source")
          : {
              draft: {
                kind: "persistent",
                sourceThreadId: "source",
                boundary: { kind: "through-turn", turnId: "turn" },
              },
              runtime: sessionFixture().context.runtime,
              display: { history: new ThreadTranscript() },
            };
      const coordinator = panels(plugin);
      await coordinator.openForkDraft(preparation);
      await coordinator.openForkDraft(preparation);
      expect(coordinator.getOpenPanelSnapshots()).toHaveLength(2);
      for (const view of [firstView, secondView]) {
        expect(view.surface.openPanelSnapshot()).toMatchObject({ threadId: null, availableForReuse: false });
        expect(view.getState()).toEqual({ version: 1 });
      }
      expect(firstLeaf.detach).not.toHaveBeenCalled();
      expect(secondLeaf.detach).not.toHaveBeenCalled();
    },
  );

  it("reveals the new panel while its thread loads and focuses it after activation", async () => {
    const newLeaf = leaf();
    const leaves = [] as ReturnType<typeof leaf>[];
    const plugin = await pluginWithLeaves(leaves);
    (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValue(newLeaf);
    const view = chatView(CodexChatView, newLeaf);
    newLeaf.setViewState.mockImplementation(async () => {
      newLeaf.view = view;
      leaves.push(newLeaf);
    });
    const activation = deferred<boolean>();
    const open = vi.spyOn(view.surface, "activateThread").mockReturnValue(activation.promise);
    const focus = vi.spyOn(view.surface, "focusComposer");
    const displaySnapshot = { history: new ThreadTranscript() };
    const reveal = vi.mocked(plugin.app.workspace.revealLeaf);

    const opening = panels(plugin).openThreadInNewView("thread-1", displaySnapshot);

    await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith(newLeaf));
    expect(newLeaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_CODEX_PANEL,
      active: false,
      state: { version: 1 },
    });
    expect(open).toHaveBeenCalledWith("thread-1", { focus: false, displaySnapshot });
    expect(focus).not.toHaveBeenCalled();
    activation.resolve(true);
    await opening;
    expect(focus).toHaveBeenCalled();
  });

  it("reveals a pending side chat immediately without focusing it when creation fails", async () => {
    const sideLeaf = leaf();
    const leaves = [] as ReturnType<typeof leaf>[];
    const plugin = await pluginWithLeaves(leaves);
    (plugin.app.workspace.getRightLeaf as ReturnType<typeof vi.fn>).mockReturnValue(sideLeaf);
    const sideView = chatView(CodexChatView, sideLeaf);
    const focus = vi.spyOn(sideView.surface, "focusComposer");
    const pendingOpening = deferred<boolean>();
    vi.spyOn(sideView.surface, "applyForkDraft").mockReturnValue(pendingOpening.promise);
    sideLeaf.setViewState.mockImplementation(async () => {
      sideLeaf.view = sideView;
      leaves.push(sideLeaf);
    });

    const opening = panels(plugin).openForkDraft(sideChatDraft("source", "Source"));
    await vi.waitFor(() => expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledWith(sideLeaf));
    expect(focus).not.toHaveBeenCalled();
    pendingOpening.resolve(false);
    await opening;

    expect(focus).not.toHaveBeenCalled();
  });
});

function installLeafView(target: ReturnType<typeof leaf>, view: CodexChatView, leaves: ReturnType<typeof leaf>[]): void {
  target.setViewState.mockImplementation(async () => {
    target.view = view;
    leaves.push(target);
  });
}

async function sidePanelFixture() {
  const leaves = [] as ReturnType<typeof leaf>[];
  const plugin = await pluginWithLeaves(leaves);
  const panelLeaf = leaf();
  const view = chatView(CodexChatView, panelLeaf);
  panelLeaf.view = view;
  const connect = vi.spyOn(view.surface, "connect").mockResolvedValue(undefined);
  const focus = vi.spyOn(view.surface, "focusComposer");
  (plugin.app.workspace.ensureSideLeaf as ReturnType<typeof vi.fn>).mockImplementation(async () => {
    leaves.push(panelLeaf);
    return panelLeaf;
  });
  return { leaves, plugin, view, connect, focus };
}

async function materializedPanel(threadId: string | null) {
  const panelLeaf = leaf();
  const view = chatView(CodexChatView, panelLeaf);
  panelLeaf.view = view;
  await view.setState({ threadId }, { history: false });
  const activateThread = vi.spyOn(view.surface, "activateThread").mockResolvedValue(true);
  return { panelLeaf, activateThread, view };
}

it("does not steal focus when a queued return starts after the user switched panels", async () => {
  const origin = leaf(),
    target = leaf(),
    other = leaf();
  origin.view = chatView(CodexChatView, origin);
  target.view = chatView(CodexChatView, target);
  other.view = chatView(CodexChatView, other);
  const originView = origin.view as CodexChatView;
  await originView.surface.applyForkDraft(sideChatDraft("source", "Source"));
  await (target.view as CodexChatView).setState({ threadId: "source" }, { history: false });
  const pending = deferred<boolean>();
  const tv = target.view as CodexChatView;
  const activated = vi.spyOn(tv.surface, "activateThread").mockReturnValueOnce(pending.promise).mockResolvedValue(true);
  const focus = vi.spyOn(tv.surface, "focusComposer");
  const p = await pluginWithLeaves([origin, target, other]);
  const c = panels(p);
  const first = c.openThreadInAvailableView("source");
  await vi.waitFor(() => expect(activated).toHaveBeenCalled());
  const ret = c.returnFromForkDraft("source", originView.surface.openPanelSnapshot().viewId, () => true);
  c.activeLeafChanged(other as never);
  pending.resolve(true);
  await first;
  await ret;
  expect(focus).not.toHaveBeenCalled();
});
