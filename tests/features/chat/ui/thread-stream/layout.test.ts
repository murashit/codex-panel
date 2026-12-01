import { describe, expect, it } from "vitest";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { threadStreamLayoutBlocks } from "../../../../../src/features/chat/ui/thread-stream/layout";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { taskProgressFixture } from "../../support/thread-stream";

const noDiffs = new Map<string, string>();

function commandItem(id: string, text: string, turnId: string): ThreadStreamItem {
  return {
    id,
    kind: "command",
    role: "tool",
    turnId,
    commandTarget: { kind: "command", commandLine: text },
    command: text,
    cwd: "/vault",
    statusLabel: "Completed",
    executionState: "completed",
  };
}

function fileChangeItem(id: string, turnId: string): ThreadStreamItem {
  return {
    id,
    kind: "fileChange",
    role: "tool",
    turnId,
    statusLabel: "Completed",
    executionState: "completed",
    changes: [{ kind: "update", path: "src/main.ts", diff: "" }],
  };
}

function autoReviewResultItem(id: string, turnId: string, text = "Auto-review approved: npm test"): ThreadStreamItem {
  return {
    reviewKind: "automaticResult",
    id,
    kind: "reviewResult",
    role: "tool",
    text,
    turnId,
    provenance: { source: "appServer", channel: "notification", event: "autoReview", sourceItemId: id },
    executionState: "completed",
  };
}

