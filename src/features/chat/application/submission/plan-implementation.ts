import { collaborationModeIntentValue } from "../../domain/runtime/intent";
import { latestImplementablePlanTargetFromItems, type PlanImplementationTarget } from "../../domain/thread-stream/conversation";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, type ChatSessionSnapshot } from "../state/model";
import { threadStreamItems } from "../state/thread-stream";
import type { ComposerSubmissionClaim } from "./input-claim";

const IMPLEMENT_PLAN_PROMPT = "Please implement this plan.";

export interface PlanImplementationHost {
  sessionActor: ChatSessionActor;
  ensureConnected(): Promise<boolean>;
  claimSubmission(text: string): Promise<ComposerSubmissionClaim | null>;
  sendTurnText(claim: ComposerSubmissionClaim): Promise<void>;
  requestDefaultCollaborationModeForNextTurn(): void;
}

export function canImplementPlan(state: ChatSessionSnapshot): boolean {
  const { runtime } = state.context;
  return (
    (activeThreadId(state) !== null || state.matches("fork-draft")) &&
    !state.hasTag("turn-busy") &&
    activePanelOperationDecision(state, "implement-plan").kind === "allowed" &&
    collaborationModeIntentValue(runtime.pending.collaborationMode, runtime.active.collaborationMode) === "plan"
  );
}

function implementPlanTarget(state: ChatSessionSnapshot): PlanImplementationTarget | null {
  return canImplementPlan(state) ? latestImplementablePlanTargetFromItems(threadStreamItems(state.context.threadStream)) : null;
}

export async function implementPlan(host: PlanImplementationHost, itemId: string): Promise<void> {
  const initial = host.sessionActor.getSnapshot();
  if (itemId !== implementPlanTarget(initial)?.itemId) return;
  const claim = await host.claimSubmission(IMPLEMENT_PLAN_PROMPT);
  if (!claim) return;
  try {
    if (!(await host.ensureConnected())) return;
    const current = host.sessionActor.getSnapshot();
    if (!claim.isCurrent() || itemId !== implementPlanTarget(current)?.itemId) return;

    host.requestDefaultCollaborationModeForNextTurn();
    host.sessionActor.send({ type: "ui.panel-set", panel: null });
    await host.sendTurnText(claim);
  } finally {
    claim.settle("failed");
  }
}
