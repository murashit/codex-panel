import { EditorView } from "@codemirror/view";
import type { App, EventRef, TFile } from "obsidian";
import { MarkdownView } from "obsidian";
import { afterEach, vi } from "vitest";
import { VaultComposerContextReferenceProvider } from "../../../../../src/features/chat/host/obsidian/vault-composer-context-reference-provider.obsidian";
import { editorSelectionEmphasisExtension } from "../../../../../src/shared/obsidian/editor-selection-emphasis.obsidian";
import { markdownFileFixture } from "../../../../support/vault-file";

export const cleanups: (() => void)[] = [];

export function setupVaultComposerContextReferenceProvider() {
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    document.getSelection()?.removeAllRanges();
  });
}

export function readingFixture(ownerDocument = document) {
  const root = ownerDocument.createElement("div");
  const containerEl = ownerDocument.createElement("div");
  containerEl.append(root);
  root.tabIndex = 0;
  const panel = ownerDocument.createElement("textarea");
  ownerDocument.body.append(containerEl, panel);
  cleanups.push(() => {
    containerEl.remove();
    panel.remove();
  });
  let mode: "source" | "preview" = "preview";
  const getEditorSelection = vi.fn(() => "stale editor selection");
  const view = Object.assign(new MarkdownView({} as never), {
    file: markdownFileFixture("Alpha.md"),
    containerEl,
    previewMode: { containerEl: root },
    getMode: () => mode,
    editor: { getSelection: getEditorSelection },
  });
  let active: typeof view | null = view;
  let panelForeground = false;
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const on = (name: string, callback: (...args: unknown[]) => void): EventRef => {
    const callbacks = listeners.get(name) ?? new Set();
    callbacks.add(callback);
    listeners.set(name, callbacks);
    return { __obsidianMockCleanup: () => callbacks.delete(callback) } as unknown as EventRef;
  };
  const emit = (name: string, ...args: unknown[]): void => {
    const snapshot = [...(listeners.get(name) ?? [])];
    for (const callback of snapshot) callback(...args);
  };
  const app = {
    workspace: {
      on,
      getActiveViewOfType: () => active,
      getActiveFile: () => view.file,
      getLeavesOfType: () => [{ view }],
      iterateAllLeaves: (visit: (leaf: { view: typeof view }) => void) => {
        visit({ view });
      },
    },
    vault: { on, getFileByPath: (path: string) => (view.file.path === path ? view.file : null) },
    metadataCache: { fileToLinktext: (file: TFile) => file.basename },
  } as unknown as App;
  const provider = new VaultComposerContextReferenceProvider(app, () => panelForeground);
  cleanups.push(() => provider.dispose());
  return {
    app,
    view,
    root,
    panel,
    provider,
    emit,
    registeredEventNames: () => [...listeners].filter(([, callbacks]) => callbacks.size > 0).map(([name]) => name),
    getEditorSelection,
    setActive: (value: typeof view | null) => {
      active = value;
      panelForeground = value === null;
      emit("active-leaf-change");
    },
    setOtherView: () => {
      active = null;
      panelForeground = false;
      emit("active-leaf-change");
    },
    setMode: (value: typeof mode) => {
      mode = value;
    },
    select: (text: string) => {
      root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      root.textContent = text;
      selectNodeText(root);
      root.dispatchEvent(new Event("pointerup", { bubbles: true }));
    },
  };
}

export function editorFixture(doc = "alpha beta") {
  const fixture = readingFixture();
  fixture.setMode("source");
  const cm = new EditorView({ parent: fixture.view.containerEl, doc, extensions: [editorSelectionEmphasisExtension] });
  const offset = ({ line, ch }: { line: number; ch: number }) => cm.state.doc.line(line + 1).from + ch;
  fixture.getEditorSelection.mockImplementation(() => cm.state.sliceDoc(cm.state.selection.main.from, cm.state.selection.main.to));
  Object.assign(fixture.view.editor, {
    cm,
    getCursor: (side: "from" | "to") => {
      const position = cm.state.selection.main[side];
      const line = cm.state.doc.lineAt(position);
      return { line: line.number - 1, ch: position - line.from };
    },
    posToOffset: offset,
    getRange: (from: { line: number; ch: number }, to: { line: number; ch: number }) => cm.state.sliceDoc(offset(from), offset(to)),
  });
  fixture.provider.contextReferences();
  cleanups.push(() => {
    fixture.provider.dispose();
    cm.destroy();
  });
  return { ...fixture, cm };
}

export function selectNodeText(node: HTMLElement): void {
  const range = node.ownerDocument.createRange();
  range.selectNodeContents(node);
  const selection = node.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}
