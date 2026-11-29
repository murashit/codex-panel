import { errorMessage } from "../../../../domain/text/error-message";
import type { ThreadGoal, ThreadGoalStatus, ThreadGoalUpdate } from "../../../../domain/threads/goal";
import { goalChangeItem } from "../../domain/thread-stream/factories/goal-items";
import type { EffectOutcome } from "../effect-outcome";
import type { LocalIdSource } from "../local-id-source";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, capturePanelTargetLease, panelTargetLeaseIsCurrent } from "../state/model";
import type { ComposerSubmissionAdoption } from "../submission/input-claim";
import type { ThreadStartCommand } from "./thread-start-command";

export interface ThreadGoalEffects {
  setThreadGoal(threadId: string, params: ThreadGoalUpdate): Promise<EffectOutcome<void>>;
  clearThreadGoal(threadId: string): Promise<EffectOutcome<void>>;
}

export interface GoalCommandsHost {
  sessionActor: ChatSessionActor;
  addSystemMessage: (text: string) => void;
  effects: ThreadGoalEffects;
  goalQueries: {
    snapshot(threadId: string): ThreadGoal | null | undefined;
  };
  ensureConnected: () => Promise<boolean>;
  startThread: ThreadStartCommand["startThread"];
  ensureRestoredThreadLoaded: () => Promise<boolean>;
}

export interface GoalCommands {
  activeGoal: () => ThreadGoal | null;
  saveObjective: (objective: string, tokenBudget: number | null) => Promise<boolean>;
  setObjective: (objective: string, tokenBudget: number | null, submission?: ComposerSubmissionAdoption) => Promise<boolean>;
  setStatus: (threadId: string, status: ThreadGoalStatus) => Promise<boolean>;
  clear: (threadId: string) => Promise<boolean>;
  startEditingCurrent: () => void;
  startEditing: (threadId: string | null, objective: string, tokenBudget: number | null) => void;
  updateObjectiveDraft: (objective: string) => void;
  closeEditor: () => void;
  setObjectiveExpanded: (threadId: string, expanded: boolean) => void;
}

export function createGoalCommands(host: GoalCommandsHost): GoalCommands {
  return {
    activeGoal: () => currentGoal(host),
    saveObjective: async (objective, tokenBudget) => {
      const editor = host.sessionActor.getSnapshot().context.ui.goalEditor;
      const saved = await saveObjective(host, objective, tokenBudget);
      if (saved && editor.kind === "editing" && host.sessionActor.getSnapshot().context.ui.goalEditor === editor) {
        host.sessionActor.send({ type: "ui.goal-editor-closed" });
      }
      return saved;
    },
    startEditing: (threadId, objective, tokenBudget) => {
      host.sessionActor.send({ type: "ui.goal-editor-started", threadId, objective, tokenBudget });
    },
    updateObjectiveDraft: (objective) => {
      host.sessionActor.send({ type: "ui.goal-editor-draft-updated", objective });
    },
    closeEditor: () => {
      host.sessionActor.send({ type: "ui.goal-editor-closed" });
    },
    setObjectiveExpanded: (threadId, expanded) => {
      host.sessionActor.send({ type: "ui.disclosure-set", bucket: "goalObjectiveExpanded", id: threadId, open: expanded });
    },
    setObjective: (objective, tokenBudget, submission) => saveObjective(host, objective, tokenBudget, submission),
    setStatus: (threadId, status) => setGoal(host, threadId, { status }),
    clear: (threadId) => executeGoalEffect(host, threadId, () => host.effects.clearThreadGoal(threadId)),
    startEditingCurrent: () => {
      void startEditingCurrent(host);
    },
  };
}

async function setNormalizedObjective(
  host: GoalCommandsHost,
  threadId: string,
  objective: string,
  tokenBudget: number | null,
): Promise<boolean> {
  const current = currentGoal(host);
  return setGoal(host, threadId, {
    objective,
    status: current?.status ?? "active",
    tokenBudget,
  });
}

async function saveObjective(
  host: GoalCommandsHost,
  objective: string,
  tokenBudget: number | null,
  submission?: ComposerSubmissionAdoption,
): Promise<boolean> {
  const panelTarget = capturePanelTargetLease(host.sessionActor.getSnapshot());
  if (!(await prepareGoalMutation(host)) || !panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) return false;
  if (submission && !submission.isCurrent()) return false;
  const normalized = objective.trim();
  if (!normalized) {
    host.addSystemMessage("Goal objective cannot be empty.");
    return false;
  }
  const threadId = activeThreadId(host.sessionActor.getSnapshot());
  if (!threadId) return startThreadAndSaveObjective(host, normalized, tokenBudget, submission);
  return setNormalizedObjective(host, threadId, normalized, tokenBudget);
}

function setGoal(host: GoalCommandsHost, threadId: string, params: ThreadGoalUpdate): Promise<boolean> {
  return executeGoalEffect(host, threadId, () => host.effects.setThreadGoal(threadId, params));
}

