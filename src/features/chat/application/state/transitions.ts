import { runtimePermissionStateOrDefault } from "../../../../domain/runtime/permissions";
import type { ThreadRuntimeSnapshot } from "../../../../domain/threads/model";
import { threadMeaningfulTitle } from "../../../../domain/threads/title";
import { type ActiveThreadRuntimeState, initialChatRuntimeState } from "../../domain/runtime/state";
import { turnOutcomeLabel } from "../../domain/runtime/turn-outcome";
import { promptContext } from "../../domain/thread-stream/history";
import { reconcileTurnSnapshot } from "../../domain/thread-stream/turn-snapshot";
import { completeReasoningItems } from "../../domain/thread-stream/updates";
import { initialChatRequestState, resolveChatRequest } from "../pending-requests/state";
import { initialComposerState } from "./composer";
import type { ActiveThreadCreatedAction, ActiveThreadResumedAction, ActiveThreadSettingsAppliedAction, EventOf } from "./events";
import type { SessionContext } from "./model";
import { dataThreadId, resumedTarget } from "./model";
import { patchObject } from "./patch";
import {
  acknowledgeThreadStreamPrompt,
  addPendingSteer,
  initialChatThreadStreamState,
  reduceThreadStreamSlice,
  settleThreadStream,
  threadStreamActiveState,
  threadTranscript,
} from "./thread-stream";
import { activeTurnStarted, initialChatActiveTurnState } from "./turn-scope";
import { clearAllRequestDisclosures, clearResolvedRequestDisclosures, initialUiState } from "./ui";

const STATUS_TURN_RUNNING = "Turn running...";

export function acceptPendingSteer(state: SessionContext, action: EventOf<"turn.steer-pending">): SessionContext {
  return { ...state, threadStream: addPendingSteer(state.threadStream, action.item), pendingSubmission: null };
}

export function activateThread(state: SessionContext, action: ActiveThreadResumedAction | ActiveThreadCreatedAction): SessionContext {
  const details = state.panel;
  const threadId = dataThreadId(state);
  const creating = action.type === "active-thread.created";
  const resume = creating ? null : action;
  const creatingFork = creating && details.draft !== undefined;
  const sameConversation = creating || threadId === action.thread.id;
  const replacement =
    creatingFork && details.draft.kind === "persistent"
      ? details.draft.replacement
      : threadId === action.thread.id
        ? details.forkReplacement
        : undefined;
  const runtimeBase = creating ? state.runtime : initialChatRuntimeState();
  const turnScopedState = clearTurnScopedState(state);
  const nextPanelTargetRevision = creating
    ? state.panelTargetRevision
    : resumedTarget({ threadId, revision: state.panelTargetRevision }, action.thread.id).revision;
  const refreshing = resume && threadId === action.thread.id && !resume.history;
  const threadStream = initialChatThreadStreamState(
    creatingFork ? state.threadStream.history : resume?.history,
    resume?.initialHistoryPage,
    creatingFork ? details.draft.kind === "persistent" : threadId === action.thread.id && state.threadStream.hasPriorTurns,
    refreshing ? [...state.threadStream.offPageContext, ...promptContext(turnScopedState.threadStream.history.items)] : undefined,
  );
  const activeTurnId = resume?.initialHistoryPage?.activeTurnId;
  const restoredTurn = activeTurnId
    ? activeTurnStarted(initialChatActiveTurnState(), threadStream, activeTurnId)
    : { activeTurn: initialChatActiveTurnState(), threadStream };
  return {
    ...turnScopedState,
    panel: {
      ...(replacement ? { forkReplacement: replacement } : {}),
      thread: {
        id: action.thread.id,
        name: action.thread.name,
        preview: action.thread.preview,
        tokenUsage: null,
        lifetime:
          creatingFork && details.draft.kind === "side-chat"
            ? {
                kind: "ephemeral",
                mode: "side-chat",
                sourceThreadId: details.draft.sourceThreadId,
                sourceThreadTitle: details.draft.sourceThreadTitle,
              }
            : action.thread.ephemeral
              ? { kind: "ephemeral", mode: "ordinary" }
              : { kind: "persistent" },
        canAcceptDirectInput: action.canAcceptDirectInput,
        provenance: action.thread.provenance,
      },
    },

    connection: {
      ...state.connection,
      statusText: activeTurnId ? STATUS_TURN_RUNNING : state.connection.statusText,
    },
    resumeAttempt: creating ? null : state.resumeAttempt,
    panelTargetRevision: nextPanelTargetRevision,
    threadReadReceipt: sameConversation ? state.threadReadReceipt : null,
    runtime: {
      ...runtimeBase,
      active: activeRuntimeFromAction(action),
    },
    threadStream: restoredTurn.threadStream,
    activeTurn: restoredTurn.activeTurn,
    pendingSubmission: creating && state.pendingSubmission ? { ...state.pendingSubmission, targetThreadId: action.thread.id } : null,
    requests: sameConversation ? turnScopedState.requests : initialChatRequestState(),
    composer: sameConversation ? state.composer : initialComposerState(),
    ui: creating && !creatingFork ? { ...initialUiState(), goalEditor: state.ui.goalEditor } : initialUiState(),
  };
}

