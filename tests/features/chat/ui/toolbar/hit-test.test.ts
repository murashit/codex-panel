// @vitest-environment jsdom

import { expect, it } from "vitest";
import { toolbarOutsidePointerHit } from "../../../../../src/features/chat/ui/toolbar/hit-test.dom";
import { popoutWindow } from "../../../../support/dom";

it("recognizes toolbar descendants in a separate view window", () => {
  const viewWindow = popoutWindow();
  const root = viewWindow.document.createElement("div");
  const panel = root.appendChild(viewWindow.document.createElement("div"));
  panel.className = "codex-panel__toolbar-panel";
  const target = panel.appendChild(viewWindow.document.createElement("button"));

  const event = new PointerEvent("pointerdown", { bubbles: true });
  target.dispatchEvent(event);
  expect(toolbarOutsidePointerHit(event, root, viewWindow)).toEqual({
    insideToolbarPanel: true,
    insideArchiveConfirm: false,
  });
});
