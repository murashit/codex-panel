import { describe, expect, it } from "vitest";

import { completedTurnTitleContext } from "../../../../../src/features/chat/application/threads/title-context";

describe("chat thread title context", () => {
  it("uses the request and final answer displayed for this turn", () => {
    expect(
      completedTurnTitleContext("turn", [
        { id: "user", kind: "dialogue", dialogueKind: "user", role: "user", text: "Visible request", turnId: "turn" },
        {
          id: "assistant",
          kind: "dialogue",
          dialogueKind: "assistantResponse",
          dialogueState: "completed",
          role: "assistant",
          text: "Visible answer",
          turnId: "turn",
        },
      ]),
    ).toEqual({ userRequest: "Visible request", assistantResponse: "Visible answer" });
  });

  it("does not name an incomplete exchange", () => {
    expect(completedTurnTitleContext("turn", [])).toBeNull();
  });

  it("uses a preceding goal event objective when the first completed turn has no user item", () => {
    expect(
      completedTurnTitleContext("turn", [
        {
          id: "goal",
          kind: "goal",
          role: "tool",
          text: "Goal set.",
          action: "set",
          objective: "Name this goal-started thread",
        },
        {
          id: "a1",
          kind: "dialogue",
          role: "assistant",
          text: "Implemented the goal.",
          turnId: "turn",
          dialogueKind: "assistantResponse",
          dialogueState: "completed",
        },
      ]),
    ).toEqual({
      userRequest: "Name this goal-started thread",
      assistantResponse: "Implemented the goal.",
    });
  });
});
