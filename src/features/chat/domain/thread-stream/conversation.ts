import type { ThreadStreamDialogueItem, ThreadStreamItem } from "./items";
import { isLocalSteerDialogueClientId } from "./local-dialogue-ids";
import type { ThreadTranscript } from "./transcript";

export function threadStreamUserRoles(items: readonly ThreadStreamItem[]): ("initiator" | "steer" | null)[] {
  const seenTurns = new Set<string>();
  return items.map((item) => {
    if (item.kind !== "dialogue" || item.dialogueKind !== "user") return null;
    if (item.provenance?.source === "localUser" && item.provenance.interaction === "steer") return "steer";
    if (!item.turnId) return "initiator";
    const seen = seenTurns.has(item.turnId);
    seenTurns.add(item.turnId);
    return isLocalSteerDialogueClientId(item.clientId) || seen ? "steer" : "initiator";
  });
}

function isCompletedAssistantDialogue(item: ThreadStreamItem): item is ThreadStreamDialogueItem & { turnId: string } {
  return item.kind === "dialogue" && item.dialogueKind !== "user" && !!item.turnId && item.dialogueState === "completed";
}

function isCompletedPlanCandidate(item: ThreadStreamItem): boolean {
  return item.kind === "dialogue" && item.dialogueKind === "proposedPlan" && item.dialogueState === "completed";
}

export interface ForkCandidate {
  itemId: string;
  turnId: string;
}

export interface PlanImplementationTarget {
  itemId: string;
}

export function forkCandidates(history: ThreadTranscript): readonly ForkCandidate[] {
  return history.turns.flatMap((turn) => {
    const outcome = [...turn.items].reverse().find(isCompletedAssistantDialogue);
    return outcome ? [{ itemId: outcome.id, turnId: turn.id }] : [];
  });
}

export function lastCompletedAssistantDialoguesByTurn(items: readonly ThreadStreamItem[]): Map<string, ThreadStreamDialogueItem> {
  const outcomes = new Map<string, ThreadStreamDialogueItem>();
  for (const item of items) {
    if (isCompletedAssistantDialogue(item)) outcomes.set(item.turnId, item);
  }
  return outcomes;
}

export function latestImplementablePlanTargetFromItems(items: readonly ThreadStreamItem[]): PlanImplementationTarget | null {
  const item = [...items].reverse().find(isCompletedPlanCandidate);
  return item ? { itemId: item.id } : null;
}
