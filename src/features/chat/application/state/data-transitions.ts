import { enqueueActions } from "xstate";
import { definedPatch } from "../../../../domain/objects/optional-properties";
import { type ChatRuntimeState, confirmRuntimeIntentState } from "../../domain/runtime/state";
import { type RequestAction, reduceRequestSlice } from "../pending-requests/state";
import { type ComposerAction, reduceComposerSlice } from "./composer";
import type { ChatSessionEvent, ConnectionAction, EventOf, RuntimeAction } from "./events";
import type { ChatConnectionState, SessionContext } from "./model";
import { patchObject } from "./patch";
import { ownsWebReservation } from "./pending-submission";
import { acceptPendingSteer, reduceRequestResolvedTransition } from "./transitions";
import { updateAuthRecovery, updateSubagents, updateThreadStream } from "./turn-scope";
import { reduceUiSlice, type UiAction } from "./ui";

export function onEvent<E extends ChatSessionEvent>(reduce: (state: SessionContext, event: E) => SessionContext) {
  return {
    actions: enqueueActions<SessionContext, E, undefined, ChatSessionEvent, never, never, never>(({ context, event, enqueue }) => {
      const next = reduce(context, event);
      if (next === context) return;
      if (context.requests.pendingUserInputs !== next.requests.pendingUserInputs) {
        for (const input of context.requests.pendingUserInputs) {
          if (input.autoResolutionAtMs !== null && !next.requests.pendingUserInputs.some((item) => item.requestId === input.requestId))
            enqueue.cancel(inputDeadlineId(input.requestId));
        }
      }
      enqueue.assign(next);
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
const runtime = onEvent((state, event: RuntimeAction) => patchObject(state, { runtime: reduceRuntimeSlice(state.runtime, event) }));
const composer = onEvent((state, event: ComposerAction) => patchObject(state, { composer: reduceComposerSlice(state.composer, event) }));
export function inputDeadlineId(id: string | number) {
  return `input:${typeof id}:${String(id)}`;
}
type RequestEvent = RequestAction | EventOf<"request.resolved">;
const requests = {
  actions: enqueueActions<SessionContext, RequestEvent, undefined, ChatSessionEvent, never, never, never>(
    ({ context, event, self, enqueue }) => {
      if (event.type === "request.resolved") {
        enqueue.cancel(inputDeadlineId(event.requestId));
        const next = reduceRequestResolvedTransition(context, event);
        if (next !== context) enqueue.assign(next);
        return;
      }
      const requests = reduceRequestSlice(context.requests, event);
      if (requests === context.requests) return;
      enqueue.assign({ requests });
      if ((event.type !== "request.user-input-queued" && event.type !== "request.user-input-draft-set") || !event.deadline) return;
      const requestId = event.type === "request.user-input-queued" ? event.input.requestId : event.requestId;
      const input = requests.pendingUserInputs.find((item) => item.requestId === requestId);
      if (!input || input.autoResolutionAtMs === null) return;
      const id = inputDeadlineId(requestId);
      enqueue.cancel(id);
      enqueue.sendTo(
        self,
        { type: "input.deadline-elapsed", input, expire: event.deadline.expire },
        { id, delay: event.deadline.remainingMs(input.autoResolutionAtMs) },
      );
    },
  ),
};
const ui = onEvent((state, event: UiAction) => patchObject(state, { ui: reduceUiSlice(state.ui, event) }));
const updateSubmission = onEvent(
  (state, event: EventOf<"web-submission.committed" | "web-submission.cancelled" | "web-submission.failed">) => {
    const pending = state.pendingSubmission;
    if (!pending || !ownsWebReservation(pending, event.submissionId, event.type === "web-submission.failed" ? "committed" : "cancellable"))
      return state;
    return { ...state, pendingSubmission: event.type === "web-submission.committed" ? { ...pending, phase: "committed" } : null };
  },
);
export const dataTransitions = {
  "runtime.*": runtime,
  "connection.initialized": connection,
  "connection.status-set": connection,
  "thread-stream.*": onEvent(updateThreadStream),
  "auth-recovery.*": onEvent(updateAuthRecovery),
  "subagent-activity.*": onEvent(updateSubagents),
  "goal.saved": {
    guard: ({ context, event }: { context: SessionContext; event: EventOf<"goal.saved"> }) => context.ui.goalEditor === event.draft,
    ...onEvent((state) => ({ ...state, ui: { ...state.ui, goalEditor: null } })),
  },
  "ui.*": ui,
  "request.*": requests,
  "composer.*": composer,
  "active-thread.token-usage-set": tokenUsage,
  "web-submission.pending": onEvent((state, event: EventOf<"web-submission.pending">) =>
    patchObject(state, { pendingSubmission: { ...event.submission, phase: "cancellable" as const } }),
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
