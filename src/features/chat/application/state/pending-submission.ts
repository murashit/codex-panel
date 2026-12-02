import type { UserThreadStreamDialogueItem } from "../../domain/thread-stream/items";
import { activeThreadId, type ChatSessionSnapshot } from "./model";
export interface PendingWebSubmission {
  readonly id: string;
  readonly item: UserThreadStreamDialogueItem;
  readonly targetThreadId: string | null;
}

export type WebReservation = PendingWebSubmission & { phase: "cancellable" | "committed" };

export function ownsWebReservation(pending: WebReservation | null, id: string, phase: WebReservation["phase"]): boolean {
  return pending?.id === id && pending.phase === phase;
}
export function pendingSubmissionMatches(state: ChatSessionSnapshot, id: string, phase?: WebReservation["phase"]): boolean {
  const pending = state.context.pendingSubmission;
  return (
    state.status === "active" &&
    pending?.id === id &&
    pending.targetThreadId === activeThreadId(state) &&
    (!phase || pending.phase === phase)
  );
}
