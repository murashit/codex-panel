import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { userDialogueFixture } from "../../support/dialogue";

export function userDialogue(
  id: string,
  text: string,
  turnId: string,
  clientId?: string,
): Extract<ThreadStreamItem, { dialogueKind: "user" }> {
  return userDialogueFixture(id, text, { copyText: text, turnId, ...(clientId ? { clientId } : {}) });
}
