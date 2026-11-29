import { enqueueActions } from "xstate";
import { definedPatch } from "../../../../domain/objects/optional-properties";
import { type ChatRuntimeState, confirmRuntimeIntentState } from "../../domain/runtime/state";
import { threadInputDecision } from "../panel-operation-policy";
import { type RequestAction, reduceRequestSlice } from "../pending-requests/state";
import { type ComposerAction, reduceComposerSlice } from "./composer";
import type { ChatSessionEvent, ConnectionAction, EventOf, RuntimeAction } from "./events";
import { type ChatConnectionState, contextHasActiveTarget, type SessionContext } from "./model";
import { patchObject } from "./patch";
import { advanceSubmission, beginSubmission } from "./pending-submission";
import {
  acceptPendingSteer,
  clearTurnScopedState,
  reduceRequestResolvedTransition,
  reduceTurnCompletedTransition,
  reduceTurnOptimisticStartedTransition,
  reduceTurnStartedTransition,
  reduceTurnStartFailedTransition,
} from "./transitions";
import { updateAuthRecovery, updateSubagents, updateThreadStream } from "./turn-scope";
import { reduceUiSlice, type UiAction } from "./ui";

function onEvent<E extends ChatSessionEvent>(reduce: (state: SessionContext, event: E) => SessionContext) {
  return {
    actions: enqueueActions<SessionContext, E, undefined, ChatSessionEvent, never, never, never>(({ context, event, enqueue }) => {
      const next = reduce(context, event);
      if (next !== context) enqueue.assign(next);
    }),
  };
}
const connection = onEvent((state, event: ConnectionAction) =>
  patchObject(state, { connection: reduceConnectionSlice(state.connection, event) }),
);
const tokenUsage = onEvent((state, event: EventOf<"active-thread.token-usage-set">) => {
  const { panel } = state;
  return "thread" in panel
    ? patchObject(state, { panel: patchObject(panel, { thread: patchObject(panel.thread, { tokenUsage: event.tokenUsage }) }) })
    : state;
});
const readReceipt = onEvent((state, event: EventOf<"active-thread.read-receipt-set">) =>
  patchObject(state, { threadReadReceipt: event.receipt }),
);
const runtime = onEvent((state, event: RuntimeAction) => patchObject(state, { runtime: reduceRuntimeSlice(state.runtime, event) }));
const composer = onEvent((state, event: ComposerAction) => patchObject(state, { composer: reduceComposerSlice(state.composer, event) }));
const requests = onEvent((state, event: RequestAction | EventOf<"request.resolved">) =>
  event.type === "request.resolved"
    ? reduceRequestResolvedTransition(state, event)
    : patchObject(state, { requests: reduceRequestSlice(state.requests, event) }),
);
const ui = onEvent((state, event: UiAction) => patchObject(state, { ui: reduceUiSlice(state.ui, event) }));
export const activeTurnTransitions = {
  "turn.started": {
    guard: ({ context, event }: Args<"turn.started">) => "thread" in context.panel && context.panel.thread.id === event.threadId,
    ...onEvent(reduceTurnStartedTransition),
  },
  "turn.start-acknowledged": { guard: currentTurnReply, ...onEvent(reduceTurnStartedTransition) },
  "turn.start-failed": { guard: currentTurnReply, ...onEvent(reduceTurnStartFailedTransition) },
  "turn.completed": {
    guard: ({ context, event }: Args<"turn.completed">) => context.activeTurn.lifecycle.can(event),
    ...onEvent(reduceTurnCompletedTransition),
  },
  "turn.optimistic-started": {
    guard: ({ context, event }: Args<"turn.optimistic-started">) =>
      contextHasActiveTarget(context, event.target) &&
      "thread" in context.panel &&
      threadInputDecision(context.panel.thread).kind === "allowed" &&
      context.activeTurn.lifecycle.can({ type: event.type, anchorItemId: event.item.id }) &&
      (context.pendingSubmission
        ? !!event.pendingSubmissionId && context.pendingSubmission.can({ type: "prompt/accepted", submissionId: event.pendingSubmissionId })
        : event.pendingSubmissionId === undefined),
    ...onEvent(reduceTurnOptimisticStartedTransition),
  },
};
type Args<T extends ChatSessionEvent["type"]> = { context: SessionContext; event: EventOf<T> };
function currentTurnReply({ context, event }: Args<"turn.start-failed" | "turn.start-acknowledged">) {
  return contextHasActiveTarget(context, event.target) && context.activeTurn.lifecycle.can(event);
}
const updateSubmission = onEvent(
  (state, event: EventOf<"web-submission.committed" | "web-submission.failed" | "web-submission.cancelled">) =>
    patchObject(state, { pendingSubmission: advanceSubmission(state.pendingSubmission, event) }),
);
export const dataTransitions = {
  "runtime.*": runtime,
  "connection.initialized": connection,
  "connection.status-set": connection,
  "thread-stream.*": onEvent(updateThreadStream),
  "auth-recovery.*": onEvent(updateAuthRecovery),
  "subagent-activity.*": onEvent(updateSubagents),
  "ui.*": ui,
  "request.*": requests,
  "composer.*": composer,
  "active-thread.token-usage-set": tokenUsage,
  "active-thread.read-receipt-set": readReceipt,
  "turn.scoped-cleared": onEvent(clearTurnScopedState),
  "web-submission.pending": onEvent((state, event: EventOf<"web-submission.pending">) =>
    patchObject(state, { pendingSubmission: beginSubmission(event.submission) }),
  ),
  "web-submission.committed": updateSubmission,
  "web-submission.cancelled": updateSubmission,
  "web-submission.failed": updateSubmission,
  "web-submission.steer-pending": onEvent(acceptPendingSteer),
};

function reduceConnectionSlice(state: ChatConnectionState, action: ConnectionAction): ChatConnectionState {
  switch (action.type) {
    case "connection.status-set":
      return patchObject(state, { statusText: action.statusText, ...definedPatch("phase", action.phase) });
    case "connection.initialized":
      return patchObject(state, { initializeResponse: action.initializeResponse });
  }
}

function reduceRuntimeSlice(state: ChatRuntimeState, action: RuntimeAction): ChatRuntimeState {
  switch (action.type) {
    case "runtime.pending-intent-patched":
      return patchObject(state, { pending: patchObject(state.pending, action.patch) });
    case "runtime.pending-intent-confirmed":
      return patchObject(state, confirmRuntimeIntentState(state, action.intents));
  }
}
