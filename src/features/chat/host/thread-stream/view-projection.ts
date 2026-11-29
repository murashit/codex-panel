import type { McpServerRegistration } from "../../../../domain/runtime/tool-inventory";
import type { TurnDiffViewState } from "../../../turn-diff/model";
import { activePanelOperationDecision } from "../../application/panel-operation-policy";
import { activeThreadState, type ChatSessionSnapshot, forkDraft } from "../../application/state/model";
import {
  type ThreadStreamRollbackCandidate,
  threadStreamItems,
  threadStreamRollbackCandidateFromItems,
} from "../../application/state/thread-stream";
import { implementPlanTarget } from "../../application/submission/plan-implementation";
import { activeTurnId, chatTurnBusy } from "../../application/turns/turn-state";
import { type CollaborationModeSelection, collaborationModeIntentValue } from "../../domain/runtime/intent";
import { type ForkCandidate, forkCandidatesFromItems, type PlanImplementationTarget } from "../../domain/thread-stream/conversation";
import type { ThreadStreamItem } from "../../domain/thread-stream/items";
import type { ActiveSubagentActivity } from "../../ui/thread-stream/agent-run-summary";
import { threadStreamViewBlocks } from "../../ui/thread-stream/blocks";
import type { ThreadStreamContext, ThreadStreamDisclosureBucket } from "../../ui/thread-stream/context";
import type { ThreadStreamTextActionTargets, ThreadStreamViewBlock } from "../../ui/thread-stream/model";
import { projectPendingRequestBlock } from "../../ui/thread-stream/pending-requests";
import { subagentActivityPreview } from "../../ui/thread-stream/subagent-preview";
import type { PendingRequestActions } from "./pending-request-actions";

export interface ChatThreadStreamActions {
  rollbackThread: (threadId: string) => void;
  forkThreadFromTurn: (threadId: string, turnId: string, archiveSource: boolean) => void;
  implementPlan: (itemId: string) => void;
  openThreadInAvailableView: (threadId: string) => void;
  openThreadInNewView: (threadId: string) => void;
  openTurnDiff: (state: TurnDiffViewState) => void;
}

export interface ChatThreadStreamDependencies {
  panelId: string;
  vaultPath: string;
  setDisclosureOpen: (bucket: ThreadStreamDisclosureBucket, id: string, open: boolean) => void;
  setForkMenuItem: (itemId: string | null) => void;
  loadOlderTurns: () => void;
  renderObsidianMarkdown: (element: HTMLElement, text: string) => void;
  renderStreamMarkdown: (element: HTMLElement, text: string) => void;
  copyDialogueText: (text: string) => void;
  actions: ChatThreadStreamActions;
  requests: PendingRequestActions;
}

interface ThreadStreamProjection {
  blocks: readonly ThreadStreamViewBlock[];
  context: ThreadStreamContext;
}

export function projectThreadStream(
  model: ChatPanelThreadStreamModel,
  dependencies: ChatThreadStreamDependencies,
  registrations: readonly McpServerRegistration[] | null = null,
): ThreadStreamProjection {
  return {
    blocks: projectThreadStreamBlocks(model, dependencies, registrations),
    context: threadStreamContext(model, dependencies),
  };
}

