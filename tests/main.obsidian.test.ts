// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CodexChatView } from "../src/features/chat/host/view.obsidian";
import { deferred } from "./support/async";
import { installObsidianDomShims } from "./support/dom";
import { chatView, leaf, pluginWithLeaves } from "./support/plugin-fixtures";

installObsidianDomShims();

describe("CodexPanelPlugin lifecycle", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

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

  it("repairs background layout changes without loading restored leaves", async () => {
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
    leaves.push(duplicate);
    for (const handler of handlers) handler();
    expect(duplicate.setViewState).not.toHaveBeenCalled();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(duplicate.setViewState).toHaveBeenCalledOnce();
    for (const target of leaves) expect(target.loadIfDeferred).not.toHaveBeenCalled();
    plugin.onunload();
  });

  it("does not revive reconciliation when layout becomes ready after unload", async () => {
    const panel = leaf();
    const plugin = await pluginWithLeaves([panel]);
    let ready: (() => void) | undefined;
    (plugin.app.workspace.onLayoutReady as ReturnType<typeof vi.fn>).mockImplementation((callback: () => void) => {
      ready = callback;
    });
    await plugin.onload();
    plugin.onunload();
    ready?.();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    expect(panel.loadIfDeferred).not.toHaveBeenCalled();
  });

  it("discards turn diff leaves on plugin load because their payloads do not survive reloads", async () => {
    const turnDiffLeaf = leaf();
    const plugin = await pluginWithLeaves([], { turnDiffLeaves: [turnDiffLeaf] });

    await plugin.onload();

    expect(turnDiffLeaf.detach).toHaveBeenCalledOnce();
    expect(turnDiffLeaf.loadIfDeferred).not.toHaveBeenCalled();
  });

  it("cancels pending workspace reconciliation on unload", async () => {
    const panelLeaf = leaf();
    const plugin = await pluginWithLeaves([panelLeaf]);

    await plugin.onload();
    plugin.onunload();
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));

    expect(panelLeaf.loadIfDeferred).not.toHaveBeenCalled();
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
