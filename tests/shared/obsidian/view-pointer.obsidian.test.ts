// @vitest-environment jsdom

import { Component } from "obsidian";
import { expect, it, onTestFinished, vi } from "vitest";
import { registerViewPointerDown } from "../../../src/shared/obsidian/view-pointer.obsidian";
import { popoutWindow } from "../../support/dom";

it("unregisters the migration callback and active document listener on unload", () => {
  const root = document.createElement("div");
  const next = popoutWindow();
  const owner = new Component();
  owner.load();
  onTestFinished(() => owner.unload());
  let migrate: (win: Window) => void = () => undefined;
  const unregister = vi.fn();
  root.onWindowMigrated = (callback) => {
    migrate = callback;
    return unregister;
  };
  const handler = vi.fn();
  registerViewPointerDown(owner, root, handler);
  migrate(next);
  next.document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledOnce();
  owner.unload();
  next.document.dispatchEvent(new Event("pointerdown"));
  expect(handler).toHaveBeenCalledOnce();
  expect(unregister).toHaveBeenCalledOnce();
});
