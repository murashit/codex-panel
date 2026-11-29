import { enqueueActions } from "xstate";
import { definedPatch } from "../../../../domain/objects/optional-properties";
import { type ChatRuntimeState, confirmRuntimeIntentState } from "../../domain/runtime/state";
import { type RequestAction, reduceRequestSlice } from "../pending-requests/state";
import { type ComposerAction, reduceComposerSlice } from "./composer";
import type { ChatSessionEvent, ConnectionAction, EventOf, RuntimeAction } from "./events";
import type { ChatConnectionState, SessionContext } from "./model";
import { patchObject } from "./patch";
import { advanceSubmission, beginSubmission } from "./pending-submission";
import { acceptPendingSteer, reduceRequestResolvedTransition } from "./transitions";
import { updateAuthRecovery, updateSubagents, updateThreadStream } from "./turn-scope";
import { reduceUiSlice, type UiAction } from "./ui";

export function onEvent<E extends ChatSessionEvent>(reduce: (state: SessionContext, event: E) => SessionContext) {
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
