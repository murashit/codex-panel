import type { ThreadSubscriptionInterest } from "../../../../domain/threads/model";
import { activeThreadState, type ChatSessionSnapshot } from "../state/model";

export function panelThreadSubscriptions(state: ChatSessionSnapshot): readonly ThreadSubscriptionInterest[] {
  const thread = activeThreadState(state);
  if (!thread) return [];
  const canResume = thread.lifetime.kind !== "ephemeral";
  const threadIds = new Set([thread.id]);
  if (state.context.activeTurn.turnId) {
    for (const child of state.context.activeTurn.subagents.byThreadId.values()) {
      threadIds.add(child.threadId);
    }
  }
  for (const { type, value } of state.context.requests) {
    if (type === "approval" && value.kind === "humanCommand") threadIds.add(value.threadId);
  }
  return [...threadIds].map((threadId) => ({ threadId, canResume }));
}