describe("display block grouping keeps thread stream details subordinate to conversation messages", () => {
  it("keeps a terminal turn error visible outside collapsed work details", () => {
    const items: ThreadStreamItem[] = [
      userDialogueFixture("u1", "do it", { turnId: "t1" }),
      commandItem("c1", "npm test", "t1"),
      assistantDialogue("a1", "The check stopped.", "t1"),
      {
        id: "turn-error:t1",
        kind: "system",
        role: "system",
        text: "The provider stopped responding.",
        turnId: "t1",
        provenance: { source: "panel", channel: "notice", reason: "turnError", sourceId: "t1" },
      },
    ];

    expect(
      threadStreamLayoutBlocks(items, null, "/vault", noDiffs).map((block) => (block.type === "item" ? block.item.id : block.id)),
    ).toEqual(["u1", "turn-t1-activity", "a1", "turn-error:t1"]);
  });

  it("groups completed hook and review logs before the final assistant message", () => {
    const items: ThreadStreamItem[] = [
      userDialogueFixture("u1", "do it", { turnId: "t1" }),
      {
        id: "hook-1",
        kind: "hook",
        role: "tool",
        text: "userPromptSubmit: Saving jj baseline",
        toolName: "hook",
        turnId: "t1",
        statusLabel: "Completed",
      },
      commandItem("c1", "npm test", "t1"),
      { id: "r1", kind: "reasoning", role: "tool", text: "thinking", turnId: "t1", statusLabel: "Completed" },
      autoReviewResultItem("review-1", "t1"),
      {
        id: "review-warning",
        kind: "reviewResult",
        reviewKind: "message",
        role: "tool",
        text: "Auto-review approved: npm test",
        turnId: "t1",
      },
      autoReviewResultItem("review-2", "t1"),
      {
        id: "manual-approval",
        kind: "approvalResult",
        role: "tool",
        text: "Auto-review approved: npm test",
        turnId: "t1",
        approval: { status: "allowed", scope: "turn", request: "Approval", auditFacts: [] },
      },
      assistantDialogue("a1", "done", "t1"),
    ];

    const blocks = threadStreamLayoutBlocks(items, null, "/vault", noDiffs);

    expect(blockIds(blocks)).toEqual(["u1", "turn-t1-activity", "a1"]);
    expect(blocks[1]).toMatchObject({
      summary: "Work details",
      items: [
        { item: { id: "hook-1" } },
        { item: { id: "c1" } },
        { item: { id: "r1" } },
        { item: { id: "review-1" } },
        { item: { id: "review-warning" } },
        { item: { id: "review-2" } },
        { item: { id: "manual-approval" } },
      ],
    });
    expect(blocks[2]).toMatchObject({
      item: { id: "a1" },
      annotations: { autoReviewSummaries: ["Auto-review approved: npm test", "Auto-review approved: npm test"] },
    });
  });

  it("collapses earlier assistant responses with their turn details", () => {
    const items: ThreadStreamItem[] = [
      userDialogueFixture("u1", "do it", { turnId: "t1" }),
      assistantDialogue("a1", "I'll inspect it.", "t1"),
      commandItem("c1", "rg issue", "t1"),
      assistantDialogue("a2", "I found the cause.", "t1"),
      fileChangeItem("f1", "t1"),
      assistantDialogue("a3", "done", "t1"),
    ];

    const blocks = threadStreamLayoutBlocks(items, null, "/vault", noDiffs);
    expect(blocks.map((block) => block.type)).toEqual(["item", "activityGroup", "item"]);
    expect(blocks[1]).toMatchObject({
      summary: "Work details",
      items: [{ item: { id: "a1" } }, { item: { id: "c1" } }, { item: { id: "a2" } }, { item: { id: "f1" } }],
    });
    expect(blocks[2]).toMatchObject({ item: { id: "a3" } });
  });

  it("keeps completed turn work details attached to the final response even when system messages are interleaved", () => {
    const items: ThreadStreamItem[] = [
      { id: "s1", kind: "system", role: "system", text: "debug before hook" },
      commandItem("c1", "npm test", "t1"),
      { id: "s2", kind: "system", role: "system", text: "debug after hook" },
      assistantDialogue("a1", "done", "t1"),
    ];

    const blocks = threadStreamLayoutBlocks(items, null, "/vault", noDiffs);

    expect(blockIds(blocks)).toEqual(["s1", "s2", "turn-t1-activity", "a1"]);
  });

  it("keeps follow-ups visible and mirrors their order among the completed turn's work details", () => {
    const items: ThreadStreamItem[] = [
      userDialogueFixture("prompt", "do it", { turnId: "t1" }),
      commandItem("search", "rg issue", "t1"),
      userDialogueFixture("first", "also check tests", { turnId: "t1", clientId: "local-steer-1" }),
      commandItem("test", "npm test", "t1"),
      userDialogueFixture("second", "and update docs", { turnId: "t1" }),
      assistantDialogue("answer", "done", "t1"),
    ];
    const blocks = threadStreamLayoutBlocks(items, null, "/vault", noDiffs);
    expect(blockIds(blocks)).toEqual(["prompt", "first", "second", "turn-t1-activity", "answer"]);
    expect(blocks[3]).toMatchObject({
      items: [
        { item: { id: "search" } },
        { type: "steering", label: "steering", text: "also check tests" },
        { item: { id: "test" } },
        { type: "steering", label: "steering", text: "and update docs" },
      ],
    });
  });

  it("keeps active turn activities expanded", () => {
    const items: ThreadStreamItem[] = [
      { id: "r1", kind: "reasoning", role: "tool", text: "thinking", turnId: "t1" },
      assistantDialogue("a1", "done", "t1"),
    ];

    expect(threadStreamLayoutBlocks(items, "t1", "/vault", noDiffs).map((block) => block.type)).toEqual(["item", "item"]);
  });

  it("groups task progress and agent activity inside completed turn work details", () => {
    const items: ThreadStreamItem[] = [
      userDialogueFixture("u1", "do it", { turnId: "t1" }),
      taskProgressItem(),
      {
        id: "agent-1",
        kind: "agent",
        role: "tool",
        coordinationUpdate: "snapshot",
        text: "Spawn agent",
        turnId: "t1",
        action: "spawn",
        status: "completed",
        senderThreadId: "parent",
        targets: [{ threadId: "child" }],
        prompt: null,
        model: null,
        reasoningEffort: null,
        agents: [{ threadId: "child", status: "completed", executionState: "completed", message: null }],
      },
      assistantDialogue("a1", "done", "t1"),
    ];

    const blocks = threadStreamLayoutBlocks(items, null, "/vault", noDiffs);
    expect(blocks[1]).toMatchObject({
      summary: "Work details",
      items: [{ item: { id: "plan-progress-t1" } }, { item: { id: "agent-1" } }],
    });
  });

  it("does not add edited file or auto-review summaries to active turn messages", () => {
    const items: ThreadStreamItem[] = [
      fileChangeItem("f1", "t1"),
      autoReviewResultItem("review-1", "t1"),
      assistantDialogue("a1", "still working", "t1"),
    ];

    const assistantBlock = threadStreamLayoutBlocks(items, "t1", "/vault", noDiffs).find(
      (block) => block.type === "item" && block.item.id === "a1",
    );
    expect(assistantBlock?.type === "item" ? assistantBlock.annotations : null).toBeUndefined();
  });
});

function assistantDialogue(id: string, text: string, turnId: string): ThreadStreamItem {
  return assistantDialogueFixture(id, text, { turnId });
}

function taskProgressItem(): ThreadStreamItem {
  return taskProgressFixture("t1", {
    text: "[>] Patch UI",
    steps: [{ step: "Patch UI", status: "inProgress" }],
    executionState: "running",
  });
}

function blockIds(blocks: ReturnType<typeof threadStreamLayoutBlocks>): string[] {
  return blocks.map((block) => (block.type === "item" ? block.item.id : block.id));
}
