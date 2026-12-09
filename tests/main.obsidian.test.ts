// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import { VIEW_TYPE_CODEX_PANEL } from "../src/constants";
import { CodexChatView } from "../src/features/chat/host/view.obsidian";
import { notices } from "./mocks/obsidian";
import { deferred } from "./support/async";
import { installObsidianDomShims } from "./support/dom";
import { chatView, leaf, pluginWithLeaves } from "./support/plugin-fixtures";

installObsidianDomShims();

describe("CodexPanelPlugin lifecycle", () => {
  it("ignores a settings read that completes after plugin unload", async () => {
    const plugin = await pluginWithLeaves([]);
    const read = deferred<unknown>();
    vi.spyOn(plugin, "loadData").mockReturnValue(read.promise);
    const save = vi.spyOn(plugin, "saveData");
    const views = vi.spyOn(plugin, "registerView");
    const loading = plugin.onload();
    plugin.onunload();
    read.resolve({ showToolbar: false });
    await loading;
    expect(plugin.preferences.peek().showToolbar).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(views).not.toHaveBeenCalled();
  });

  it("coalesces background layout changes and repairs the latest leaves without loading them", async () => {
    const leaves = [leaf({ state: { threadId: "same" } })];
    const plugin = await pluginWithLeaves(leaves);
    const handlers: (() => void)[] = [];
    (plugin.app.workspace.on as ReturnType<typeof vi.fn>).mockImplementation((name: string, handler: () => void) => {
      if (name === "layout-change") handlers.push(handler);
      return {};
    });
    await plugin.onload();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    leaves[0]?.loadIfDeferred.mockClear();
    const duplicate = leaf({ state: { threadId: "same" } });
    for (const handler of handlers) {
      handler();
      handler();
    }
    leaves.push(duplicate);
    expect(duplicate.setViewState).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(duplicate.setViewState).toHaveBeenCalledExactlyOnceWith({ type: VIEW_TYPE_CODEX_PANEL, state: { version: 1 } });
    for (const target of leaves) expect(target.loadIfDeferred).not.toHaveBeenCalled();
    plugin.onunload();
  });

  it.each(["before unload", "after unload", "while loaded"])(
    "reconciles restored leaves only while loaded (layout ready %s)",
    async (readyAt) => {
      vi.useFakeTimers();
      const first = leaf({ state: { threadId: "same" } });
      const duplicate = leaf({ state: { threadId: "same" } });
      const plugin = await pluginWithLeaves([first, duplicate]);
      const ready = deferred<() => void>();
      vi.mocked(plugin.app.workspace.onLayoutReady).mockImplementation((callback) => ready.resolve(callback));
      await plugin.onload();
      const layoutReady = await ready.promise;
      if (readyAt === "after unload") plugin.onunload();
      layoutReady();
      if (readyAt === "before unload") plugin.onunload();
      await vi.runAllTimersAsync();
      const expectedRestores = readyAt === "while loaded" ? 1 : 0;
      expect(first.loadIfDeferred).toHaveBeenCalledTimes(expectedRestores);
      expect(duplicate.setViewState).toHaveBeenCalledTimes(expectedRestores);
      if (readyAt === "while loaded") plugin.onunload();
    },
  );

  it("reports why a panel command failed", async () => {
    const plugin = await pluginWithLeaves([]);
    const commands = vi.spyOn(plugin, "addCommand");
    await plugin.onload();
    try {
      const openPanel = commands.mock.calls.find(([command]) => command.id === "open-panel")?.[0].callback;
      if (!openPanel) throw new Error("Missing Open panel command");
      const cause = "Workspace could not open a panel leaf";
      vi.spyOn(plugin.runtime, "activatePanel").mockRejectedValueOnce(new Error(cause));

      openPanel();
      await vi.waitFor(() => expect(notices).toContainEqual(expect.stringContaining(cause)));
    } finally {
      notices.length = 0;
      plugin.onunload();
    }
  });

  it("disposes execution-runtime views on unload", async () => {
    const viewLeaf = leaf();
    const plugin = await pluginWithLeaves([viewLeaf]);
    const view = chatView(CodexChatView, viewLeaf, plugin.runtime);
    viewLeaf.view = view;
    expect(view.isRuntimeAttached()).toBe(true);

    plugin.onunload();

    expect(view.isRuntimeAttached()).toBe(false);
  });
});
