// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type ComposerBoundaryScrollAction,
  composerBoundaryScrollActionFromElement,
} from "../../../../../src/features/chat/host/thread-stream/composer-scroll";

import { installObsidianDomShims } from "../../../../support/dom";

installObsidianDomShims();
afterEach(() => vi.restoreAllMocks());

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

  // jsdom supplies no text layout; these measurements test navigation decisions, not wrapping.
  it.each([
    { key: "ArrowUp", cursorTop: 20, expected: true },
    { key: "ArrowUp", cursorTop: 40, expected: false },
    { key: "ArrowDown", cursorTop: 40, expected: false },
    { key: "ArrowDown", cursorTop: 60, expected: true },
  ])("shortcut $key at measured row $cursorTop returns $expected", ({ key, cursorTop, expected }) => {
    const textarea = document.createElement("textarea");
    textarea.value = "a long wrapped line";
    textarea.setSelectionRange(8, 8);
    vi.spyOn(textarea, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 120, 80));
    const positions = new Map([
      [0, 20],
      [8, cursorTop],
      [textarea.value.length, 60],
    ]);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      // The mirror must preserve textarea wrapping inputs before its measurements can be meaningful.
      expect(this.parentElement?.style.whiteSpace).toBe("pre-wrap");
      expect(this.parentElement?.style.overflowWrap).toBe("break-word");
      expect(this.parentElement?.style.width).toBe("120px");
      const position = this.previousSibling?.textContent?.length;
      const top = positions.get(position ?? -1);
      if (top === undefined) throw new Error(`Unexpected caret position: ${String(position)}`);
      return top;
    });

    const action = composerBoundaryScrollActionFromElement(new KeyboardEvent("keydown", { key }), textarea);
    expect(action !== null).toBe(expected);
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
