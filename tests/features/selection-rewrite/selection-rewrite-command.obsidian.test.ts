// @vitest-environment jsdom

import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { signal } from "@preact/signals";
import { type Command, type Editor, type EditorPosition, editorInfoField, MarkdownView, Plugin, TFile } from "obsidian";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  registerSelectionRewriteCommand,
  type SelectionRewriteCommandHost,
} from "../../../src/features/selection-rewrite/command.obsidian";
import type { GenerateSelectionRewrite } from "../../../src/features/selection-rewrite/port";
import { deferred } from "../../support/async";
import { changeInputValue, installObsidianDomShims } from "../../support/dom";

installObsidianDomShims();
const cleanups: Array<() => void> = [];
afterEach(() => {
  void act(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  document.body.replaceChildren();
});

describe("selection rewrite command", () => {
  it("uses the current send shortcut and model for an already open rewrite instruction", async () => {
    const generate = vi.fn<GenerateSelectionRewrite>().mockResolvedValue("New text");
    const { run, plugin } = commandHarness({ generate });
    void act(() => {
      run();
    });
    const instruction = document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction");
    if (!instruction) throw new Error("Missing rewrite instruction");
    void act(() => {
      changeInputValue(instruction, "Make it concise.");
    });
    plugin.preferences.value = { ...plugin.preferences.peek(), sendShortcut: "mod-enter", rewriteSelectionModel: "updated-model" };
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    void act(() => {
      instruction.dispatchEvent(enter);
    });
    expect(enter.defaultPrevented).toBe(false);
    expect(generate).not.toHaveBeenCalled();
    await act(async () => {
      instruction.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(generate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ runtimeSettings: expect.objectContaining({ rewriteSelectionModel: "updated-model" }) }),
    );
  });

  it.each(["forward", "backward"])(
    "captures the later multiline Unicode selection from a %s selection and applies only there",
    async (direction) => {
      const selected = "選択😀\n---";
      const replacement = "++ 短くした文。\n↵\n";
      const prefix = `${selected}\nEARLY CONTEXT\n${"filler\n".repeat(4_000)}LATER CONTEXT\n😀 `;
      const suffix = "\nUnsaved paragraph.";
      const result = deferred<string>();
      const generate = vi.fn<GenerateSelectionRewrite>(() => result.promise);
      const { run, cm } = commandHarness({
        noteText: prefix + selected + suffix,
        anchor: direction === "forward" ? prefix.length : prefix.length + selected.length,
        head: direction === "forward" ? prefix.length + selected.length : prefix.length,
        generate,
      });

      expect(run(true)).toBe(true);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      void act(() => {
        expect(run()).toBe(true);
      });
      cm.dispatch({
        changes: { from: cm.state.doc.length, insert: "\nLIVE-ONLY TEXT" },
        selection: { anchor: 0, head: selected.length },
      });
      await startGeneration();

      expect(generate).toHaveBeenCalledOnce();
      const request = generate.mock.calls[0]?.[0];
      expect(request?.prompt).toContain("- File: Draft.md");
      expect(request?.prompt).toContain(`Selected text:\n\`\`\`text\n${selected}\n\`\`\``);
      const context = request?.prompt.match(/Current note context:\n```text\n([\s\S]*?)\n```\n\nReminder:/u)?.[1];
      expect(context).toContain(`LATER CONTEXT\n😀 ${selected}\nUnsaved paragraph.`);
      expect(context).not.toContain("EARLY CONTEXT");
      expect(context).not.toContain("LIVE-ONLY TEXT");
      expect(context?.length).toBeLessThanOrEqual(20_000);

      await act(async () => {
        result.resolve(replacement);
      });
      expect(Array.from(document.querySelectorAll(".codex-panel-diff__line--removed"), (row) => row.textContent)).toEqual([
        "選択😀",
        "---",
      ]);
      expect(Array.from(document.querySelectorAll(".codex-panel-diff__line--added"), (row) => row.textContent)).toEqual([
        "++ 短くした文。",
        "↵",
      ]);
      expect(document.querySelector(".codex-panel-diff__line--hunk")?.textContent).toBe("Final newline added");
      void act(() => button("Apply").click());

      expect(cm.state.doc.toString()).toBe(`${prefix}${replacement}${suffix}\nLIVE-ONLY TEXT`);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it("invalidates a moved selection even when an interior insertion is undone", async () => {
    const { run, cm } = commandHarness();
    void act(() => {
      run();
    });
    await startGeneration();
    cm.dispatch({ changes: { from: 0, insert: "😀" } });
    expect(document.querySelector(".codex-panel-selection-emphasis")?.textContent).toBe("Revise this sentence.");
    const inside = cm.state.doc.length - 1;
    cm.dispatch({ changes: { from: inside, insert: "!" } });
    expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();
    cm.dispatch({ changes: { from: inside, to: inside + 1 } });
    void act(() => button("Apply").click());
    expect(cm.state.doc.toString()).toBe("😀Revise this sentence.");
  });

  it.each(["changed", "restored", "replaced-file", "renamed-file"])(
    "rejects a %s target and recovers after reselecting and reopening",
    async (change) => {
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
      if (change === "replaced-file") view.file = Object.assign(new TFile(), { path: "Other.md" });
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

      expect(cm.state.doc.toString()).toBe(change === "changed" ? "Edited this sentence." : "Revise this sentence.");
      expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();
      expect(generate).toHaveBeenCalledOnce();
      expect(document.querySelector(".codex-panel-selection-rewrite__status")?.textContent).toMatch(
        /select the text again.*reopen Rewrite selection/i,
      );
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();

      cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: "Edited this sentence." }, selection: { anchor: 0, head: 21 } });
      void act(() => {
        run();
      });
      await startGeneration();
      expect(generate).toHaveBeenCalledTimes(2);
      expect(generate.mock.calls[1]?.[0].prompt).toContain("Selected text:\n```text\nEdited this sentence.\n```");
      void act(() => button("Apply").click());

      expect(cm.state.doc.toString()).toBe("Recovered rewrite.");
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it.each(["resolve", "reject"])("replaces a pending rewrite and ignores its late %s", async (outcome) => {
    const pending = deferred<string>();
    const generate = vi
      .fn<GenerateSelectionRewrite>()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce("Fresh rewrite.");
    const { run, controller, lifetime, cm } = commandHarness({ generate });
    void act(() => {
      run();
    });
    const first = document.querySelector('[role="dialog"]');
    expect(document.querySelector(".codex-panel-selection-emphasis")?.textContent).toBe("Revise this sentence.");
    await startGeneration();
    const previousRequest = generate.mock.calls[0]?.[0];
    expect(previousRequest?.signal.aborted).toBe(false);

    void act(() => {
      run();
    });
    expect(previousRequest?.signal.aborted).toBe(true);
    expect(first?.isConnected).toBe(false);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelectorAll(".codex-panel-selection-emphasis")).toHaveLength(1);
    await startGeneration();

    await act(async () => {
      previousRequest?.onProgress({ type: "reasoning" });
      previousRequest?.onProgress({ type: "preview", text: "Old preview" });
      if (outcome === "resolve") pending.resolve("Old rewrite.");
      else pending.reject(new Error("Old failure"));
    });
    expect(document.querySelector(".codex-panel-selection-rewrite__diff")?.textContent).toContain("Fresh rewrite.");
    void act(() => button("Apply").click());
    expect(cm.state.doc.toString()).toBe("Fresh rewrite.");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();

    void act(() => {
      run();
    });
    void act(() => controller.closeAll());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();
    void act(() => {
      run();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    void act(() => lifetime.unload());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();
    lifetime.unload();
  });

  it("releases an interaction closed during opening and allows a fresh command", () => {
    const { run, cm, controller, view } = commandHarness();
    let detachOnUpdate = false;
    cm.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of(() => {
          if (!detachOnUpdate) return;
          detachOnUpdate = false;
          cm.dom.remove();
        }),
      ),
    });
    detachOnUpdate = true;
    void act(() => {
      expect(run()).toBe(true);
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    view.containerEl.appendChild(cm.dom);
    expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();
    void act(() => {
      run();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.querySelectorAll(".codex-panel-selection-emphasis")).toHaveLength(1);
    void act(() => controller.closeAll());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector(".codex-panel-selection-emphasis")).toBeNull();
  });

  it.each([
    { name: "repeated text inserted before the target", changes: { from: 0, insert: "same\n" }, expected: "same\nsame\nREWRITTEN" },
    {
      name: "successive insertions at the mapped start and end boundaries",
      changes: { from: 5, insert: "😀" },
      nextChanges: { from: 11, insert: "\n" },
      expected: "same\n😀REWRITTEN\n",
    },
    {
      name: "replacement starting at the end boundary",
      noteText: "same\nsame tail",
      changes: { from: 9, to: 14, insert: " edited" },
      expected: "same\nREWRITTEN edited",
    },
    { name: "insertion at the end boundary", changes: { from: 9, insert: " suffix" }, expected: "same\nREWRITTEN suffix" },
    {
      name: "multiple surrounding edits",
      changes: [
        { from: 0, to: 1, insert: "long" },
        { from: 9, insert: " suffix" },
      ],
      expected: "longame\nREWRITTEN suffix",
    },
    { name: "deletion before the target", changes: { from: 0, to: 5 }, expected: "REWRITTEN" },
  ])("keeps the chosen occurrence after $name during generation", async ({ changes, nextChanges, expected, noteText = "same\nsame" }) => {
    const result = deferred<string>();
    const { run, cm } = commandHarness({ noteText, anchor: 5, head: 9, generate: () => result.promise });
    void act(() => {
      run();
    });
    await startGeneration();
    cm.dispatch({ changes });
    if (nextChanges) cm.dispatch({ changes: nextChanges });
    expect(document.querySelector(".codex-panel-selection-emphasis")?.textContent).toBe("same");
    await act(async () => {
      result.resolve("REWRITTEN");
    });
    void act(() => button("Apply").click());
    expect(cm.state.doc.toString()).toBe(expected);
  });

  it("repositions on scroll at the mapped rewrite target after the editor cursor moves", () => {
    const { run, cm } = commandHarness({ noteText: "before TARGET after", anchor: 7, head: 13 });
    vi.mocked(cm.coordsAtPos).mockImplementation((offset) => new DOMRect(offset * 10, 100, 0, 20));
    void act(() => {
      run();
    });
    const root = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(root?.style.left).toBe("130px");

    cm.dispatch({ changes: { from: 0, insert: "++" }, selection: { anchor: 0 } });
    window.dispatchEvent(new Event("scroll"));
    expect(root?.style.left).toBe("150px");
  });

  it("refuses capture without a public editor association", () => {
    const { run, view } = commandHarness();
    Object.assign(view, { editor: undefined });
    expect(run()).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("keeps the command unavailable without a non-empty markdown selection", () => {
    const { run, cm, view } = commandHarness({ noteText: "   Rewrite me", anchor: 0, head: 3 });
    expect(run(true)).toBe(false);
    cm.dispatch({ selection: { anchor: 3, head: cm.state.doc.length } });
    expect(run(true)).toBe(true);
    expect(run(true, {} as MarkdownView)).toBe(false);
    view.file = null;
    expect(run(true)).toBe(false);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

function commandHarness(options: { noteText?: string; anchor?: number; head?: number; generate?: GenerateSelectionRewrite } = {}) {
  const noteText = options.noteText ?? "Revise this sentence.";
  const cm = new EditorView({
    parent: document.body,
    doc: noteText,
    selection: { anchor: options.anchor ?? 0, head: options.head ?? noteText.length },
  });
  // jsdom does not measure CodeMirror's DOM selection geometry.
  vi.spyOn(cm, "coordsAtPos").mockReturnValue(new DOMRect(100, 100, 20, 20));
  const posToOffset = (position: EditorPosition): number => cm.state.doc.line(position.line + 1).from + position.ch;
  const editor = {
    posToOffset,
    offsetToPos: (offset: number) => {
      const line = cm.state.doc.lineAt(offset);
      return { line: line.number - 1, ch: offset - line.from };
    },
    getCursor: (side: "from" | "to" | "head" | "anchor" = "head") => {
      const offset = cm.state.selection.main[side];
      const line = cm.state.doc.lineAt(offset);
      return { line: line.number - 1, ch: offset - line.from };
    },
    getSelection: () => cm.state.sliceDoc(cm.state.selection.main.from, cm.state.selection.main.to),
    getValue: () => cm.state.doc.toString(),
    getRange: (from: EditorPosition, to: EditorPosition) => cm.state.sliceDoc(posToOffset(from), posToOffset(to)),
    replaceRange(replacement: string, from: EditorPosition, to: EditorPosition) {
      cm.dispatch({ changes: { from: posToOffset(from), to: posToOffset(to), insert: replacement } });
    },
  };
  const lifetime = new (class extends Plugin {})({} as never, {} as never);
  lifetime.load();
  let callback: Command["editorCheckCallback"];
  const settings: SelectionRewriteCommandHost["preferences"]["value"] = {
    sendShortcut: "enter",
    rewriteSelectionModel: null,
    rewriteSelectionEffort: null,
  };
  const plugin = {
    preferences: signal(settings),
    register: (cleanup: () => void) => lifetime.register(cleanup),
    registerEditorExtension: (extension: Parameters<Plugin["registerEditorExtension"]>[0]) => {
      cm.dispatch({ effects: StateEffect.appendConfig.of([editorInfoField.init(() => view), extension]) });
    },
    addCommand: (command: Command) => {
      callback = command.editorCheckCallback;
    },
  };
  const view = new MarkdownView({} as never);
  const container = document.body.createDiv();
  container.append(cm.dom);
  Object.assign(view, { containerEl: container });
  view.file = Object.assign(new TFile(), { path: "Draft.md", basename: "Draft" });
  Object.assign(view, { editor });
  const controller = registerSelectionRewriteCommand(plugin as never, options.generate ?? (async () => "Rewritten sentence."));
  cleanups.push(() => {
    lifetime.unload();
    cm.destroy();
  });
  return {
    cm,
    view,
    plugin,
    controller,
    lifetime,
    run: (checking = false, targetView = view) => callback?.(checking, editor as unknown as Editor, targetView),
  };
}

async function startGeneration(): Promise<void> {
  await act(async () => {
    const instruction = document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction");
    if (!instruction) throw new Error("Missing rewrite instruction");
    changeInputValue(instruction, "Make it concise.");
  });
  await act(async () => {
    button("Generate").click();
  });
}

function button(label: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing ${label} button`);
  return element;
}
