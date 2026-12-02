import type { Editor } from "obsidian";

export function editorSelectionRange(editor: Editor) {
  const from = editor.getCursor("from");
  const to = editor.getCursor("to");
  return { from: { line: from.line, ch: from.ch }, to: { line: to.line, ch: to.ch } };
}
