import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import {
  appendDialogueDelta,
  appendTextStreamingDelta,
  appendToolOutputStreamingDelta,
} from "../../../../../src/features/chat/domain/thread-stream/streaming-items";
import { assistantDialogueFixture } from "../../support/dialogue";

describe("streaming item deltas", () => {
  it("preserves assistant, plan, and tool output across arbitrary chunk boundaries", () => {
    const chunk = fc.string({ unit: fc.constantFrom("<", ">", "/", "\n", "a", " ", "あ", "😀"), maxLength: 20 });
    fc.assert(
      fc.property(fc.array(chunk, { minLength: 1, maxLength: 10 }), (chunks) => {
        const expected = chunks.join("");
        const preview = assistantDialogueFixture("rendered-assistant", "start", {
          sourceItemId: "assistant",
          dialogueState: "streaming",
          turnId: "turn",
        });
        const assistant = chunks.reduce<ThreadStreamItem | null>(
          (current, delta) =>
            appendDialogueDelta(current, { dialogueKind: "assistantResponse", itemId: "assistant", turnId: "turn", delta }),
          preview,
        );
        const plan = chunks.reduce<ThreadStreamItem | null>(
          (current, delta) => appendDialogueDelta(current, { dialogueKind: "proposedPlan", itemId: "plan", turnId: "turn", delta }),
          toolItem("previous", "previous output"),
        );
        const tool = chunks.reduce<ThreadStreamItem | null>(
          (current, delta) => appendToolOutputStreamingDelta(current, "tool", "turn", delta, "tool"),
          null,
        );

        expect(assistant).toMatchObject({
          id: "rendered-assistant",
          sourceItemId: "assistant",
          dialogueKind: "assistantResponse",
          text: `start${expected}`,
          turnId: "turn",
        });
        expect(plan).toMatchObject({
          id: "plan",
          sourceItemId: "plan",
          kind: "dialogue",
          dialogueKind: "proposedPlan",
          text: expected,
          turnId: "turn",
        });
        expect(tool).toMatchObject({ output: expected, turnId: "turn" });
      }),
      { examples: [[["<proposed_", "plan>\nWork", "\n</proposed_plan>"]]] },
    );
  });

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

function toolItem(id: string, output: string): ThreadStreamItem {
  return {
    id,
    sourceItemId: id,
    kind: "tool",
    role: "tool",
    toolName: "tool",
    output,
  };
}
