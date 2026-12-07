// @vitest-environment jsdom

import { describe, expect, it, onTestFinished } from "vitest";
import { IconButton } from "../../../src/shared/ui/icon.dom";
import { NavRow } from "../../../src/shared/ui/nav-row.dom";
import { renderUiRoot, unmountUiRoot } from "../../../src/shared/ui/preact-root.dom";
import { mountAuthoredStyles } from "../../support/authored-styles";

function mountRow() {
  const style = mountAuthoredStyles();
  const parent = document.createElement("div");
  document.body.append(parent);
  onTestFinished(() => {
    unmountUiRoot(parent);
    parent.remove();
  });

  renderUiRoot(
    parent,
    <NavRow
      main={<input aria-label="Thread name" />}
      actions={<IconButton className="codex-panel-ui__nav-row-action" icon="pencil" label="Rename" />}
    />,
  );

  const row = parent.querySelector<HTMLElement>(".codex-panel-ui__nav-row");
  const slot = parent.querySelector<HTMLElement>(".codex-panel-ui__nav-row-actions");
  const input = parent.querySelector("input");
  const button = parent.querySelector("button");
  if (!row || !slot || !input || !button) throw new Error("Missing navigation row controls");
  return { style, row, slot, input, button };
}

function expectExposed(slot: HTMLElement, button: HTMLButtonElement): void {
  const slotStyle = getComputedStyle(slot);
  expect(slotStyle.overflow).toBe("visible");
  expect(slotStyle.opacity).not.toBe("0");
  const buttonStyle = getComputedStyle(button);
  expect(buttonStyle.visibility).toBe("visible");
  expect(buttonStyle.display).not.toBe("none");
  expect(buttonStyle.pointerEvents).not.toBe("none");
}

describe("navigation row action availability", () => {
  it("clips the action slot at rest and releases it on keyboard focus", () => {
    const { slot, input, button } = mountRow();

    expect(getComputedStyle(slot).overflow).toBe("hidden");

    input.focus();
    expectExposed(slot, button);
    button.focus();
    expectExposed(slot, button);
    button.blur();
    expect(getComputedStyle(slot).overflow).toBe("hidden");
  });

  it("releases the clipped action slot while the pointer is over the row", () => {
    const { style, row, slot, button } = mountRow();
    // jsdom has no pointer hit testing. Supply hover and exercise the authored cascade.
    style.textContent = style.textContent.replaceAll(":hover", "[data-test-hover]");
    row.setAttribute("data-test-hover", "");
    expectExposed(slot, button);
    row.removeAttribute("data-test-hover");
    expect(getComputedStyle(slot).overflow).toBe("hidden");
  });
});
