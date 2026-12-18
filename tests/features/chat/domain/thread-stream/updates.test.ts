import { describe, expect, it } from "vitest";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { completeReasoningItems } from "../../../../../src/features/chat/domain/thread-stream/updates";
import { transcriptFromItems } from "../../support/transcript";
import { commandItem } from "./updates.fixture";

describe("thread stream item updates", () => {
  it("preserves streamed file changes when completion omits them and adopts final changes", () => {
    const streamedChange = fileChangeItem("f1", "Running", [{ kind: "update", path: "src/a.ts", diff: "@@ streamed" }]);
    const completedChange = fileChangeItem("f1", "Completed", []);

    expect(transcriptFromItems([streamedChange]).upsert(completedChange).items[0]).toMatchObject({
      statusLabel: "Completed",
      changes: streamedChange.changes,
    });

    const finalChanges = [{ kind: "update", path: "src/a.ts", diff: "@@ complete" }];
    expect(transcriptFromItems([streamedChange]).upsert(fileChangeItem("f1", "Completed", finalChanges)).items[0]).toMatchObject({
      changes: finalChanges,
    });
  });

  it("completes reasoning only for the selected turn and leaves other items unchanged", () => {
    const selected = reasoningItem("selected", "turn");
    const otherTurn = reasoningItem("other", "other-turn");
    const command = { ...commandItem("command", "Running"), turnId: "turn" } satisfies ThreadStreamItem;

    const result = completeReasoningItems([selected, otherTurn, command], "turn");

    expect(result).toEqual([{ ...selected, statusLabel: "Completed", executionState: "completed" }, otherTurn, command]);
    expect(selected.executionState).toBe("running");
    expect(result[1]).toBe(otherTurn);
    expect(result[2]).toBe(command);
    expect(completeReasoningItems(result, "turn")).toBe(result);
  });
});

function fileChangeItem(
  id: string,
  statusLabel: string,
  changes: Extract<ThreadStreamItem, { kind: "fileChange" }>["changes"],
): Extract<ThreadStreamItem, { kind: "fileChange" }> {
  return { id, kind: "fileChange", role: "tool", statusLabel, changes };
}

function reasoningItem(id: string, turnId: string): Extract<ThreadStreamItem, { kind: "reasoning" }> {
  return { id, kind: "reasoning", role: "tool", text: id, turnId, statusLabel: "Running", executionState: "running" };
}