function threadStreamContext(model: ChatPanelThreadStreamModel, dependencies: ChatThreadStreamDependencies): ThreadStreamContext {
  const forkSourceThreadId = model.forkSourceThreadId ?? model.activeThreadId;
  return {
    activeThreadId: model.activeThreadId,
    disclosures: {
      details: model.disclosureDetails,
      activityGroups: model.disclosureActivityGroups,
      textDetails: model.disclosureTextDetails,
      userDialogueExpanded: model.disclosureUserDialogueExpanded,
    },
    onDisclosureToggle: dependencies.setDisclosureOpen,
    forkMenuItemId: model.forkMenuItemId,
    onForkMenuToggle: dependencies.setForkMenuItem,
    loadOlderTurns: dependencies.loadOlderTurns,
    renderObsidianMarkdown: dependencies.renderObsidianMarkdown,
    renderStreamMarkdown: dependencies.renderStreamMarkdown,
    copyText: dependencies.copyDialogueText,
    onImplementPlan: (target) => {
      dependencies.actions.implementPlan(target.itemId);
    },
    onRollback: () => {
      if (forkSourceThreadId) dependencies.actions.rollbackThread(forkSourceThreadId);
    },
    onFork: (target, archiveSource) => {
      if (forkSourceThreadId) {
        dependencies.actions.forkThreadFromTurn(forkSourceThreadId, target.turnId, archiveSource);
      }
    },
    openThreadInNewView: dependencies.actions.openThreadInNewView,
    openTurnDiff: dependencies.actions.openTurnDiff,
    pendingRequests: {
      controlNamespace: dependencies.panelId,
      actions: dependencies.requests.actions,
      consumeAutoFocus: dependencies.requests.consumeAutoFocus,
    },
  };
}

function projectThreadStreamBlocks(
  model: ChatPanelThreadStreamModel,
  dependencies: ChatThreadStreamDependencies,
  registrations: readonly McpServerRegistration[] | null,
): readonly ThreadStreamViewBlock[] {
  const stream = model.threadStream;
  const canonicalItems = threadStreamItems(stream);
  const items = appendPendingDisplayItems(canonicalItems, model.threadStream.pendingSteers, model.pendingSubmission);
  const workspaceRoot = dependencies.vaultPath;
  const subagentActivities = new Map<string, ActiveSubagentActivity>();
  for (const [threadId, activity] of model.activeTurn.subagents.byThreadId) {
    const preview = activity.statusPreview ?? subagentActivityPreview(activity.latestItem, workspaceRoot);
    subagentActivities.set(threadId, {
      agentLabel: activity.agentLabel,
      liveness: activity.liveness,
      outcome: activity.outcome,
      messagePreview: preview,
    });
  }
  const turnBusy = chatTurnBusy(model.activeTurn);
  const rollbackCandidate = !turnBusy && model.rollbackAllowed ? threadStreamRollbackCandidateFromItems(canonicalItems) : null;
  const forkCandidates = !turnBusy && model.forkAllowed ? forkCandidatesFromItems(canonicalItems) : [];
  const planTarget = implementPlanTarget({
    hasConversation: model.activeThreadId !== null || model.forkSourceThreadId !== null,
    modeAllowed: model.planImplementationAllowed,
    activeTurn: model.activeTurn,
    collaborationMode: model.runtimeCollaborationMode,
    threadStream: stream,
  });
  const textActionTargetsByItemId = textActionTargetsForThreadStreamItems(rollbackCandidate, forkCandidates, planTarget);
  const pendingRequests =
    items.length === 0
      ? null
      : projectPendingRequestBlock({ ...model.requests, registrations, approvalDetails: model.disclosureApprovalDetails });

  return threadStreamViewBlocks({
    activeThreadId: model.activeThreadId,
    activeTurnId: activeTurnId(model.activeTurn),
    historyCursor: model.threadStream.historyCursor,
    loadingHistory: model.threadStream.loadingHistory,
    items,
    workspaceRoot,
    turnDiffs: model.threadStream.turnDiffs,
    textActionTargetsByItemId,
    pendingRequests,
    subagentActivities,
    authRecovery: model.activeTurn.authRecovery,
  });
}

function appendPendingDisplayItems(
  items: readonly ThreadStreamItem[],
  pendingSteers: readonly ThreadStreamItem[],
  pendingSubmission: ChatPanelThreadStreamModel["pendingSubmission"],
): readonly ThreadStreamItem[] {
  if (pendingSteers.length === 0 && !pendingSubmission) return items;
  return [...items, ...pendingSteers, ...(pendingSubmission ? [pendingSubmission.context.item] : [])];
}

