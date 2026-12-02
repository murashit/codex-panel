import { assign, enqueueActions, setup } from "xstate";
import { threadMeaningfulTitle } from "../../../../domain/threads/title";
import { threadInputDecision } from "../panel-operation-policy";
import { canSwitchThread } from "../threads/thread-switching";
import { dataTransitions, inputDeadlineId, onEvent } from "./data-transitions";
import type { ChatSessionEvent, EventOf } from "./events";
import {
  contextHasActiveTarget,
  dataThreadId,
  emptyPanelEphemeral,
  historySourceThreadId,
  initialSessionContext,
  type SessionContext,
} from "./model";
import { ownsWebReservation } from "./pending-submission";
import { mergeHistoryPage } from "./thread-stream";
import {
  acceptPendingSteer,
  activateThread,
  applyThreadSettings,
  clearConnectionScopedState,
  clearThreadScopedState,
  clearView,
  prepareFork,
  reduceTurnCompletedTransition,
  reduceTurnOptimisticStartedTransition,
  reduceTurnStartedTransition,
  reduceTurnStartFailedTransition,
  restoreThread,
  settleForkAfterStart,
} from "./transitions";

type Args<E> = { context: SessionContext; event: E };
function reservationIn(phase: "cancellable" | "committed") {
  return ({ context, event }: Args<{ submissionId: string }>) => ownsWebReservation(context.pendingSubmission, event.submissionId, phase);
}

function matchesStartAnchor({ context, event }: Args<EventOf<"turn.start-failed" | "turn.start-acknowledged">>) {
  return contextHasActiveTarget(context, event.target) && context.activeTurn.anchorItemId === event.anchorItemId;
}

