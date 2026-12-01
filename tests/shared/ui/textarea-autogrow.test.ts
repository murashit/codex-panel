// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import { disposeTextareaHeightMirrors, syncTextareaHeight } from "../../../src/shared/ui/textarea-autogrow.measure";
import { installObsidianDomShims } from "../../support/dom";

installObsidianDomShims();

afterEach(() => {
  disposeTextareaHeightMirrors();
  vi.restoreAllMocks();
});

it("grows to fit the draft, scrolls at the height limit and shrinks after deletion", () => {
  const textarea = document.createElement("textarea");
  // jsdom has no text layout. Model short, unwrapped lines with a measured height of 20px each.
  vi.spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLTextAreaElement) {
    return this.value.split("\n").length * 20;
  });

  const resize = (value: string) => {
    textarea.value = value;
    syncTextareaHeight(textarea, { minHeightFallback: 32, maxHeightFallback: 60 });
    return [textarea.style.height, textarea.style.overflowY];
  };

  expect(resize("one\ntwo")).toEqual(["40px", "hidden"]);
  expect(resize("one\ntwo\nthree")).toEqual(["60px", "hidden"]);
  expect(resize("one\ntwo\nthree\nfour")).toEqual(["60px", "auto"]);
  expect(resize("")).toEqual(["32px", "hidden"]);
  expect(document.querySelectorAll(".codex-panel-textarea-height-mirror").length).toBeLessThanOrEqual(1);
});
