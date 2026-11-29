import type { ThreadStreamDialogueItem, UserThreadStreamDialogueItem } from "../../../../src/features/chat/domain/thread-stream/items";

export function userDialogueFixture(
  id: string,
  text: string,
  fields: Partial<UserThreadStreamDialogueItem> = {},
): UserThreadStreamDialogueItem {
  return { id, text, kind: "dialogue", role: "user", dialogueKind: "user", ...fields };
}
type Assistant = Extract<ThreadStreamDialogueItem, { dialogueKind: "assistantResponse" }>;
type Plan = Extract<ThreadStreamDialogueItem, { dialogueKind: "proposedPlan" }>;
export function assistantDialogueFixture(id: string, text: string, fields: Partial<Assistant> = {}): Assistant {
  return { id, text, kind: "dialogue", role: "assistant", dialogueKind: "assistantResponse", dialogueState: "completed", ...fields };
}
export function planDialogueFixture(id: string, text: string, fields: Partial<Plan> = {}): Plan {
  return { id, text, kind: "dialogue", role: "assistant", dialogueKind: "proposedPlan", dialogueState: "completed", ...fields };
}