function textActionTargetsForThreadStreamItems(
  rollbackCandidate: ThreadStreamRollbackCandidate | null,
  forkCandidates: readonly ForkCandidate[],
  implementPlanTarget: PlanImplementationTarget | null,
): ReadonlyMap<string, ThreadStreamTextActionTargets> {
  const byItemId = new Map<string, ThreadStreamTextActionTargets>();
  for (const candidate of forkCandidates) {
    patchTextActionTargets(byItemId, candidate.itemId, { fork: { itemId: candidate.itemId, turnId: candidate.turnId } });
  }
  if (rollbackCandidate) {
    patchTextActionTargets(byItemId, rollbackCandidate.itemId, { rollback: true });
  }
  if (implementPlanTarget) {
    patchTextActionTargets(byItemId, implementPlanTarget.itemId, { implementPlan: implementPlanTarget });
  }
  return byItemId;
}

function patchTextActionTargets(
  byItemId: Map<string, ThreadStreamTextActionTargets>,
  itemId: string,
  patch: ThreadStreamTextActionTargets,
): void {
  byItemId.set(itemId, { ...byItemId.get(itemId), ...patch });
}

export interface ChatPanelThreadStreamModel {
  readonly activeThreadId: string | null;
  readonly mcpRegistrationThreadId: string | null;
  readonly forkSourceThreadId: string | null;
  readonly forkAllowed: boolean;
  readonly rollbackAllowed: boolean;
  readonly planImplementationAllowed: boolean;
  readonly activeTurn: ChatSessionSnapshot["context"]["activeTurn"];
  readonly runtimeCollaborationMode: CollaborationModeSelection;
  readonly threadStream: ChatSessionSnapshot["context"]["threadStream"];
  readonly pendingSubmission: ChatSessionSnapshot["context"]["pendingSubmission"];
  readonly requests: ChatSessionSnapshot["context"]["requests"];
  readonly disclosureDetails: ChatSessionSnapshot["context"]["ui"]["disclosures"]["details"];
  readonly disclosureActivityGroups: ChatSessionSnapshot["context"]["ui"]["disclosures"]["activityGroups"];
  readonly disclosureTextDetails: ChatSessionSnapshot["context"]["ui"]["disclosures"]["textDetails"];
  readonly disclosureUserDialogueExpanded: ChatSessionSnapshot["context"]["ui"]["disclosures"]["userDialogueExpanded"];
  readonly disclosureApprovalDetails: ChatSessionSnapshot["context"]["ui"]["disclosures"]["approvalDetails"];
  readonly forkMenuItemId: ChatSessionSnapshot["context"]["ui"]["forkMenuItemId"];
}

export function selectChatPanelThreadStream(state: ChatSessionSnapshot): ChatPanelThreadStreamModel {
  const activeThread = activeThreadState(state);
  return {
    activeThreadId: activeThread?.id ?? null,
    mcpRegistrationThreadId:
      state.context.connection.phase.kind === "connected" &&
      state.context.requests.pendingMcpElicitations.some((item) => item.params.environmentId !== null)
        ? (activeThread?.id ?? null)
        : null,
    forkSourceThreadId: forkDraft(state)?.sourceThreadId ?? null,
    forkAllowed: activePanelOperationDecision(state, "fork").kind === "allowed",
    rollbackAllowed: activePanelOperationDecision(state, "rollback").kind === "allowed",
    planImplementationAllowed: activePanelOperationDecision(state, "implement-plan").kind === "allowed",
    activeTurn: state.context.activeTurn,
    runtimeCollaborationMode: collaborationModeIntentValue(
      state.context.runtime.pending.collaborationMode,
      state.context.runtime.active.collaborationMode,
    ),
    threadStream: state.context.threadStream,
    pendingSubmission: state.context.pendingSubmission,
    requests: state.context.requests,
    disclosureDetails: state.context.ui.disclosures.details,
    disclosureActivityGroups: state.context.ui.disclosures.activityGroups,
    disclosureTextDetails: state.context.ui.disclosures.textDetails,
    disclosureUserDialogueExpanded: state.context.ui.disclosures.userDialogueExpanded,
    disclosureApprovalDetails: state.context.ui.disclosures.approvalDetails,
    forkMenuItemId: state.context.ui.forkMenuItemId,
  };
}
