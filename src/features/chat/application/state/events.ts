import { normalizeReasoningEffort } from "../../../../domain/runtime/catalog";
import type { ServerInitialization } from "../../../../domain/runtime/metadata";
import { type RuntimePermissionState, runtimePermissionStateOrDefault } from "../../../../domain/runtime/permissions";
import { parseServiceTier } from "../../../../domain/runtime/settings";
import type { ThreadTokenUsage } from "../../../../domain/runtime/usage";
import type { ThreadActivationSnapshot, ThreadReadReceipt } from "../../../../domain/threads/model";
import type { PendingRequestId, PendingUserInput } from "../../domain/pending-requests/model";
import type { CollaborationModeSelection } from "../../domain/runtime/intent";
import type { ActiveThreadRuntimeState, PendingRuntimeIntentState } from "../../domain/runtime/state";
import type { TurnOutcome } from "../../domain/runtime/turn-outcome";
import type { ThreadHistoryPage } from "../../domain/thread-stream/history";
import type { ThreadStreamItem, UserThreadStreamDialogueItem } from "../../domain/thread-stream/items";
import type { RequestAction } from "../pending-requests/state";
import type { SubmissionInput } from "../submission/input-claim";
import type { ForkDraftPreparation } from "../threads/fork-draft";
import type { ComposerAction } from "./composer";
import type { ActiveThreadLifetime, ActiveThreadTarget, ChatConnectionPhase, LoadingResume } from "./model";
import type { PendingWebSubmission } from "./pending-submission";
import type { LoadedHistoryPage } from "./thread-stream";
import type { TurnScopeAction } from "./turn-scope";
import type { GoalDraft, UiAction } from "./ui";

interface ThreadActivationOptions {
  resumeId?: symbol;
  turnDiffs?: ReadonlyMap<string, string>;
  items?: readonly ThreadStreamItem[];
  initialHistoryPage?: ThreadHistoryPage | null;
  activeTurnId?: string | null;
  preserveRequestedRuntimeSettings?: boolean;
  preserveGoalEditor?: boolean;
  expectedPanelTargetRevision?: number;
}

export interface ActiveThreadResumedAction extends ThreadActivationSnapshot, ThreadActivationOptions {
  type: "active-thread.resumed";
  lifetime?: ActiveThreadLifetime;
}

export type ActiveThreadCreatedAction = Omit<ActiveThreadResumedAction, "type"> & { type: "active-thread.created" };

export interface ActiveThreadSettingsAppliedAction extends Omit<ActiveThreadRuntimeState, "serviceTierKnown"> {
  type: "active-thread.settings-applied";
}

export interface ActiveThreadSettingsAppliedActionSettings extends RuntimePermissionState {
  model: string | null;
  modelProvider: string | null;
  effort: string | null;
  collaborationMode: { mode: CollaborationModeSelection };
  serviceTier: string | null;
  approvalsReviewer: ActiveThreadRuntimeState["approvalsReviewer"];
}

type PendingSubmissionAction =
  | { type: "web-submission.pending"; submission: PendingWebSubmission }
  | { type: "web-submission.committed"; submissionId: string }
  | { type: "web-submission.cancelled"; submissionId: string }
  | { type: "web-submission.failed"; submissionId: string }
  | { type: "web-submission.steer-pending"; submissionId: string; item: UserThreadStreamDialogueItem };

