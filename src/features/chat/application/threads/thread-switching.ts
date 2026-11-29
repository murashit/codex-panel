import type { ChatSessionSnapshot, SessionContext } from "../state/model";
import { chatTurnBusy } from "../turns/turn-state";

export function canSwitchToThread(state: ChatSessionSnapshot, threadId: string | null) {
  return canSwitchThread(state.context, threadId, state.matches({ "fork-draft": "creating" }));
}
export function canSwitchThread({ panel, pendingSubmission, activeTurn }: SessionContext, threadId: string | null, creatingFork: boolean) {
  if ("thread" in panel && panel.thread.id === threadId) return true;
  if ("draft" in panel && panel.draft.kind === "side-chat") return true;
  if (pendingSubmission || creatingFork) return false;
  return !chatTurnBusy(activeTurn) || ("thread" in panel && panel.thread.provenance?.kind === "subagent");
}
