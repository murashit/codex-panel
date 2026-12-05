// @vitest-environment jsdom

import { Component, type Workspace } from "obsidian";
import { expect, it, onTestFinished, vi } from "vitest";
import { registerViewPointerDown } from "../../../src/shared/obsidian/view-pointer.obsidian";
import { popoutWindow } from "../../support/dom";

it("follows the view between open documents and unregisters on unload", () => {
  const root = document.createElement("div");
  const existing = popoutWindow();
  const next = popoutWindow();
  const owner = new Component();
  owner.load();
  onTestFinished(() => owner.unload());
  const on = vi.fn<(event: string, callback: (container: unknown, win: Window) => void) => object>(() => ({}));
  const workspace = {
    on,
    containerEl: document.body,
    iterateAllLeaves: (visit: (leaf: { view: { containerEl: HTMLElement } }) => void) => {
      visit({ view: { containerEl: existing.document.body } });
    },
  } as unknown as Workspace;
  const handler = vi.fn();
  registerViewPointerDown(owner, workspace, root, handler);
  const callback = (name: string) => {
    const entry = on.mock.calls.find(([event]) => event === name);
    if (!entry) throw new Error(`Missing listener for ${name}`);
    return entry[1];
  };
  existing.document.body.appendChild(root);
  existing.document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledOnce();
  handler.mockClear();
  callback("window-open")({}, next);
  next.document.body.appendChild(root);
  document.dispatchEvent(new Event("pointerdown"));
  expect(handler).not.toHaveBeenCalled();
  next.document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledOnce();
  document.adoptNode(root);
  next.document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledTimes(2);
  callback("window-close")({}, next);
  next.document.adoptNode(root);
  next.document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledTimes(2);
  document.adoptNode(root);
  owner.unload();
  document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledTimes(2);
});
