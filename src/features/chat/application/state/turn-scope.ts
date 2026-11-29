import type { AuthRecoveryProgress } from "../turns/auth-recovery";
import type { SessionContext } from "./model";
import { patchObject } from "./patch";
import {
  type ChatSubagentActivityState,
  initialSubagentActivityState,
  reduceSubagentActivitySlice,
  type SubagentActivityAction,
} from "./subagent-activity";
import { type ChatThreadStreamState, reduceThreadStreamSlice, type ThreadStreamAction, threadStreamActiveState } from "./thread-stream";

export interface ChatActiveTurnState {
  readonly anchorItemId: string | null;
  readonly turnId: string | null;
  readonly subagents: ChatSubagentActivityState;
  readonly authRecovery: AuthRecoveryProgress | null;
}

type AuthRecoveryAction =
  | { type: "auth-recovery.updated"; turnId: string; progress: AuthRecoveryProgress }
  | { type: "auth-recovery.cleared" };

export type TurnScopeAction = ThreadStreamAction | SubagentActivityAction | AuthRecoveryAction;

export interface TurnScopeResult {
  readonly activeTurn: ChatActiveTurnState;
  readonly threadStream: ChatThreadStreamState;
}

export function initialChatActiveTurnState(turnId: string | null = null): ChatActiveTurnState {
  return {
    anchorItemId: null,
    turnId,
    subagents: initialSubagentActivityState(),
    authRecovery: null,
  };
}

export function activeTurnStarted(state: ChatActiveTurnState, threadStream: ChatThreadStreamState, turnId: string): TurnScopeResult {
  // Rows for the newly identified turn may already exist in loaded history or in the provisional segment.
  const stableItems = threadStream.stableItems.filter((item) => item.turnId !== turnId);
  const activeItems = threadStream.stableItems.filter((item) => item.turnId === turnId);
  for (const item of threadStream.activeSegment?.items ?? []) {
    if (item.turnId === turnId || (!item.turnId && state.anchorItemId !== null)) activeItems.push(item);
    else stableItems.push(item);
  }
  return {
    threadStream: { ...threadStream, stableItems, ...threadStreamActiveState(turnId, activeItems, threadStream.pendingSteers) },
    activeTurn: initialChatActiveTurnState(turnId),
  };
}

export function updateAuthRecovery(state: SessionContext, event: AuthRecoveryAction) {
  if (event.type === "auth-recovery.updated" && state.activeTurn.turnId !== event.turnId) return state;
  return patchObject(state, {
    activeTurn: patchObject(state.activeTurn, { authRecovery: event.type === "auth-recovery.updated" ? event.progress : null }),
  });
}

export function updateSubagents(state: SessionContext, event: SubagentActivityAction) {
  const parent = state.activeTurn.turnId;
  if (!parent || ("parentTurnId" in event && event.parentTurnId !== parent)) return state;
  return patchObject(state, {
    activeTurn: patchObject(state.activeTurn, { subagents: reduceSubagentActivitySlice(state.activeTurn.subagents, event) }),
  });
}

export function updateThreadStream(state: SessionContext, event: ThreadStreamAction) {
  return staleThreadStreamAction(state.activeTurn, state.threadStream, event)
    ? state
    : patchObject(state, { threadStream: reduceThreadStreamSlice(state.threadStream, event) });
}

function staleThreadStreamAction(
  activeTurn: ChatActiveTurnState,
  threadStream: ChatThreadStreamState,
  action: ThreadStreamAction,
): boolean {
  const running = activeTurn.turnId;
  switch (action.type) {
    case "thread-stream.assistant-delta-appended":
    case "thread-stream.plan-delta-appended":
    case "thread-stream.item-text-appended":
    case "thread-stream.tool-output-appended":
    case "thread-stream.item-output-appended":
    case "thread-stream.reasoning-completed":
      return action.turnId !== (running ?? threadStream.activeSegment?.turnId);
    case "thread-stream.item-added":
    case "thread-stream.system-item-added":
    case "thread-stream.item-upserted":
    case "thread-stream.user-message-observed":
      return running !== null && Boolean(action.item.turnId) && action.item.turnId !== running;
    default:
      return false;
  }
}
