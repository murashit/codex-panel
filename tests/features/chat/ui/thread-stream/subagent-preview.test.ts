import { describe, expect, it } from "vitest";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { subagentActivityPreview } from "../../../../../src/features/chat/ui/thread-stream/subagent-preview";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";

describe("subagent activity preview", () => {
  it("shortens long streamed reasoning after removing its transport label", () => {
    expect(
      subagentActivityPreview(
        {
          id: "reasoning",
          kind: "reasoning",
          role: "tool",
          text: `reasoning: ${"x".repeat(97)}`,
        },
        "/vault",
      ),
    ).toBe(`${"x".repeat(95)}...`);
  });

  it("prefers the active task step", () => {
    expect(
      subagentActivityPreview(
        {
          id: "tasks",
          kind: "taskProgress",
          role: "tool",
          explanation: "Implementation plan",
          steps: [
            { step: "Read code", status: "completed" },
            { step: "Patch notification routing", status: "inProgress" },
          ],
          executionState: "running",
        },
        "/vault",
      ),
    ).toBe("Patch notification routing");
  });

  it("reuses the compact command target summary", () => {
    expect(
      subagentActivityPreview(
        {
          id: "command",
          kind: "command",
          role: "tool",
          commandTarget: { kind: "search", query: "inactive", path: "/vault/src" },
          command: 'rg "inactive" src',
          cwd: "/vault",
          statusLabel: "Running",
        },
        "/vault",
      ),
    ).toBe("inactive in src");
  });

  it("identifies the changed vault file in a subagent activity preview", () => {
    const preview = subagentActivityPreview(
      {
        id: "patch",
        kind: "fileChange",
        role: "tool",
        statusLabel: "Completed",
        changes: [{ kind: "update", path: "/vault/Notes/Plan.md", diff: "+Follow up" }],
      },
      "/vault",
    );
    expect(preview).toBe("Notes/Plan.md");
  });

  it("uses the first non-empty assistant line and omits user items", () => {
    const assistant: ThreadStreamItem = assistantDialogueFixture("answer", "\n  Tests are passing.  \nMore detail");
    const user: ThreadStreamItem = userDialogueFixture("prompt", "Do the work");

    expect(subagentActivityPreview(assistant, "/vault")).toBe("Tests are passing.");
    expect(subagentActivityPreview(user, "/vault")).toBeNull();
    expect(
      subagentActivityPreview(
        { ...assistant, dialogueKind: "proposedPlan", dialogueState: "streaming", text: "<proposed_plan>\nRead code\n</proposed_plan>" },
        "/vault",
      ),
    ).toBe("Read code");
  });
});