export type ChatTransitionAction =
  | { type: "input.deadlines-cleared" }
  | { type: "input.deadline-elapsed"; input: PendingUserInput; expire: (input: PendingUserInput) => void }
  | { type: "history.started"; request: symbol; older: boolean; reply?: (accepted: true) => void }
  | { type: "history.invalidated" }
  | {
      type: "history.finished";
      request: symbol;
      revision: number;
      threadId: string;
      result: LoadedHistoryPage | null;
      onAccepted?: () => void;
    }
  | {
      type: "resume.requested";
      attempt: LoadingResume;
      revision: number;
      intent: "select" | "restore" | "focus";
      reply: (owner: LoadingResume | "current") => void;
    }
  | { type: "resume.finished"; id: symbol }
  | { type: "resume.invalidated" }
  | { type: "input.claimed"; claim: SubmissionInput; revision: number; draft?: string; onAccepted?: () => void }
  | { type: "input.released"; claim: SubmissionInput }
  | { type: "panel.creation-started"; revision: number; onAccepted?: (accepted: true) => void }
  | { type: "panel.cancellation-started"; revision: number; onAccepted?: (accepted: true) => void }
  | { type: "panel.operation-finished"; revision: number }
  | { type: "panel.ephemeral-default-set"; ephemeral: boolean }
  | { type: "panel.ephemeral-choice-set"; ephemeral: boolean }
  | { type: "active-thread.renamed"; threadId: string; name: string | null }
  | { type: "panel.fork-draft-applied"; preparation: ForkDraftPreparation }
  | { type: "active-thread.fork-replacement-settled"; target: ActiveThreadTarget }
  | { type: "connection.scoped-cleared" }
  | { type: "active-thread.cleared"; expectedPanelTargetRevision?: number }
  | ActiveThreadResumedAction
  | ActiveThreadCreatedAction
  | ActiveThreadSettingsAppliedAction
  | { type: "panel.restored-thread-applied"; threadId: string; fallbackTitle: string | null }
  | { type: "panel.restored-thread-renamed"; threadId: string; name: string | null }
  | { type: "panel.view-state-cleared" }
  | { type: "panel.disposed" }
  | { type: "turn.started"; threadId: string; turnId: string }
  | { type: "turn.completed"; turnId: string; outcome: TurnOutcome; turnItems: readonly ThreadStreamItem[] }
  | { type: "turn.optimistic-started"; target: ActiveThreadTarget; item: UserThreadStreamDialogueItem; pendingSubmissionId?: string }
  | { type: "turn.start-acknowledged"; target: ActiveThreadTarget; anchorItemId: string; turnId: string }
  | { type: "turn.start-failed"; target: ActiveThreadTarget; anchorItemId: string }
  | { type: "request.resolved"; requestId: PendingRequestId; resultItem?: ThreadStreamItem }
  | PendingSubmissionAction;

export function resumedThreadAction({
  response,
  ...options
}: ThreadActivationOptions & { response: ThreadActivationSnapshot }): ActiveThreadResumedAction {
  const permissions = runtimePermissionStateOrDefault(response);
  return {
    ...response,
    type: "active-thread.resumed",
    ...permissions,
    lifetime: response.thread.ephemeral ? { kind: "ephemeral", mode: "ordinary" } : { kind: "persistent" },
    ...options,
  };
}

export function activeThreadSettingsAppliedAction(settings: ActiveThreadSettingsAppliedActionSettings): ActiveThreadSettingsAppliedAction {
  const permissions = runtimePermissionStateOrDefault(settings);
  return {
    type: "active-thread.settings-applied",
    model: settings.model,
    modelProvider: settings.modelProvider,
    reasoningEffort: normalizeReasoningEffort(settings.effort),
    collaborationMode: settings.collaborationMode.mode,
    serviceTier: parseServiceTier(settings.serviceTier),
    approvalsReviewer: settings.approvalsReviewer,
    approvalPolicyKnown: true,
    sandboxPolicyKnown: true,
    permissionProfileKnown: true,
    ...permissions,
  };
}

export type ConnectionAction =
  | { type: "connection.status-set"; statusText: string; phase?: ChatConnectionPhase }
  | { type: "connection.initialized"; initializeResponse: ServerInitialization };

type ActiveThreadAction =
  | { type: "active-thread.token-usage-set"; tokenUsage: ThreadTokenUsage | null }
  | { type: "active-thread.read-receipt-set"; receipt: ThreadReadReceipt | null };

export type RuntimeAction =
  | { type: "runtime.pending-intent-patched"; patch: Partial<PendingRuntimeIntentState> }
  | { type: "runtime.pending-intent-confirmed"; intents: Partial<PendingRuntimeIntentState> };

type ChatSliceAction = ConnectionAction | ActiveThreadAction | RuntimeAction | RequestAction | TurnScopeAction | ComposerAction | UiAction;

export type ChatSessionEvent = ChatSliceAction | ChatTransitionAction | { type: "goal.saved"; draft: GoalDraft };
export type EventOf<T extends ChatSessionEvent["type"]> = Extract<ChatSessionEvent, { type: T }>;
