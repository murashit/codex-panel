import { type CollaborationModeSelection, collaborationModeIntentValue } from "../../domain/runtime/intent";
import { latestImplementablePlanTargetFromItems, type PlanImplementationTarget } from "../../domain/thread-stream/conversation";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, type ChatSessionSnapshot } from "../state/model";
import { type ChatThreadStreamState, threadStreamItems } from "../state/thread-stream";
import { type ChatTurnLifecycleState, chatTurnBusy } from "../turns/turn-state";
import type { ComposerSubmissionClaim } from "./input-claim";

const IMPLEMENT_PLAN_PROMPT = "Please implement this plan.";

export interface PlanImplementationHost {
  sessionActor: ChatSessionActor;
  ensureConnected(): Promise<boolean>;
  claimSubmission(text: string): Promise<ComposerSubmissionClaim | null>;
  sendTurnText(claim: ComposerSubmissionClaim): Promise<void>;
  requestDefaultCollaborationModeForNextTurn(): void;
}

interface PlanImplementationState {
  hasConversation: boolean;
  modeAllowed: boolean;
  activeTurn: { lifecycle: ChatTurnLifecycleState };
  collaborationMode: CollaborationModeSelection;
  threadStream: ChatThreadStreamState;
}

function implementPlanTargetFromState(state: ChatSessionSnapshot): PlanImplementationTarget | null {
  return implementPlanTarget({
    hasConversation: activeThreadId(state) !== null || state.matches("fork-draft"),
    modeAllowed: activePanelOperationDecision(state, "implement-plan").kind === "allowed",
    activeTurn: state.context.activeTurn,
    collaborationMode: collaborationModeIntentValue(
      state.context.runtime.pending.collaborationMode,
      state.context.runtime.active.collaborationMode,
    ),
    threadStream: state.context.threadStream,
  });
}

export function implementPlanTarget(state: PlanImplementationState): PlanImplementationTarget | null {
  if (!state.hasConversation || !state.modeAllowed || chatTurnBusy(state.activeTurn) || state.collaborationMode !== "plan") {
    return null;
  }
  return latestImplementablePlanTargetFromItems(threadStreamItems(state.threadStream));
}

export async function implementPlan(host: PlanImplementationHost, itemId: string): Promise<void> {
  const initial = host.sessionActor.getSnapshot();
  if (itemId !== implementPlanTargetFromState(initial)?.itemId) return;
  const claim = await host.claimSubmission(IMPLEMENT_PLAN_PROMPT);
  if (!claim) return;
  try {
    if (!(await host.ensureConnected())) return;
    const current = host.sessionActor.getSnapshot();
    if (!claim.isCurrent() || itemId !== implementPlanTargetFromState(current)?.itemId) return;

    host.requestDefaultCollaborationModeForNextTurn();
    host.sessionActor.send({ type: "ui.panel-set", panel: null });
    await host.sendTurnText(claim);
  } finally {
    claim.settle("failed");
  }
}
