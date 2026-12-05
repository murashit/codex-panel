import { describe, expect, it, vi } from "vitest";

import { executePanelDynamicTool } from "../../../../src/features/chat/application/dynamic-tools";

describe("Codex Panel dynamic tools", () => {
  it.each([
    { case: "a missing namespace", namespace: null, tool: "resolve_wikilinks" },
    { case: "another namespace", namespace: "other", tool: "resolve_wikilinks" },
    { case: "an unknown tool", namespace: "codex_panel", tool: "other" },
  ])("returns a tool failure for $case", ({ namespace, tool }) => {
    const resolveWikilinks = vi.fn();

    const response = executePanelDynamicTool({ ...toolCall(), namespace, tool }, { resolveWikilinks, listNotes: vi.fn() });

    expect(response.success).toBe(false);
    expect(response.contentItems[0]).toMatchObject({ type: "inputText", text: expect.stringContaining("Unknown") });
    expect(resolveWikilinks).not.toHaveBeenCalled();
  });
});

function toolCall() {
  return {
    namespace: "codex_panel",
    tool: "resolve_wikilinks",
    arguments: { sourcePath: "Notes/Source.md", wikilinks: ["[[Target]]"] },
  };
}
