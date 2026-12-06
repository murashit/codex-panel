// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { TFile } from "obsidian";
import { act } from "preact/test-utils";
import { afterEach, vi } from "vitest";
import type { GenerateSelectionRewrite } from "../../../src/features/selection-rewrite/port";
import { deferred } from "../../support/async";
import { installObsidianDomShims } from "../../support/dom";
import { button, cleanup, commandHarness, startGeneration } from "./selection-rewrite-command.fixture";
import { expectedHistory } from "./selection-rewrite-command.model";

installObsidianDomShims();

afterEach(cleanup);

oracleProperty({
  id: "rewrite.editor-target",
  owns: ["src/features/selection-rewrite/target.obsidian.ts", "src/features/selection-rewrite/command.obsidian.ts"],
  law: {
    statement:
      "Changing or replacing the selected file or editing the target retires the proposal permanently. A fresh selection may be rewritten.",
    authority: "README selection rewrite and editor invalidation contract",
    limits: "Changed or restored selection, replaced file and renamed file.",
  },
  histories: ["changed", "restored", "replaced-file", "renamed-file"],
  model: expectedHistory,
  async driver(history, observe) {
    const change = history;
    try {
      const result = deferred<string>();
      const generate = vi
        .fn<GenerateSelectionRewrite>()
        .mockImplementationOnce(() => result.promise)
        .mockResolvedValueOnce("Recovered rewrite.");
      const { run, cm, view } = commandHarness({ generate });
      void act(() => {
        run();
      });
      await startGeneration();
      if (change === "replaced-file") view.file = Object.assign(new TFile(), { path: view.file?.path });
      else if (change === "renamed-file" && view.file) view.file.path = "Renamed.md";
      else {
        cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "Edited this sentence." } });
        if (change === "restored") cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "Revise this sentence." } });
      }
      await act(async () => {
        result.resolve("Rewritten sentence.");
      });
      void act(() => button("Apply").click());
      void act(() => button("Regenerate").click());

      observe("invalid", [
        cm.state.doc.toString(),
        document.querySelector(".codex-panel-selection-emphasis") === null,
        generate.mock.calls.length,
        /select the text again.*reopen Rewrite selection/i.test(
          document.querySelector(".codex-panel-selection-rewrite__status")?.textContent ?? "",
        ),
        !!document.querySelector('[role="dialog"]'),
      ]);
      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "Edited this sentence." }, selection: { anchor: 0, head: 21 } });
      void act(() => {
        run();
      });
      await startGeneration();

      observe("new selection", [
        generate.mock.calls.length,
        generate.mock.calls[1]?.[0].prompt.includes("Selected text:\n```text\nEdited this sentence.\n```"),
      ]);
      void act(() => button("Apply").click());
      observe("apply", [cm.state.doc.toString(), !!document.querySelector('[role="dialog"]')]);
    } finally {
      cleanup();
    }
  },
  check: (_, trace, expected) => differs("trace", "rewrite.editor-target", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale proposal edits a restored selection",
      law: "rewrite.editor-target",
      history: { enumerated: 1 },
      corrupt: (t) => [{ checkpoint: "invalid", value: ["Rewritten sentence.", true, 1, true, true] }, ...t.slice(1)],
    },
  ],
});
