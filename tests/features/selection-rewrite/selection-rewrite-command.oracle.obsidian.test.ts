// @vitest-environment jsdom
/**
 * Rewrite tracks the chosen occurrence across surrounding edits. Changing the target or replacing its note
 * retires the proposal.
 *
 * ```ts
 * openSelectionRewritePopover(options) // → editing the selected passage prevents applying the old result
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { type MarkdownView, TFile } from "obsidian";
import { act } from "preact/test-utils";
import { afterEach, vi } from "vitest";
import type { GenerateSelectionRewrite } from "../../../src/features/selection-rewrite/port";
import { deferred } from "../../support/async";
import { installObsidianDomShims } from "../../support/dom";
import { button, cleanup, commandHarness, startGeneration } from "./selection-rewrite-command.fixture";
import { definition } from "./selection-rewrite-command.model";

installObsidianDomShims();

afterEach(cleanup);

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/selection-rewrite/popover.dom.tsx#openSelectionRewritePopover",
    "src/features/selection-rewrite/target.obsidian.ts",
    "src/features/selection-rewrite/command.obsidian.ts",
  ],
  async driver(history, observe) {
    const change = history;
    try {
      if (change === "command availability") {
        const { run, cm, view } = commandHarness({ noteText: "   Rewrite me", anchor: 0, head: 0 });
        const check = (checkpoint: string, target = view) => {
          let available: ReturnType<typeof run> | "command failed";
          try {
            available = run(true, target);
          } catch {
            available = "command failed";
          }
          observe(checkpoint, { available, dialogOpen: !!document.querySelector('[role="dialog"]') });
        };
        check("no selection");
        cm.dispatch({ selection: { anchor: 0, head: 3 } });
        check("whitespace selected");
        cm.dispatch({ selection: { anchor: 3, head: cm.state.doc.length } });
        check("note text selected");
        check("non-Markdown view", {} as MarkdownView);
        view.file = null;
        check("note closed");
        return;
      }
      if (change === "replace Codex environment" || change === "plugin unload") {
        const pending = deferred<string>();
        const generate = vi.fn<GenerateSelectionRewrite>(() => pending.promise);
        const { run, controller, lifetime } = commandHarness({ generate });
        void act(() => {
          run();
        });
        await startGeneration();
        void act(() => {
          if (change === "plugin unload") lifetime.unload();
          else controller?.closeAll?.();
        });
        await act(async () => pending.resolve("Obsolete result."));
        if (change === "plugin unload") {
          observe("unload", [
            !!document.querySelector('[role="dialog"]'),
            !!document.querySelector(".codex-panel-selection-emphasis"),
            generate.mock.calls[0]?.[0].signal.aborted,
          ]);
          return;
        }
        observe("close the old proposal", [!!document.querySelector('[role="dialog"]'), generate.mock.calls[0]?.[0].signal.aborted]);
        void act(() => {
          run();
        });
        observe("new proposal", !!document.querySelector('[role="dialog"]'));
        return;
      }
      if (change === "window unavailable") {
        const { run, view } = commandHarness();
        Object.defineProperty(view.containerEl, "doc", { value: document.implementation.createHTMLDocument("Closed note window") });
        let result: ReturnType<typeof run> | "command failed";
        try {
          result = run();
        } catch {
          result = "command failed";
        }
        observe("invoke without a window", [result, !!document.querySelector('[role="dialog"]')]);
        return;
      }
      if (change === "editor association missing" || change === "detached editor") {
        const { run, cm, view } = commandHarness();
        if (change === "detached editor") cm.dom.remove();
        else Object.assign(view, { editor: undefined });
        let available: ReturnType<typeof run> | "command failed";
        try {
          available = run();
        } catch {
          available = "command failed";
        }
        observe(change, [available, !!document.querySelector('[role="dialog"]')]);
        return;
      }
      if (change === "shift repeated occurrence") {
        const pending = deferred<string>();
        const { run, cm } = commandHarness({ generate: () => pending.promise, noteText: "same\nsame", anchor: 9, head: 5 });
        void act(() => {
          run();
        });
        observe("open on chosen occurrence", document.querySelector(".codex-panel-selection-emphasis")?.textContent);
        await startGeneration();
        cm.dispatch({
          changes: [
            { from: 0, insert: "same\n" },
            { from: 5, insert: "😀" },
            { from: 9, insert: " tail" },
          ],
        });
        observe("mapped selection", document.querySelector(".codex-panel-selection-emphasis")?.textContent);
        await act(async () => pending.resolve("REWRITTEN"));
        void act(() => button("Apply").click());
        observe("apply to chosen occurrence", cm.state.doc.toString());
        return;
      }
      if (change.startsWith("supersede ")) {
        const pending = deferred<string>();
        const generate = vi
          .fn<GenerateSelectionRewrite>()
          .mockImplementationOnce(() => pending.promise)
          .mockResolvedValueOnce("Fresh rewrite.");
        const { run, cm } = commandHarness({ generate, noteText: "First. Second.", anchor: 0, head: 6 });
        void act(() => {
          run();
        });
        await startGeneration();
        const previous = generate.mock.calls[0]?.[0];
        cm.dispatch({ selection: { anchor: cm.state.doc.length, head: 7 } });
        void act(() => {
          run();
        });
        observe("reopen on another selection", [previous?.signal.aborted, document.querySelectorAll('[role="dialog"]').length]);
        await startGeneration();
        await act(async () => {
          previous?.onProgress({ type: "preview", text: "Old preview" });
          if (change === "supersede success") pending.resolve("Old rewrite.");
          else pending.reject(new Error("Old failure"));
        });
        void act(() => button("Apply").click());
        observe("apply after stale generation settles", [cm.state.doc.toString(), !!document.querySelector('[role="dialog"]')]);
        return;
      }
      const result = deferred<string>();
      const generate = vi
        .fn<GenerateSelectionRewrite>()
        .mockImplementationOnce(() => result.promise)
        .mockResolvedValueOnce("Recovered rewrite.");
      const { run, cm, view } = commandHarness({ generate });
      let opened = false;
      try {
        void act(() => {
          run();
        });
        opened = !!document.querySelector('[role="dialog"]');
      } catch {}
      observe("invoke Rewrite", opened);
      if (!opened) return;
      await startGeneration();
      if (change === "before" || change === "after") {
        const at = change === "before" ? 0 : cm.state.doc.length;
        cm.dispatch({ changes: { from: at, insert: change === "before" ? "Keep this. " : " Keep this." } });
        await act(async () => result.resolve("Rewritten sentence."));
        void act(() => button("Apply").click());
        observe("apply to shifted target", cm.state.doc.toString());
        return;
      }
      if (change === "returned-to-file") {
        const previous = view.file;
        view.file = Object.assign(new TFile(), { path: "Other.md" });
        cm.dispatch({});
        view.file = previous;
        cm.dispatch({});
      } else if (change === "replaced-file") view.file = Object.assign(new TFile(), { path: view.file?.path });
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
    } catch (error) {
      observe("Rewrite operation failed", String(error));
    } finally {
      try {
        cleanup();
      } catch (error) {
        observe("Rewrite did not close", String(error));
      }
    }
  },
});
