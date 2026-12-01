import type { ReadonlySignal } from "@preact/signals";
import { type Editor, MarkdownView, Notice, type Plugin } from "obsidian";
import type { SendShortcut } from "../../domain/input/send-shortcut";
import { fileReferencePath } from "../../shared/obsidian/file-path.obsidian";
import { openSelectionRewritePopover, type SelectionRewritePopoverHandle } from "./popover.dom";
import type { GenerateSelectionRewrite, SelectionRewriteRuntimeSettings } from "./port";
import type { SelectionRewriteInput } from "./prompt";
import { createRewriteTargets } from "./target.obsidian";

export interface SelectionRewriteCommandHost extends Plugin {
  readonly preferences: ReadonlySignal<{ sendShortcut: SendShortcut } & SelectionRewriteRuntimeSettings>;
}

export interface SelectionRewriteCommandController {
  closeAll(): void;
}

export function registerSelectionRewriteCommand(
  plugin: SelectionRewriteCommandHost,
  generateRewrite: GenerateSelectionRewrite,
): SelectionRewriteCommandController {
  const targets = createRewriteTargets();
  plugin.registerEditorExtension(targets.extension);
  let popover: SelectionRewritePopoverHandle | null = null;
  const closeAll = (): void => {
    popover?.close();
    popover = null;
  };

  plugin.register(closeAll);

  plugin.addCommand({
    id: "rewrite-selection",
    name: "Rewrite selection",
    editorCheckCallback: (checking, editor, view) => {
      if (!(view instanceof MarkdownView) || !view.file) return false;
      const originalText = editor.getSelection();
      if (!originalText.trim()) return false;
      if (checking) return true;

      const viewDocument = view.containerEl.doc;
      const viewWindow = viewDocument.defaultView;
      if (!viewWindow) {
        new Notice("Could not open rewrite popover for this note.");
        return false;
      }

      const targetRange = {
        from: clonePosition(editor.getCursor("from")),
        to: clonePosition(editor.getCursor("to")),
      };
      const input: SelectionRewriteInput = {
        filePath: fileReferencePath(view.file),
        targetRange,
        selectionOffsets: { from: editor.posToOffset(targetRange.from), to: editor.posToOffset(targetRange.to) },
        originalText,
        noteText: editor.getValue(),
      };

      popover?.close();
      const target = targets.capture(editor, view, input.selectionOffsets);
      if (!target) {
        new Notice("Could not track this selection. Reopen the note and try again.");
        return false;
      }
      popover = openSelectionRewritePopover({
        target,
        editor,
        runtimeSettings: () => plugin.preferences.peek(),
        sendShortcut: () => plugin.preferences.peek().sendShortcut,
        input,
        generateRewrite,
        viewDocument,
        viewWindow,
      });
      return true;
    },
  });

  return { closeAll };
}

function clonePosition(position: ReturnType<Editor["getCursor"]>): ReturnType<Editor["getCursor"]> {
  return { line: position.line, ch: position.ch };
}
