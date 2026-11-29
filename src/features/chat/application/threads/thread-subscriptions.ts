import type { ThreadSubscriptionInterest } from "../../../../domain/threads/model";
import { activeThreadState, type ChatSessionSnapshot } from "../state/model";
import { activeTurnId } from "../turns/turn-state";

export function panelThreadSubscriptions(state: ChatSessionSnapshot): readonly ThreadSubscriptionInterest[] {
  const thread = activeThreadState(state);
  if (!thread) return [];
  const canResume = thread.lifetime?.kind !== "ephemeral";
  const threadIds = new Set([thread.id]);
  if (activeTurnId(state.context.activeTurn)) {
    for (const child of state.context.activeTurn.subagents.byThreadId.values()) {
      threadIds.add(child.threadId);
    }
  }
  for (const approval of state.context.requests.approvals) {
    if (approval.kind === "humanCommand") threadIds.add(approval.threadId);
  }
  return [...threadIds].map((threadId) => ({ threadId, canResume }));
}
