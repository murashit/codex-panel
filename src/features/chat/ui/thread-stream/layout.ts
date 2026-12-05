import { lastCompletedAssistantDialoguesByTurn, threadStreamUserRoles } from "../../domain/thread-stream/conversation";
import type { ThreadStreamDialogueItem, ThreadStreamItem } from "../../domain/thread-stream/items";
import { threadStreamIsAutoReviewDecision } from "../../domain/thread-stream/review-items";
import { isTerminalTurnErrorItem } from "../../domain/thread-stream/turn-error-notices";

import { reviewNotificationPresentation } from "./review-notifications";

const STEERING_ACTIVITY_LABEL = "steering";

export interface ThreadStreamItemAnnotations {
  autoReviewSummaries?: string[];
  reviewNotification?: string;
}

type ThreadStreamActivityGroupItem =
  | {
      type: "item";
      id: string;
      item: ThreadStreamItem;
      annotations?: ThreadStreamItemAnnotations;
    }
  | {
      type: "steering";
      id: string;
      label: typeof STEERING_ACTIVITY_LABEL;
      text: string;
    };

export type ThreadStreamLayoutBlock =
  | {
      type: "item";
      item: ThreadStreamItem;
      annotations?: ThreadStreamItemAnnotations;
    }
  | {
      type: "activityGroup";
      id: string;
      turnId: string;
      summary: string;
      items: ThreadStreamActivityGroupItem[];
    };

export function threadStreamLayoutBlocks(items: readonly ThreadStreamItem[], activeTurnId: string | null): ThreadStreamLayoutBlock[] {
  const { notificationByResultId, foldedNotificationIds } = reviewNotificationPresentation(items);
  const visibleItems = items.filter((item) => !foldedNotificationIds.has(item.id) && !isEmptyCompletedReasoningItem(item));
  const roles = threadStreamUserRoles(visibleItems);
  const autoReviewSummariesByTurn = autoReviewSummariesForTurns(visibleItems);
  const completedOutcomes = lastCompletedAssistantDialoguesByTurn(visibleItems);
  if (activeTurnId !== null) completedOutcomes.delete(activeTurnId);

  const groupedActivities = new Map<string, ThreadStreamActivityGroupItem[]>();
  for (const [index, item] of visibleItems.entries()) {
    const turnId = item.turnId;
    if (!turnId || !completedOutcomes.has(turnId)) continue;
    let activity: ThreadStreamActivityGroupItem;
    if (roles[index] === "steer" && item.kind === "dialogue") {
      activity = steeringActivityGroupItem(item);
    } else {
      if (!isCompletedTurnDetailItem(item, roles[index], completedOutcomes)) continue;
      const notification = notificationByResultId.get(item.id);
      activity = {
        type: "item",
        id: item.id,
        item,
        ...(notification === undefined ? {} : { annotations: { reviewNotification: notification } }),
      };
    }
    const group = groupedActivities.get(turnId) ?? [];
    group.push(activity);
    groupedActivities.set(turnId, group);
  }

  const blocks: ThreadStreamLayoutBlock[] = [];
  for (const [index, item] of visibleItems.entries()) {
    const turnId = item.turnId;
    if (turnId && groupedActivities.has(turnId) && isCompletedTurnDetailItem(item, roles[index], completedOutcomes)) {
      continue;
    }
    if (turnId && completedOutcomes.get(turnId) === item) {
      const groupItems = groupedActivities.get(turnId);
      if (groupItems) {
        blocks.push({ type: "activityGroup", id: `turn-${turnId}-activity`, turnId, summary: "Work details", items: groupItems });
      }
      const autoReviewSummaries = autoReviewSummariesByTurn.get(turnId);
      blocks.push({ type: "item", item, ...(autoReviewSummaries && { annotations: { autoReviewSummaries } }) });
      continue;
    }
    const notification = notificationByResultId.get(item.id);
    blocks.push({ type: "item", item, ...(notification === undefined ? {} : { annotations: { reviewNotification: notification } }) });
  }

  return blocks;
}

function isEmptyCompletedReasoningItem(item: ThreadStreamItem): boolean {
  return item.kind === "reasoning" && item.executionState === "completed" && textForThreadStreamItem(item).trim().length === 0;
}

function steeringActivityGroupItem(item: ThreadStreamItem): ThreadStreamActivityGroupItem {
  return {
    type: "steering",
    id: `steer-activity-${item.id}`,
    label: STEERING_ACTIVITY_LABEL,
    text: textForThreadStreamItem(item),
  };
}

function isCompletedTurnDetailItem(
  item: ThreadStreamItem,
  role: "initiator" | "steer" | null | undefined,
  completedOutcomes: ReadonlyMap<string, ThreadStreamDialogueItem>,
): boolean {
  const turnId = item.turnId;
  if (!turnId || role) return false;
  if (isTerminalTurnErrorItem(item)) return false;
  return completedOutcomes.get(turnId) !== item;
}

function autoReviewSummariesForTurns(items: readonly ThreadStreamItem[]): Map<string, string[]> {
  const byTurn = new Map<string, string[]>();
  for (const item of items) {
    if (!item.turnId || !threadStreamIsAutoReviewDecision(item)) {
      continue;
    }
    const summary = textForThreadStreamItem(item).trim();
    if (!summary) continue;
    const summaries = byTurn.get(item.turnId) ?? [];
    summaries.push(summary);
    byTurn.set(item.turnId, summaries);
  }
  return byTurn;
}

function textForThreadStreamItem(item: ThreadStreamItem): string {
  return "text" in item && typeof item.text === "string" ? item.text : "";
}
