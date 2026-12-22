// @vitest-environment jsdom
/**
 * A Reading view quote survives panel focus and a redraw of the same note. Changing the note retires that
 * capture.
 *
 * ```ts
 * provider.contextReferences() // → switching notes clears the previous selection
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { installObsidianDomShims } from "../../../../support/dom";
import { markdownFileFixture } from "../../../../support/vault-file";
import { definition } from "./reading-capture.model";
import {
  readingFixture,
  selectNodeText,
  setupVaultComposerContextReferenceProvider,
} from "./vault-composer-context-reference-provider.fixture";

installObsidianDomShims();
setupVaultComposerContextReferenceProvider();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/host/obsidian/selection-binding.obsidian.ts"],
  async driver(history, observe) {
    const f = readingFixture();
    const selection = () => {
      const ref = f.provider.contextReferences().selection;
      return ref ? { path: ref.path, text: ref.text } : null;
    };
    const choose = (text: string) => {
      f.root.focus();
      if (history.capture === "mouse") {
        f.select(text);
      } else {
        f.root.textContent = text;
        selectNodeText(f.root);
        f.root.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", shiftKey: true, bubbles: true }));
      }
    };

    choose("First visible passage");
    observe("selected", selection());

    f.panel.focus();
    f.setActive(null);
    f.panel.textContent = "Text in the Panel, not in the note";
    selectNodeText(f.panel);
    document.dispatchEvent(new Event("selectionchange"));
    observe("in Panel", selection());

    f.setActive(f.view);
    if (history.event === "preview redraw") {
      f.root.replaceChildren(document.createTextNode("First visible passage"));
    } else if (history.event === "note modified") {
      f.emit("modify", f.view.file);
    } else if (history.event === "file switch") {
      f.view.file = markdownFileFixture("Beta.md");
      f.emit("file-open", f.view.file);
    } else {
      if (history.capture === "mouse") f.root.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      const native = document.getSelection();
      native?.removeAllRanges();
      if (history.event === "crossing selection") {
        const range = document.createRange();
        range.setStart(f.root, 0);
        range.setEnd(f.panel, 1);
        native?.addRange(range);
      }
      if (history.capture === "mouse") f.root.dispatchEvent(new Event("pointerup", { bubbles: true }));
      else if (history.event === "crossing selection")
        f.root.dispatchEvent(new KeyboardEvent("keyup", { key: "a", ctrlKey: true, bubbles: true }));
      else f.root.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowRight", bubbles: true }));
    }
    await Promise.resolve();
    f.panel.focus();
    f.setActive(null);
    observe("after change", selection());
    f.setActive(f.view);
    choose("Second visible passage");
    observe("fresh selection", selection());
  },
});
