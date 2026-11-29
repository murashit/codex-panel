import type { ModelMetadata, ReasoningEffort } from "../../../../domain/runtime/catalog";
import type { RuntimeConfigSnapshot } from "../../../../domain/runtime/settings";
import type { RateLimitSnapshot } from "../../../../domain/runtime/usage";
import { activePanelOperationDecision } from "../../application/panel-operation-policy";
import { runtimeSnapshotForChatSlices, threadStreamItemsHaveThreadTurns } from "../../application/runtime/snapshot";
import {
  activeThreadState,
  type ChatActiveThreadState,
  type ChatSessionSnapshot,
  forkDraft,
  isSideChatLifetime,
  panelThreadProvenance,
} from "../../application/state/model";
import { threadStreamItems } from "../../application/state/thread-stream";
import { activeTurnId, chatTurnBusy } from "../../application/turns/turn-state";
import type { RuntimeSnapshot } from "../../domain/runtime/state";
import type { ComposerShellProps } from "../../ui/composer/composer";
import { composerPresentation } from "../../ui/composer/presentation";

export interface ChatPanelComposerRuntimeActions {
  requestModel: (model: string) => Promise<void>;
  requestReasoningEffort: (effort: ReasoningEffort) => Promise<void>;
}

export interface ChatPanelComposerPresenter {
  renderState(model: ChatPanelComposerModel, actions: ChatPanelComposerActions): ComposerShellProps;
}

export interface ChatPanelComposerActions {
  submit: () => void;
  cancelFork?: () => void;
}

export function projectChatPanelComposer(model: ChatPanelComposerModel, actions: ChatPanelComposerRuntimeActions) {
  return composerPresentation(
    {
      snapshot: model,
      disconnected: model.connectionPhase.kind === "failed" || model.connectionPhase.kind === "disconnected",
      sideChatActive: model.sideChatActive,
      inputRestriction:
        model.canAcceptDirectInput === false
          ? "read-only"
          : model.activeThreadSubagent && model.canAcceptDirectInput === null
            ? "agent-unknown"
            : null,
    },
    actions,
  );
}

export interface ChatPanelComposerSharedValues {
  readonly runtimeConfig: RuntimeConfigSnapshot | null;
  readonly models: readonly ModelMetadata[];
  readonly rateLimit: RateLimitSnapshot | null;
}

export interface ChatPanelComposerModel extends RuntimeSnapshot {
  readonly connectionPhase: ChatSessionSnapshot["context"]["connection"]["phase"];
  readonly sideChatActive: boolean;
  readonly forkDraft: boolean;
  readonly canCancelFork: boolean;
  readonly draft: ChatSessionSnapshot["context"]["composer"]["draft"];
  readonly attachmentSavePending: boolean;
  readonly suggestions: ChatSessionSnapshot["context"]["composer"]["suggestions"];
  readonly selectedSuggestionIndex: ChatSessionSnapshot["context"]["composer"]["suggestSelected"];
  readonly activeThreadSubagent: boolean;
  readonly canAcceptDirectInput: ChatActiveThreadState["canAcceptDirectInput"];
  readonly submissionBlockedByPanelPolicy: boolean;
  readonly runtimeSettingsDisabled: boolean;
  readonly webSubmissionPending: boolean;
  readonly webSubmissionCancellable: boolean;
  readonly turnBusy: boolean;
  readonly activeTurnId: string | null;
}

export function selectChatPanelComposer(state: ChatSessionSnapshot, shared: ChatPanelComposerSharedValues): ChatPanelComposerModel {
  const activeThread = activeThreadState(state);
  const lifetime = activeThread?.lifetime;
  const draft = forkDraft(state);
  const sideChat = draft?.kind === "side-chat" ? draft : isSideChatLifetime(lifetime) ? lifetime : null;
  return {
    ...runtimeSnapshotForChatSlices({
      runtimeConfig: shared.runtimeConfig,
      activeThread: { id: activeThread?.id ?? null, tokenUsage: activeThread?.tokenUsage ?? null },
      runtime: state.context.runtime,
      rateLimit: shared.rateLimit,
      hasThreadTurns: hasThreadTurns(state),
      availableModels: shared.models,
    }),
    connectionPhase: state.context.connection.phase,
    sideChatActive: sideChat !== null,
    forkDraft: state.matches("fork-draft"),
    canCancelFork: state.can({ type: "panel.cancellation-started", revision: state.context.panelTargetRevision }),
    draft: state.context.composer.draft,
    attachmentSavePending: state.context.composer.attachmentSavePending,
    suggestions: state.context.composer.suggestions,
    selectedSuggestionIndex: state.context.composer.suggestSelected,
    activeThreadSubagent: panelThreadProvenance(state)?.kind === "subagent",
    canAcceptDirectInput: activeThread?.canAcceptDirectInput ?? null,
    submissionBlockedByPanelPolicy: activePanelOperationDecision(state, "submit").kind === "blocked",
    runtimeSettingsDisabled: activePanelOperationDecision(state, "thread-settings").kind !== "allowed",
    webSubmissionPending: state.context.pendingSubmission !== null,
    webSubmissionCancellable: !!state.context.pendingSubmission?.matches("cancellable"),
    turnBusy: chatTurnBusy(state.context.activeTurn),
    activeTurnId: activeTurnId(state.context.activeTurn),
  };
}

function hasThreadTurns(state: ChatSessionSnapshot): boolean {
  const stream = state.context.threadStream;
  return threadStreamItemsHaveThreadTurns(threadStreamItems(stream));
}
