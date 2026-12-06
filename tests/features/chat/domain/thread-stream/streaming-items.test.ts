import { describe, expect, it } from "vitest";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import {
  appendDialogueDelta,
  appendTextStreamingDelta,
  appendToolOutputStreamingDelta,
} from "../../../../../src/features/chat/domain/thread-stream/streaming-items";
import { assistantDialogueFixture } from "../../support/dialogue";
import { toolItem } from "./streaming-items.fixture";

describe("streaming item deltas", () => {
  it("does not reinterpret an existing source item with an incompatible kind", () => {
    const current = toolItem("shared", "output");

    expect(appendDialogueDelta(current, { dialogueKind: "assistantResponse", itemId: "shared", turnId: "turn", delta: "text" })).toBe(
      current,
    );
    expect(appendTextStreamingDelta(current, "shared", "turn", "reasoning", "text", "reasoning")).toBe(current);
  });

  it("promotes provisional assistant text to a plan and ignores later answer deltas for that plan", () => {
    const response = assistantDialogueFixture("a", "first");
    const plan = appendDialogueDelta(response, { dialogueKind: "proposedPlan", itemId: "a", turnId: "turn", delta: " step" });
    expect(plan).toMatchObject({ dialogueKind: "proposedPlan", text: "first step", dialogueState: "streaming" });
    expect(appendDialogueDelta(plan, { dialogueKind: "assistantResponse", itemId: "a", turnId: "turn", delta: "answer" })).toBe(plan);
  });

  it("supports reasoning output only when the stream consumer opts in", () => {
    const reasoning = {
      id: "reasoning",
      sourceItemId: "reasoning",
      kind: "reasoning",
      role: "tool",
      text: "thinking",
    } satisfies ThreadStreamItem;

    expect(appendToolOutputStreamingDelta(reasoning, "reasoning", "turn", "details", "reasoning")).toBe(reasoning);
    expect(appendToolOutputStreamingDelta(reasoning, "reasoning", "turn", "details", "reasoning", { allowReasoning: true })).toMatchObject({
      output: "details",
      turnId: "turn",
    });
  });
});
