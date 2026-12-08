import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { signal } from "@preact/signals";
import { type Command, type Editor, type EditorPosition, editorInfoField, MarkdownView, Plugin, TFile } from "obsidian";
import { act } from "preact/test-utils";
import { vi } from "vitest";
import {
  registerSelectionRewriteCommand,
  type SelectionRewriteCommandHost,
} from "../../../src/features/selection-rewrite/command.obsidian";
import type { GenerateSelectionRewrite } from "../../../src/features/selection-rewrite/port";
import { changeInputValue } from "../../support/dom";

const cleanups: Array<() => void> = [];

export function cleanup() {
  void act(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  document.body.replaceChildren();
}

export function commandHarness(options: { noteText?: string; anchor?: number; head?: number; generate?: GenerateSelectionRewrite } = {}) {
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
  let registered: Command | undefined;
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
      registered = command;
    },
  };
  const view = new MarkdownView({} as never);
  const container = document.body.createDiv();
  container.append(cm.dom);
  Object.assign(view, { containerEl: container });
  view.file = Object.assign(new TFile(), { path: "Draft.md", basename: "Draft" });
  Object.assign(view, { editor });
  cleanups.push(() => {
    try {
      lifetime.unload();
    } finally {
      cm.destroy();
    }
  });
  const controller = registerSelectionRewriteCommand(plugin as never, options.generate ?? (async () => "Rewritten sentence."));
  return {
    cm,
    view,
    plugin,
    controller,
    lifetime,
    command: registered,
    run: (checking = false, targetView = view) => registered?.editorCheckCallback?.(checking, editor as unknown as Editor, targetView),
  };
}

export async function startGeneration(): Promise<void> {
  await act(async () => {
    const instruction = document.querySelector<HTMLTextAreaElement>(".codex-panel-selection-rewrite__instruction");
    if (!instruction) throw new Error("Missing rewrite instruction");
    changeInputValue(instruction, "Make it concise.");
  });
  await act(async () => {
    button("Generate").click();
  });
}

export function button(label: string): HTMLButtonElement {
  const element = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!element) throw new Error(`Missing ${label} button`);
  return element;
}
