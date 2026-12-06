import type { TurnItem, TurnRecord } from "../../../src/app-server/protocol/turn";
import type { ServerNotification } from "../../../src/generated/app-server/ServerNotification";
export function completedItemNotification(threadId: string, turnId: string, item: TurnItem): ServerNotification {
  return {
    method: "item/completed",
    params: { threadId, turnId, item, completedAtMs: 1 },
  };
}

export function turnCompletedNotification(threadId: string, completedTurn: TurnRecord): ServerNotification {
  return {
    method: "turn/completed",
    params: { threadId, turn: completedTurn },
  };
}

export function agentDeltaNotification(threadId: string, turnId: string, delta: string): ServerNotification {
  return {
    method: "item/agentMessage/delta",
    params: { threadId, turnId, itemId: "agent", delta },
  };
}
