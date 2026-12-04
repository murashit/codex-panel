import { collaborationModeIntentValue } from "../../domain/runtime/intent";
import { latestImplementablePlanTargetFromItems, type PlanImplementationTarget } from "../../domain/thread-stream/conversation";
import { activePanelOperationDecision } from "../panel-operation-policy";
import { activeThreadId, type ChatSessionSnapshot } from "../state/model";
import { threadStreamItems } from "../state/thread-stream";
import { submitText, type TextSubmissionHost } from "./submission-workflow";

const IMPLEMENT_PLAN_PROMPT = "Please implement this plan.";

export interface PlanImplementationHost extends TextSubmissionHost {
  requestDefaultCollaborationModeForNextTurn(): void;
}

export function canImplementPlan(state: ChatSessionSnapshot): boolean {
  const { runtime } = state.context;
  return (
    (activeThreadId(state) !== null || state.matches({ display: "fork-draft" })) &&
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
  await submitText(host, IMPLEMENT_PLAN_PROMPT, {
    restoreOnFailure: false,
    whenConnected: () => {
      if (itemId !== implementPlanTarget(host.sessionActor.getSnapshot())?.itemId) return false;
      host.requestDefaultCollaborationModeForNextTurn();
      host.sessionActor.send({ type: "ui.panel-set", panel: null });
      return true;
    },
  });
}
