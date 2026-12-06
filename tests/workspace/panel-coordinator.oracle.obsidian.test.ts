// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { CodexChatView } from "../../src/features/chat/host/view.obsidian";
import { deferred } from "../support/async";
import { installObsidianDomShims } from "../support/dom";
import { eventOrders } from "../support/event-orders";
import { chatView, leaf, pluginWithLeaves } from "../support/plugin-fixtures";
import { panels } from "./panel-coordinator.fixture";
import { expectedHistory, type History } from "./panel-coordinator.model";

installObsidianDomShims();

const schedules: History[] = [
  ...eventOrders("first", "second", "repair").map(({ order }) => ({ kind: "repair" as const, order })),
  ...eventOrders("activate", "reveal", "replace").map(({ order }) => ({ kind: "focus" as const, order })),
];

oracleProperty({
  id: "workspace.panel-lifetime",
  owns: ["src/workspace/panel-coordinator.ts"],
  law: {
    statement:
      "Workspace repair retains exactly one persistent owner. Focus is delivered only to the original panel after activation and reveal.",
    authority: "docs/design.md — independent working surfaces",
    limits: "All six orders of materialization and repair and all six orders of activation, reveal and replacement.",
  },
  histories: schedules,
  model: expectedHistory,
  async driver(history, observe) {
    if (history.kind === "repair") {
      const { order } = history;
      const first = leaf({ state: { threadId: "shared" } });
      const second = leaf({ state: { threadId: "shared" } });
      const leaves = [first, second];
      const coordinator = panels(await pluginWithLeaves(leaves));
      const entries = { first, second };
      for (const panel of leaves) {
        panel.setViewState.mockImplementation(async (state: ReturnType<typeof panel.getViewState>) => {
          panel.getViewState.mockReturnValue(state);
        });
        panel.detach.mockImplementation(() => leaves.splice(leaves.indexOf(panel), 1));
      }
      for (const event of order) {
        if (event === "repair") coordinator.reconcileWorkspacePanels(null, "repair");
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
      const repairs = [first, second].flatMap((panel) => [...panel.detach.mock.calls, ...panel.setViewState.mock.calls]);
      observe("repair again", [owners(), repairs.length]);
      return;
    }
    const { order } = history;
    const panelLeaf = leaf();
    panelLeaf.view = chatView(CodexChatView, panelLeaf);
    const view = panelLeaf.view as CodexChatView;
    const replacementView = chatView(CodexChatView, panelLeaf);
    const operation = deferred<boolean>();
    const reveal = deferred<void>();
    const open = vi.spyOn(view.surface, "activateThread").mockReturnValue(operation.promise);
    const oldFocus = vi.spyOn(view.surface, "focusComposer");
    const newFocus = vi.spyOn(replacementView.surface, "focusComposer");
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
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    await request;

    observe("focused", [oldFocus.mock.calls.length, newFocus.mock.calls.length]);
  },
  check: (_, trace, expected) => differs("trace", "workspace.panel-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "second repair changes ownership",
      law: "workspace.panel-lifetime",
      history: { enumerated: 0 },
      corrupt: (t) => t.slice(0, -1),
    },
  ],
});
