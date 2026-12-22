// @vitest-environment jsdom
/**
 * Panel restoration keeps the saved conversation or empty slot. Repair retains one persistent owner, and
 * obsolete opens cannot steal focus.
 *
 * ```ts
 * coordinator.reconcileWorkspacePanels(null, "repair") // → a second repair keeps the same owner
 * coordinator.reconcileWorkspacePanels(null, "restore") // → an empty saved slot stays empty
 * workspace.openThreadFromPanel(id, viewId, true) // → a superseded open cannot take focus
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { CodexChatView } from "../../src/features/chat/host/view.obsidian";
import { connectedClient, resumedThread, submitComposerByEnter } from "../features/chat/host/view-connection-harness";
import {
  attachTestPanel,
  connectServer,
  resumeRequestedThread,
  setupPluginRuntimeIntegration,
} from "../plugin-runtime.integration.fixture";
import { deferred } from "../support/async";
import { changeInputValue, installObsidianDomShims } from "../support/dom";
import { chatView, leaf, pluginWithLeaves } from "../support/plugin-fixtures";
import { panels } from "./panel-coordinator.fixture";
import { open, repair, restore } from "./panel-coordinator.model";

installObsidianDomShims();
setupPluginRuntimeIntegration();

oracleProperty({
  ...repair,
  check: repair.check,
  owns: ["src/workspace/panel-coordinator.ts"],
  async driver(history, observe) {
    const { order } = history;
    const first = leaf({ state: { threadId: "shared" } });
    const second = leaf({ state: { threadId: "shared" } });
    const leaves = [first, second];
    const plugin = await pluginWithLeaves(leaves);
    const coordinator = panels(plugin);
    const entries = { first, second };
    for (const panel of leaves) {
      panel.setViewState.mockImplementation(async (state: ReturnType<typeof panel.getViewState>) => {
        panel.getViewState.mockReturnValue(state);
      });
      panel.detach.mockImplementation(() => leaves.splice(leaves.indexOf(panel), 1));
    }
    for (const event of order) {
      if (event === "repair") coordinator.reconcileWorkspacePanels(null, "repair");
      else if (event === "select second")
        (plugin.app.workspace.getActiveViewOfType as ReturnType<typeof vi.fn>).mockReturnValue(second.view);
      else {
        const panel = entries[event];
        const view = chatView(CodexChatView, panel);
        await view.setState(panel.getViewState().state, { history: false });
        panel.view = view;
      }
    }

    const owners = () =>
      ["first", "second"].filter(
        (key) =>
          leaves.includes(entries[key as keyof typeof entries]) &&
          (entries[key as keyof typeof entries].view as CodexChatView).surface.openPanelSnapshot().threadId === "shared",
      );
    observe("owners", owners());
    coordinator.reconcileWorkspacePanels(null, "repair");
    observe("repair again", owners());
  },
});

oracleProperty({
  ...restore,
  check: restore.check,
  owns: [
    "src/workspace/panel-coordinator.ts",
    "src/features/chat/host/header/view-projection.ts#panelThreadTitle",
    "src/features/chat/host/session/session.ts#ChatPanelSession.persistedState",
    "src/features/chat/host/session/session.ts#ChatPanelSession.applyViewState",
    "src/features/chat/host/session/session.ts#ChatPanelSession.openPanelSnapshot",
  ],
  async driver(history, observe) {
    if (history === "replace saved layout") {
      const target = leaf();
      const plugin = await pluginWithLeaves([target]);
      let view: CodexChatView | undefined;
      try {
        try {
          view = attachTestPanel(plugin, target);
          await view.setState({ version: 1, threadId: "research", threadTitle: "Saved research" }, { history: false });
        } catch {
          observe("saved conversation", "could not open the saved panel");
          return;
        }
        const displayed = (panel: CodexChatView) => ({ title: panel.getDisplayText(), thread: panel.surface.openPanelSnapshot().threadId });
        observe("saved conversation", displayed(view));
        await view.setState({ version: 1 }, { history: false });
        observe("empty saved slot", displayed(view));
      } finally {
        await view?.onClose();
        plugin.runtime.reset();
      }
      return;
    }
    const leaves = ["first", "second"].map((threadId) => leaf({ state: { threadId } }));
    const plugin = await pluginWithLeaves(leaves);
    const lifetime = new AbortController();
    const coordinator = panels(plugin, lifetime);
    const sent: string[] = [];
    connectServer.mockReturnValue(
      connectedClient({
        "thread/resume": resumeRequestedThread(),
        "turn/start": vi.fn(async (raw: unknown) => {
          const { threadId } = raw as { threadId: string };
          sent.push(threadId);
          return { turn: { id: `reply-${threadId}` } };
        }),
      }),
    );
    for (const panel of leaves) {
      const original = chatView(CodexChatView, panel);
      await original.setState(panel.getViewState().state, { history: false });
      const saved = original.getState();
      panel.loadIfDeferred.mockImplementation(async () => {
        const view = attachTestPanel(plugin, panel);
        await view.setState(saved, { history: false });
        await view.onOpen();
      });
    }
    const open = () =>
      leaves.flatMap((panel) => (panel.view instanceof CodexChatView ? [panel.view.surface.openPanelSnapshot().threadId] : []));
    const use = async (index: number) => {
      const view = leaves[index]?.view;
      if (!(view instanceof CodexChatView)) return;
      await view.surface.activateThread();
      view.surface.setComposerText("Continue this conversation");
      await submitComposerByEnter(view);
      await nextTask();
    };
    if (history === "closed") lifetime.abort();
    else {
      leaves[0]?.loadIfDeferred.mockRejectedValueOnce(new Error("Workspace still opening"));
      coordinator.reconcileWorkspacePanels(null, "restore");
      await nextTask();
      await use(1);
      observe("use available panel before retry", { open: open(), sent: [...sent] });
    }
    coordinator.reconcileWorkspacePanels(null, "restore");
    await nextTask();
    observe("restored panels", open());
    if (history !== "closed") {
      await use(0);
      observe("use recovered panel", [...sent]);
    }
    plugin.runtime.reset();
  },
});

oracleProperty({
  ...open,
  check: open.check,
  owns: ["src/workspace/panel-coordinator.ts"],
  async driver(history, observe) {
    if (history.kind === "dismiss during open") {
      const selected = leaf();
      const oldView = chatView(CodexChatView, selected);
      selected.view = oldView;
      const other = leaf();
      const otherView = chatView(CodexChatView, other);
      other.view = otherView;
      const leaves = history.anotherPanel ? [selected, other] : [selected];
      const plugin = await pluginWithLeaves(leaves);
      vi.mocked(plugin.app.workspace.getActiveViewOfType).mockReturnValue(oldView);
      const reveal = deferred();
      vi.mocked(plugin.app.workspace.revealLeaf).mockReturnValueOnce(reveal.promise);
      const fresh = leaf();
      const freshView = chatView(CodexChatView, fresh);
      vi.spyOn(freshView.surface, "connect").mockResolvedValue(undefined);
      vi.mocked(plugin.app.workspace.getRightLeaf).mockReturnValue(fresh as never);
      fresh.setViewState.mockImplementation(async () => {
        fresh.view = freshView;
        leaves.push(fresh);
      });
      const coordinator = panels(plugin);
      const pending = coordinator.activateView();
      selected.view = { getViewType: () => "empty" };
      leaves.splice(leaves.indexOf(selected), 1);
      reveal.resolve();
      await pending;
      observe(
        "remaining chat panels",
        coordinator.panelViews().map((view) => (view === otherView ? "other" : "unexpected chat")),
      );
      return;
    }
    if (history.kind === "typing elsewhere") {
      const a = leaf(),
        b = leaf();
      const plugin = await pluginWithLeaves([a, b]);
      const gate = deferred<ReturnType<typeof resumedThread>>();
      const reading = vi.fn(() => gate.promise);
      connectServer.mockReturnValue(connectedClient({ "thread/resume": reading }));
      const first = attachTestPanel(plugin, a),
        second = attachTestPanel(plugin, b);
      document.body.append(first.containerEl, second.containerEl);
      try {
        await first.onOpen();
        await second.onOpen();
        const active = vi.mocked(plugin.app.workspace.getActiveViewOfType);
        active.mockReturnValue(first);
        const coordinator = panels(plugin);
        const request = coordinator.openThreadInCurrentView("first");
        await vi.waitFor(() => expect(reading).toHaveBeenCalled());
        active.mockReturnValue(second);
        vi.mocked(first.app.workspace.getActiveViewOfType).mockReturnValue(second);
        coordinator.activeLeafChanged(b as never);
        const input = second.containerEl.querySelector("textarea");
        input?.focus();
        if (input) changeInputValue(input, "My draft");
        gate.resolve(resumedThread("first"));
        await request;
        observe("after loading", {
          opened: first.surface.openPanelSnapshot().threadId,
          typingInSecond: input?.value === "My draft" && input.ownerDocument.activeElement === input,
        });
      } finally {
        await first.onClose();
        await second.onClose();
        first.containerEl.remove();
        second.containerEl.remove();
        plugin.runtime.reset();
      }
      return;
    }
    const { order } = history;
    const panelLeaf = leaf();
    panelLeaf.view = chatView(CodexChatView, panelLeaf);
    const view = panelLeaf.view as CodexChatView;
    const replacementView = chatView(CodexChatView, panelLeaf);
    const operation = deferred<boolean>();
    const reveal = deferred();
    const open = vi.spyOn(view.surface, "activateThread").mockReturnValue(operation.promise);
    document.body.append(view.containerEl, replacementView.containerEl);
    try {
      await view.onOpen();
      await replacementView.onOpen();
      const focused = new Set<string>();
      const listen = (panel: CodexChatView, label: string) => {
        const input = panel.containerEl.querySelector("textarea");
        if (!input) throw new Error("Composer was not mounted");
        input.addEventListener("focus", () => focused.add(label));
      };
      listen(view, "original");
      listen(replacementView, "replacement");
      const leaves = [panelLeaf];
      const plugin = await pluginWithLeaves(leaves);
      (plugin.app.workspace.getMostRecentLeaf as ReturnType<typeof vi.fn>).mockReturnValue(panelLeaf);
      (plugin.app.workspace.revealLeaf as ReturnType<typeof vi.fn>).mockReturnValue(reveal.promise);
      const coordinator = panels(plugin);

      const request = coordinator.openThreadInCurrentView("target");
      await vi.waitFor(() => expect(open).toHaveBeenCalledWith("target", { focus: false }));
      for (const event of order) {
        if (event === "activate") operation.resolve(true);
        if (event === "reveal") reveal.resolve();
        if (event === "replace") panelLeaf.view = replacementView;
        await nextTask();
      }
      await request;

      observe("focused panels", [...focused].sort());
    } finally {
      await view.onClose();
      await replacementView.onClose();
      view.containerEl.remove();
      replacementView.containerEl.remove();
    }
  },
});
