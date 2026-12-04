import type { ChatSessionSnapshot, SessionContext } from "../state/model";

export function threadSwitchPolicy({ panel, pendingSubmission, activeTurn }: SessionContext, threadId: string | null) {
  if ("thread" in panel && panel.thread.id === threadId) return "allowed";
  if ("draft" in panel && panel.draft.kind === "side-chat") return "allowed";
  if (pendingSubmission) return "blocked";
  if (
    (activeTurn.anchorItemId !== null || activeTurn.turnId !== null) &&
    !("thread" in panel && panel.thread.provenance?.kind === "subagent")
  )
    return "blocked";
  return "draft" in panel ? "fork-ready" : "allowed";
}
export function canSwitchToThread(state: ChatSessionSnapshot, threadId: string | null) {
  const policy = threadSwitchPolicy(state.context, threadId);
  return policy === "allowed" || (policy === "fork-ready" && !state.matches({ display: { "fork-draft": "creating" } }));
}