export function applyThreadSettings(state: SessionContext, action: ActiveThreadSettingsAppliedAction): SessionContext {
  return patchObject(state, {
    runtime: {
      ...state.runtime,
      active: activeRuntimeFromAction(action),
    },
  });
}

export function restoreThread(state: SessionContext, threadId: string, fallbackTitle: string | null): SessionContext {
  const cleared = clearThreadScopedState(state);
  return {
    ...cleared,
    connection: { ...state.connection, statusText: "Thread ready to resume." },
    panel: { threadId, fallbackTitle, provenance: null },
  };
}
export function clearView(state: SessionContext): SessionContext {
  const cleared = clearThreadScopedState(state);
  return { ...cleared, connection: { ...state.connection, statusText: "Idle" } };
}
export function settleForkAfterStart(state: SessionContext): SessionContext {
  if (!state.panel.forkReplacement) return state;
  const { forkReplacement: _settled, ...panel } = state.panel;
  return { ...state, panel };
}
export function reduceTurnStartedTransition(
  state: SessionContext,
  action: EventOf<"turn.started" | "turn.start-acknowledged">,
): SessionContext {
  const running = state.activeTurn.turnId === action.turnId;
  const next = running
    ? state
    : patchObject(state, {
        ...activeTurnStarted(state.activeTurn, state.threadStream, action.turnId),
        connection: { ...state.connection, statusText: STATUS_TURN_RUNNING },
      });
  if (action.type === "turn.started") return next;
  const activeSegment = acknowledgeThreadStreamPrompt(next.threadStream.activeSegment, action.anchorItemId, action.turnId);
  return settleForkAfterStart(patchObject(next, { threadStream: patchObject(next.threadStream, { activeSegment }) }));
}

export function reduceTurnCompletedTransition(state: SessionContext, action: EventOf<"turn.completed">): SessionContext {
  const segment =
    threadTranscript(state.threadStream).entries.find((entry) => entry.id === action.turnId)?.items ??
    state.threadStream.activeSegment?.items ??
    [];
  const items = reconcileTurnSnapshot(action.turnItems, segment).map((item) => {
    const source = item.provenance;
    return !item.turnId && source?.source === "localUser" && source.channel === "optimistic" && source.interaction === "prompt"
      ? { ...item, turnId: action.turnId }
      : item;
  });
  return patchObject(state, {
    activeTurn: initialChatActiveTurnState(),
    threadStream: {
      ...settleThreadStream(
        state.threadStream,
        state.threadStream.history.withEntry({ id: action.turnId, items: completeReasoningItems(items, action.turnId) }),
      ),
      hasPriorTurns: true,
    },
    connection: { ...state.connection, statusText: turnOutcomeLabel(action.outcome) },
  });
}

export function reduceTurnOptimisticStartedTransition(state: SessionContext, action: EventOf<"turn.optimistic-started">): SessionContext {
  return patchObject(state, {
    activeTurn: { ...initialChatActiveTurnState(), anchorItemId: action.item.id, turnId: null },
    threadStream: { ...state.threadStream, ...threadStreamActiveState(null, [action.item], state.threadStream.pendingSteers) },
    pendingSubmission: null,
  });
}

