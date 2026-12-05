// @vitest-environment jsdom

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { IconButton, IconRendererProvider, ToolbarIconAction } from "../../../src/shared/ui/icon.dom";
import { renderUiRoot, unmountUiRoot } from "../../../src/shared/ui/preact-root.dom";

describe("UI icons", () => {
  it("renders the host icon on the labelled button", () => {
    const parent = document.createElement("div");
    onTestFinished(() => unmountUiRoot(parent));
    // The Obsidian icon renderer owns the contents of the element it receives.
    const renderIcon = (element: HTMLElement, name: string) => {
      const image = document.createElement("img");
      image.alt = name;
      element.replaceChildren(image);
    };
    renderUiRoot(
      parent,
      <IconRendererProvider renderer={renderIcon}>
        <IconButton icon="copy" label="Copy" />
      </IconRendererProvider>,
    );

    const button = parent.querySelector('[aria-label="Copy"]');
    expect(button?.firstElementChild?.tagName).toBe("IMG");
    expect(button?.querySelector("img")?.alt).toBe("copy");
  });

  it("labels toolbar actions and suppresses clicks while disabled", () => {
    const parent = document.createElement("div");
    onTestFinished(() => unmountUiRoot(parent));
    const onClick = vi.fn();

    renderUiRoot(
      parent,
      <ToolbarIconAction icon="refresh-cw" label="Refresh threads" className="clickable-icon nav-action-button" onClick={onClick} />,
    );

    let action = parent.querySelector<HTMLElement>('[aria-label="Refresh threads"]');
    expect(action?.classList.contains("clickable-icon")).toBe(true);
    expect(action?.classList.contains("nav-action-button")).toBe(true);
    action?.click();
    expect(onClick).toHaveBeenCalledOnce();

    renderUiRoot(
      parent,
      <ToolbarIconAction
        icon="refresh-cw"
        label="Refresh threads"
        className="clickable-icon nav-action-button"
        disabled
        onClick={onClick}
      />,
    );

    action = parent.querySelector<HTMLElement>('[aria-label="Refresh threads"]');
    expect(action?.classList.contains("is-disabled")).toBe(true);
    action?.click();
    expect(onClick).toHaveBeenCalledOnce();
  });
});
