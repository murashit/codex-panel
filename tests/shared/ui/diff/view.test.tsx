// @vitest-environment jsdom

import { describe, expect, it, onTestFinished } from "vitest";

import { RawDiffView } from "../../../../src/shared/ui/diff/view";
import { renderUiRoot, unmountUiRoot } from "../../../../src/shared/ui/preact-root.dom";

describe("shared diff rendering", () => {
  it.each([
    { name: "English words", before: "The quick brown fox", after: "The quick red fox", removed: "brown", added: "red" },
    { name: "Japanese words", before: "吾輩は猫である", after: "吾輩は犬である", removed: "猫", added: "犬" },
    { name: "whitespace-only changes", before: "alpha beta", after: "alpha  beta", removed: " ", added: "  " },
  ])("highlights changed $name", ({ before, after, removed, added }) => {
    const parent = renderDiff(`@@\n-${before}\n+${after}`);

    expect(parent.textContent).toContain(before);
    expect(parent.textContent).toContain(after);
    expect(parent.querySelector(".codex-panel-diff__word--removed")?.textContent).toBe(removed);
    expect(parent.querySelector(".codex-panel-diff__word--added")?.textContent).toBe(added);
  });

  it("pairs changed words by line inside multi-line replacement blocks", () => {
    const parent = renderDiff(
      [
        "@@",
        "-これはdiffのテストです。",
        "-今日は元気です。",
        "-とても元気です。",
        "+これはdiffのてすとです。",
        "+きょうはげんきです。",
        "+とてもげんきです。",
      ].join("\n"),
    );

    const removedHighlights = Array.from(parent.querySelectorAll(".codex-panel-diff__word--removed"), (element) => element.textContent);
    const addedHighlights = Array.from(parent.querySelectorAll(".codex-panel-diff__word--added"), (element) => element.textContent);

    expect(removedHighlights).toEqual(["テスト", "今日", "元気", "元気"]);
    expect(addedHighlights).toEqual(["てすと", "きょう", "げんき", "げんき"]);
  });

  it("pairs additions before removals and keeps unmatched lines in place", () => {
    const parent = renderDiff(["+keep new", "+unpaired", "-keep old", " context", "-only removed"].join("\n"));
    const lines = Array.from(parent.querySelectorAll(".codex-panel-diff__line"));
    expect(lines.map((line) => line.textContent)).toEqual(["keep new", "unpaired", "keep old", " context", "only removed"]);
    expect(lines.map((line) => line.querySelector(".codex-panel-diff__word")?.textContent)).toEqual([
      "new",
      undefined,
      "old",
      undefined,
      undefined,
    ]);
  });

  it("falls back to line-level rendering for large intraline candidates", () => {
    const oldText = `start ${"old ".repeat(600)}end`;
    const newText = `start ${"new ".repeat(600)}end`;
    const parent = renderDiff(`@@\n-${oldText}\n+${newText}`);

    expect(parent.textContent).toContain(oldText);
    expect(parent.textContent).toContain(newText);
    expect(parent.querySelector(".codex-panel-diff__word")).toBeNull();
  });
});

function renderDiff(diff: string): HTMLElement {
  const parent = document.createElement("div");
  onTestFinished(() => unmountUiRoot(parent));
  renderUiRoot(parent, <RawDiffView diff={diff} />);
  return parent;
}
