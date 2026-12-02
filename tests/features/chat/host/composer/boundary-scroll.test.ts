// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import {
  type ComposerBoundaryScrollAction,
  composerBoundaryScrollActionFromElement,
} from "../../../../../src/features/chat/host/thread-stream/composer-scroll";

import { installObsidianDomShims } from "../../../../support/dom";

installObsidianDomShims();

describe("composer boundary scroll shortcuts", () => {
  it.each([
    { key: "ArrowUp", cursor: 3, options: {}, expectedDirection: -1 },
    { key: "p", cursor: 3, options: { ctrlKey: true }, expectedDirection: -1 },
    { key: "ArrowDown", cursor: 9, options: {}, expectedDirection: 1 },
    { key: "n", cursor: 9, options: { ctrlKey: true }, expectedDirection: 1 },
  ] as const)("scrolls from a composer edge for $key", ({ key, cursor, options, expectedDirection }) => {
    expect(direction(key, "first\nsecond", cursor, options)).toEqual({
      kind: "scroll-by",
      direction: expectedDirection,
      amount: "text-lines",
    });
  });

  it("scrolls by page from any composer line for PageUp and PageDown", () => {
    expect(direction("PageUp", "first\nsecond", 9)).toEqual({ kind: "scroll-by", direction: -1, amount: "page" });
    expect(direction("PageDown", "first\nsecond", 3)).toEqual({ kind: "scroll-by", direction: 1, amount: "page" });
    expect(direction("PageDown", "first\nsecond", 3, { cursorEnd: 8 })).toEqual({
      kind: "scroll-by",
      direction: 1,
      amount: "page",
    });
    expect(direction("PageDown", "first\nsecond", 3, { repeat: true })).toEqual({
      kind: "scroll-by",
      direction: 1,
      amount: "page",
      repeated: true,
    });
  });

  it("keeps normal cursor movement away from composer edges", () => {
    expect(direction("ArrowUp", "first\nsecond", 8)).toBeNull();
    expect(direction("ArrowDown", "first\nsecond", 3)).toBeNull();
  });

  it("keeps arrow-key selections", () => {
    expect(direction("ArrowUp", "draft", 2, { cursorEnd: 4 })).toBeNull();
    expect(direction("ArrowDown", "draft", 2, { cursorEnd: 4 })).toBeNull();
  });

  it.each(["Home", "End"])("ignores composition and modified %s keys", (key) => {
    expect(direction(key, "", 0, { isComposing: true })).toBeNull();
    expect(direction(key, "", 0, { ctrlKey: true })).toBeNull();
    expect(direction(key, "", 0, { metaKey: true })).toBeNull();
    expect(direction(key, "", 0, { shiftKey: true })).toBeNull();
    expect(direction(key, "", 0, { altKey: true })).toBeNull();
  });
});

function direction(
  key: string,
  value: string,
  cursorStart: number,
  options: Partial<{
    ctrlKey: boolean;
    metaKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    isComposing: boolean;
    repeat: boolean;
    cursorEnd: number;
  }> = {},
): ComposerBoundaryScrollAction | null {
  const composer = document.createElement("textarea");
  composer.value = value;
  composer.setSelectionRange(cursorStart, options.cursorEnd ?? cursorStart);
  return composerBoundaryScrollActionFromElement(new KeyboardEvent("keydown", { ...options, key }), composer);
}