async function executeGoalEffect(host: GoalCommandsHost, threadId: string, effect: () => Promise<EffectOutcome<void>>): Promise<boolean> {
  const target = capturePanelTargetLease(host.sessionActor.getSnapshot());
  if (!goalMutationAdmissionIsCurrent(host, threadId)) return false;
  try {
    if (!(await host.ensureConnected()) || !panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), target)) return false;
    if (!goalMutationAdmissionIsCurrent(host, threadId)) return false;
    const outcome = await effect();
    if (outcome.kind === "not-started") return false;
    return panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), target);
  } catch (error) {
    if (panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), target)) host.addSystemMessage(errorMessage(error));
    return false;
  }
}

async function startEditingCurrent(host: GoalCommandsHost): Promise<void> {
  const target = capturePanelTargetLease(host.sessionActor.getSnapshot());
  if (!(await prepareGoalMutation(host)) || !panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), target)) return;
  host.sessionActor.send({ type: "ui.panel-set", panel: null });
  const goal = currentGoal(host);
  host.sessionActor.send({
    type: "ui.goal-editor-started",
    threadId: goal?.threadId ?? null,
    objective: goal?.objective ?? "",
    tokenBudget: goal?.tokenBudget ?? null,
  });
}

async function prepareGoalMutation(host: GoalCommandsHost): Promise<boolean> {
  const decision = activePanelOperationDecision(host.sessionActor.getSnapshot(), "goal-mutation");
  if (decision.kind === "allowed") return true;
  if (decision.kind === "blocked") {
    host.addSystemMessage(decision.message);
    return false;
  }
  const target = capturePanelTargetLease(host.sessionActor.getSnapshot());
  if (!(await host.ensureRestoredThreadLoaded()) || !panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), target)) return false;
  const resumedDecision = activePanelOperationDecision(host.sessionActor.getSnapshot(), "goal-mutation");
  if (resumedDecision.kind === "allowed") return true;
  if (resumedDecision.kind === "blocked") host.addSystemMessage(resumedDecision.message);
  return false;
}

function goalMutationAllowedNow(host: GoalCommandsHost): boolean {
  const decision = activePanelOperationDecision(host.sessionActor.getSnapshot(), "goal-mutation");
  if (decision.kind === "allowed") return true;
  if (decision.kind === "blocked") host.addSystemMessage(decision.message);
  return false;
}

async function startThreadAndSaveObjective(
  host: GoalCommandsHost,
  objective: string,
  tokenBudget: number | null,
  submission?: ComposerSubmissionAdoption,
): Promise<boolean> {
  const panelTarget = capturePanelTargetLease(host.sessionActor.getSnapshot());
  try {
    if (!(await host.ensureConnected())) return false;
    if (!panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget) || !emptyPanelCanStartGoalThread(host)) return false;
    if (submission && !submission.isCurrent()) return false;
    const outcome = await host.startThread(objective);
    if (outcome.kind !== "created-activated" || !panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), outcome.target)) return false;
    return await setNormalizedObjective(host, outcome.target.threadId, objective, tokenBudget);
  } catch (error) {
    if (panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) host.addSystemMessage(errorMessage(error));
    return false;
  }
}

function emptyPanelCanStartGoalThread(host: GoalCommandsHost): boolean {
  const state = host.sessionActor.getSnapshot();
  return state.matches("empty") && activePanelOperationDecision(state, "goal-mutation").kind === "allowed";
}

function goalMutationAdmissionIsCurrent(host: GoalCommandsHost, threadId: string): boolean {
  return activeThreadId(host.sessionActor.getSnapshot()) === threadId && goalMutationAllowedNow(host);
}

function currentGoal(host: GoalCommandsHost): ThreadGoal | null {
  const threadId = activeThreadId(host.sessionActor.getSnapshot());
  return threadId ? (host.goalQueries.snapshot(threadId) ?? null) : null;
}

export function applyGoalChange(
  sessionActor: ChatSessionActor,
  localItemIds: LocalIdSource,
  threadId: string,
  previous: ThreadGoal | null,
  next: ThreadGoal | null,
): void {
  const state = sessionActor.getSnapshot();
  if (activeThreadId(state) !== threadId) return;
  if (goalPresentationChanged(previous, next) && state.context.ui.disclosures.goalObjectiveExpanded.has(threadId)) {
    sessionActor.send({ type: "ui.disclosure-set", bucket: "goalObjectiveExpanded", id: threadId, open: false });
  }
  const item = goalChangeItem(localItemIds.next("goal"), previous, next);
  if (item) sessionActor.send({ type: "thread-stream.item-upserted", item });
}

function goalPresentationChanged(previous: ThreadGoal | null, next: ThreadGoal | null): boolean {
  return (
    previous?.threadId !== next?.threadId ||
    previous?.objective !== next?.objective ||
    previous?.status !== next?.status ||
    previous?.tokenBudget !== next?.tokenBudget
  );
}