export function reduceTurnStartFailedTransition(state: SessionContext, action: EventOf<"turn.start-failed">): SessionContext {
  return patchObject(state, {
    activeTurn: initialChatActiveTurnState(),
    threadStream: settleThreadStream(
      state.threadStream,
      (state.threadStream.activeSegment?.items ?? [])
        .filter((item) => item.id !== action.anchorItemId)
        .reduce((history, item) => history.append(item), state.threadStream.history),
    ),
  });
}

export function reduceRequestResolvedTransition(state: SessionContext, action: EventOf<"request.resolved">): SessionContext {
  const requests = resolveChatRequest(state.requests, action.requestId);
  if (requests === state.requests) return state;
  const threadStream = action.resultItem
    ? reduceThreadStreamSlice(state.threadStream, { type: "thread-stream.item-added", item: action.resultItem })
    : state.threadStream;
  return patchObject(state, {
    requests,
    ui: clearResolvedRequestDisclosures(state.ui, action.requestId),
    threadStream,
  });
}

function clearTurnScopedState(state: SessionContext): SessionContext {
  const items = threadTranscript(state.threadStream);
  return patchObject(state, {
    activeTurn: initialChatActiveTurnState(),
    threadStream: settleThreadStream(state.threadStream, items),
    requests: state.requests.filter(({ type, value }) => type === "approval" && value.kind === "humanCommand"),
    ui: clearAllRequestDisclosures(state.ui),
  });
}

export function clearThreadScopedState(state: SessionContext): SessionContext {
  const cleared = clearTurnScopedState(state);
  return {
    ...cleared,
    resumeAttempt: null,
    panel: {},
    requests: initialChatRequestState(),
    threadReadReceipt: null,
    panelTargetRevision: state.panelTargetRevision + 1,
    runtime: initialChatRuntimeState(),
    threadStream: initialChatThreadStreamState(),
    pendingSubmission: null,
    composer: initialComposerState(),
    ui: initialUiState(),
  };
}

export function expiresOnDisconnect({ panel }: SessionContext) {
  return panel.thread?.lifetime.kind === "ephemeral";
}

export function clearConnectionScopedState(state: SessionContext): SessionContext {
  const panel = state.panel;
  const ephemeralExpired = expiresOnDisconnect(state);
  const details = !panel.thread
    ? panel
    : ephemeralExpired
      ? {}
      : {
          threadId: panel.thread.id,
          fallbackTitle: threadMeaningfulTitle(panel.thread),
          provenance: panel.thread.provenance,
          ...(panel.forkReplacement && { forkReplacement: panel.forkReplacement }),
        };
  const cleared = clearTurnScopedState(state);

  return {
    ...cleared,
    resumeAttempt: null,
    panel: details,
    requests: initialChatRequestState(),

    panelTargetRevision: state.panelTargetRevision + (ephemeralExpired ? 1 : 0),
    runtime: state.panel.draft ? state.runtime : initialChatRuntimeState(),
    threadStream: ephemeralExpired ? initialChatThreadStreamState() : cleared.threadStream,
    pendingSubmission: null,
    composer: state.composer,
  };
}

export function prepareFork(state: SessionContext, action: EventOf<"panel.fork-draft-applied">): SessionContext {
  const { draft, display } = action.preparation;
  return {
    ...clearThreadScopedState(state),
    panel: { draft },
    runtime: action.preparation.runtime,
    threadStream: {
      ...initialChatThreadStreamState(display.history),
      historyCursor: display.historyCursor ?? null,
    },
    composer: { ...initialComposerState(), draft: draft.initialPrompt ?? "" },
    connection: {
      ...state.connection,
      statusText:
        draft.kind === "side-chat" ? "Side chat draft. Send a message to begin." : "Fork draft. Send a message to create the thread.",
    },
  };
}

function activeRuntimeFromAction(action: ThreadRuntimeSnapshot): ActiveThreadRuntimeState {
  return {
    serviceTierKnown: true,
    model: action.model,
    modelProvider: action.modelProvider,
    reasoningEffort: action.reasoningEffort,
    collaborationMode: action.collaborationMode,
    serviceTier: action.serviceTier,
    approvalsReviewer: action.approvalsReviewer,
    approvalPolicyKnown: action.approvalPolicyKnown,
    sandboxPolicyKnown: action.sandboxPolicyKnown,
    permissionProfileKnown: action.permissionProfileKnown,
    ...runtimePermissionStateOrDefault(action),
  };
}
