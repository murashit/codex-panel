import { describe, expect, it } from "vitest";
import {
  forkCandidates,
  latestImplementablePlanTargetFromItems,
  threadStreamUserRoles,
} from "../../../../../src/features/chat/domain/thread-stream/conversation";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { userDialogueFixture } from "../../support/dialogue";
import { transcriptFromItems } from "../../support/transcript";

describe("shared conversation rules", () => {
  it("preserves supplied order and local steer provenance without consuming the first prompt slot", () => {
    const explicitSteer: ThreadStreamItem = {
      ...userMessage("explicit", "steer", "turn"),
      provenance: { source: "localUser", channel: "optimistic", interaction: "steer", sourceId: "explicit" },
    };
    const items = [
      explicitSteer,
      userMessage("first", "prompt", "turn"),
      userMessage("other", "other prompt", "other", "local-user-1"),
      userMessage("second", "steer", "turn"),
      assistantDialogue("response", "assistantResponse", "completed", "turn"),
    ];
    expect(threadStreamUserRoles(items)).toEqual(["steer", "initiator", "initiator", "steer", null]);
    const partialHistory = items.slice(3);
    expect(threadStreamUserRoles(partialHistory)).toEqual(["initiator", null]);
  });

  it("counts client-id steers but only honors their prefix within a turn", () => {
    expect(
      threadStreamUserRoles([
        userMessage("steer", "steer", "turn", "local-steer-1"),
        userMessage("later", "later", "turn"),
        userMessage("pending", "pending", "", "local-steer-2"),
        {
          ...userMessage("explicit", "steer", ""),
          provenance: { source: "localUser", channel: "optimistic", interaction: "steer", sourceId: "explicit" },
        },
      ]),
    ).toEqual(["steer", "steer", "initiator", "steer"]);
  });

  it("offers forks at each turn’s last completed answer and implementation only for the latest completed plan", () => {
    const first = assistantDialogue("first", "proposedPlan", "completed", "one");
    const second = assistantDialogue("second", "assistantResponse", "completed", "two");
    const plan = assistantDialogue("plan", "proposedPlan", "completed", "one");
    const items = [
      first,
      second,
      plan,
      userMessage("user", "request", "one"),
      { id: "tool", kind: "tool" as const, role: "tool" as const, text: "work", turnId: "two" },
      assistantDialogue("draft-plan", "proposedPlan", "streaming", "two"),
      assistantDialogue("draft", "assistantResponse", "streaming", "two"),
    ];
    expect(latestImplementablePlanTargetFromItems(items)).toEqual({ itemId: "plan" });
    expect(forkCandidates(transcriptFromItems(items))).toEqual([
      { itemId: "plan", turnId: "one" },
      { itemId: "second", turnId: "two" },
    ]);
  });
});

function userMessage(id: string, text: string, turnId: string, clientId?: string | null): ThreadStreamItem {
  return userDialogueFixture(id, text, { turnId, ...(clientId ? { clientId } : {}) });
}

function assistantDialogue(
  id: string,
  dialogueKind: "assistantResponse" | "proposedPlan",
  dialogueState: "streaming" | "completed",
  turnId?: string,
): ThreadStreamItem {
  return {
    id,
    kind: "dialogue",
    dialogueKind,
    dialogueState,
    role: "assistant",
    text: id,
    ...(turnId ? { turnId } : {}),
  };
}