function currentRevision({ context, event }: Args<{ expectedPanelTargetRevision?: number }>) {
  return event.expectedPanelTargetRevision === undefined || event.expectedPanelTargetRevision === context.panelTargetRevision;
}
function currentOperation({ context, event }: Args<{ revision: number }>) {
  return event.revision === context.panelTargetRevision;
}
function sameThread({ context, event }: Args<{ threadId: string }>) {
  return dataThreadId(context) === event.threadId;
}
function settlesFork({ context, event }: Args<EventOf<"turn.start-acknowledged">>) {
  return (
    "forkReplacement" in context.panel &&
    context.panelTargetRevision === event.target.revision &&
    dataThreadId(context) === event.target.threadId
  );
}
function resumeRequest(creatingFork: boolean) {
  return {
    guard: ({ context, event }: Args<EventOf<"resume.requested">>) =>
      currentOperation({ context, event }) && canSwitchThread(context, event.attempt.threadId, creatingFork),
    actions: enqueueActions<SessionContext, EventOf<"resume.requested">, undefined, ChatSessionEvent, never, never, never>(
      ({ context, event, enqueue }) => {
        const current = context.resumeAttempt;
        const requested = event.attempt;
        let owner: typeof requested | "current" = requested;
        if (current?.phase === "loading" && current.threadId === requested.threadId) {
          owner = current;
        } else if (current?.phase === "loading" && event.intent === "focus") {
          owner = "current";
        } else if ("thread" in context.panel && context.panel.thread.id === requested.threadId) {
          enqueue.assign({ resumeAttempt: null });
          owner = "current";
        } else {
          enqueue.assign({ resumeAttempt: requested });
        }
        enqueue(() => {
          event.reply(owner);
        });
      },
    ),
  };
}
const beginCreation = {
  target: "creating",
  guard: currentOperation,
  actions: ({ event }: Args<EventOf<"creation.requested">>) => event.onAccepted?.(true),
};
const finishCreation = { target: "ready", guard: currentOperation };
export const sessionMachine = setup<SessionContext, ChatSessionEvent>({}).createMachine({
  id: "session",
  initial: "empty",
  context: () => initialSessionContext(),
  on: {
    ...dataTransitions,
    "web-submission.pending": {
      guard: ({ context }) => context.pendingSubmission === null,
      actions: assign({ pendingSubmission: ({ event }) => ({ ...event.submission, phase: "cancellable" as const }) }),
    },
    "web-submission.committed": {
      guard: reservationIn("cancellable"),
      actions: assign({
        pendingSubmission: ({ context }) => context.pendingSubmission && { ...context.pendingSubmission, phase: "committed" as const },
      }),
    },
    "web-submission.cancelled": { guard: reservationIn("cancellable"), actions: assign({ pendingSubmission: null }) },
    "web-submission.failed": { guard: reservationIn("committed"), actions: assign({ pendingSubmission: null }) },
    "web-submission.steer-pending": { guard: reservationIn("committed"), ...onEvent(acceptPendingSteer) },

    "active-thread.read-receipt-set": {
      guard: ({ context, event }) => context.threadReadReceipt !== event.receipt,
      actions: assign({ threadReadReceipt: ({ event }) => event.receipt }),
    },
    "input.deadline-elapsed": {
      guard: ({ context, event }) => context.requests.pendingUserInputs.includes(event.input),
      actions: ({ event }) => {
        event.expire(event.input);
      },
    },
    "input.deadlines-cleared": {
      actions: enqueueActions(({ context, enqueue }) => {
        for (const input of context.requests.pendingUserInputs) enqueue.cancel(inputDeadlineId(input.requestId));
      }),
    },
    "history.started": {
      guard: ({ context, event }) => !event.older || context.threadStream.historyRequest === null,
      actions: [
        assign({ threadStream: ({ context, event }) => ({ ...context.threadStream, historyRequest: event.request }) }),
        ({ event }) => {
          event.reply?.(true);
        },
      ],
    },
    "history.invalidated": {
      guard: ({ context }) => context.threadStream.historyRequest !== null,
      actions: assign({ threadStream: ({ context }) => ({ ...context.threadStream, historyRequest: null }) }),
    },
    "history.finished": {
      guard: ({ context, event }) =>
        context.threadStream.historyRequest === event.request &&
        context.panelTargetRevision === event.revision &&
        historySourceThreadId(context) === event.threadId,
      actions: [
        assign({
          threadStream: ({ context, event }) => ({
            ...(event.result ? mergeHistoryPage(context.threadStream, event.result) : context.threadStream),
            historyRequest: null,
          }),
        }),
        ({ event }) => {
          event.onAccepted?.();
        },
      ],
    },
    "input.claimed": {
      guard: ({ context, event }) =>
        !context.inputClaim &&
        context.panelTargetRevision === event.revision &&
        (event.draft === undefined || event.draft === context.composer.draft),
      actions: [
        assign(({ context, event }) => ({
          inputClaim: event.claim,
          composer: event.draft === undefined ? context.composer : { ...context.composer, draft: "", suggestions: [], suggestSelected: 0 },
        })),
        ({ event }) => {
          event.onAccepted?.();
        },
      ],
    },
    "input.released": { guard: ({ context, event }) => context.inputClaim === event.claim, actions: assign({ inputClaim: null }) },
    "resume.requested": resumeRequest(false),
    "resume.invalidated": { guard: ({ context }) => context.resumeAttempt !== null, actions: assign({ resumeAttempt: null }) },
    "resume.finished": {
      guard: ({ context, event }) => context.resumeAttempt?.id === event.id,
      actions: assign({
        resumeAttempt: ({ context, event }) =>
          context.resumeAttempt && { id: event.id, threadId: context.resumeAttempt.threadId, phase: "settled" as const },
      }),
    },

    "panel.disposed": {
      actions: assign({ resumeAttempt: null, panelTargetRevision: ({ context }) => context.panelTargetRevision + 1 }),
    },
    "panel.ephemeral-default-set": {
      guard: ({ context, event }) => context.newConversationEphemeralDefault !== event.ephemeral,
      actions: assign({ newConversationEphemeralDefault: ({ event }) => event.ephemeral }),
    },
    "active-thread.created": {
      target: ".active",
      guard: currentRevision,
      ...onEvent(activateThread),
    },
    "active-thread.resumed": {
      target: ".active",
      guard: ({ context, event }) =>
        currentRevision({ context, event }) && (event.resumeId === undefined || context.resumeAttempt?.id === event.resumeId),
      ...onEvent(activateThread),
    },
    "panel.fork-draft-applied": {
      target: ".fork-draft",
      ...onEvent(prepareFork),
    },
    "panel.restored-thread-applied": {
      target: ".awaiting-resume",
      ...onEvent((context, event: EventOf<"panel.restored-thread-applied">) => restoreThread(context, event.threadId, event.fallbackTitle)),
    },
    "active-thread.cleared": {
      target: ".empty",
      guard: currentRevision,
      ...onEvent((context) => clearThreadScopedState(context)),
    },
    "panel.view-state-cleared": { target: ".empty", ...onEvent((context) => clearView(context)) },
    "connection.scoped-cleared": {
      ...onEvent((context) => clearConnectionScopedState(context, context.panel)),
    },
  },
  states: {
    empty: {
      initial: "ready",
      states: {
        ready: {
          on: {
            "panel.ephemeral-choice-set": { actions: assign({ panel: ({ event }) => ({ ephemeral: event.ephemeral }) }) },
            "creation.requested": beginCreation,
          },
        },
        creating: {
          tags: "creating-conversation",
          entry: assign({ panel: ({ context }) => ({ ephemeral: emptyPanelEphemeral(context) }) }),
          on: { "creation.finished": finishCreation },
        },
      },
    },
    "fork-draft": {
      initial: "ready",
      states: {
        ready: {
          on: {
            "creation.requested": beginCreation,
            "panel.cancellation-started": {
              target: "cancelling",
              actions: ({ event }) => event.onAccepted?.(true),
              guard: ({ context, event }) =>
                currentOperation({ context, event }) &&
                !context.inputClaim &&
                !context.pendingSubmission &&
                !context.composer.attachmentSavePending,
            },
          },
        },
        creating: {
          tags: "fork-busy",
          on: { "creation.finished": finishCreation, "resume.requested": resumeRequest(true) },
        },
        cancelling: {
          tags: "fork-busy",
          on: { "panel.cancellation-finished": { target: "ready", guard: currentOperation }, "input.claimed": {} },
        },
      },
    },
    "awaiting-resume": {
      on: {
        "panel.thread-renamed": {
          guard: sameThread,
          actions: assign({
            panel: ({ context, event }) => ({ ...context.panel, fallbackTitle: event.name }),
          }),
        },
        "turn.start-acknowledged": { guard: settlesFork, ...onEvent(settleForkAfterStart) },
      },
    },
    active: {
      initial: "idle",
      states: {
        idle: {
          // Activation can restore an already running server turn.
          always: { target: "running", guard: ({ context }) => context.activeTurn.turnId !== null },
          on: {
            "turn.optimistic-started": {
              target: "starting",
              guard: ({ context, event }) =>
                contextHasActiveTarget(context, event.target) &&
                "thread" in context.panel &&
                threadInputDecision(context.panel.thread).kind === "allowed" &&
                (context.pendingSubmission
                  ? !!event.pendingSubmissionId && ownsWebReservation(context.pendingSubmission, event.pendingSubmissionId, "committed")
                  : event.pendingSubmissionId === undefined),
              ...onEvent(reduceTurnOptimisticStartedTransition),
            },
          },
        },
        starting: {
          tags: "turn-busy",
          on: {
            "turn.start-acknowledged": { target: "running", guard: matchesStartAnchor, ...onEvent(reduceTurnStartedTransition) },
            "turn.start-failed": { target: "idle", guard: matchesStartAnchor, ...onEvent(reduceTurnStartFailedTransition) },
          },
        },
        running: {
          tags: "turn-busy",
          on: {
            "turn.start-acknowledged": {
              guard: ({ context, event }) => contextHasActiveTarget(context, event.target) && context.activeTurn.turnId === event.turnId,
              ...onEvent(reduceTurnStartedTransition),
            },
            "turn.completed": {
              target: "idle",
              guard: ({ context, event }) => context.activeTurn.turnId === event.turnId,
              ...onEvent(reduceTurnCompletedTransition),
            },
          },
        },
      },
      on: {
        "turn.started": {
          target: ".running",
          guard: sameThread,
          ...onEvent(reduceTurnStartedTransition),
        },
        "active-thread.settings-applied": {
          actions: assign(({ context, event }) => applyThreadSettings(context, event)),
        },
        "panel.thread-renamed": {
          guard: sameThread,
          actions: assign({
            panel: ({ context: { panel: details }, event }) =>
              "thread" in details ? { ...details, thread: { ...details.thread, name: event.name } } : details,
          }),
        },
        "turn.start-acknowledged": { guard: settlesFork, ...onEvent(settleForkAfterStart) },
        "connection.scoped-cleared": [
          {
            target: "#session.empty",
            guard: ({ context: { panel: details } }) => "thread" in details && details.thread.lifetime.kind === "ephemeral",
            ...onEvent((context) => clearConnectionScopedState(context, {}, true)),
          },
          {
            target: "#session.awaiting-resume",
            ...onEvent((context) => {
              const { panel: details } = context;
              if (!("thread" in details)) throw new Error("Missing active thread");
              return clearConnectionScopedState(context, {
                threadId: details.thread.id,
                fallbackTitle: threadMeaningfulTitle(details.thread),
                provenance: details.thread.provenance,
                ...(details.forkReplacement && { forkReplacement: details.forkReplacement }),
              });
            }),
          },
        ],
      },
    },
  },
});
