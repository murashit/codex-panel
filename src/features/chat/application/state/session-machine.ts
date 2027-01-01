import {
  type AnyActorRef,
  and,
  assertEvent,
  assign,
  emit,
  enqueueActions,
  fromPromise,
  not,
  or,
  raise,
  setup,
  stateIn,
  toPromise,
} from "xstate";
import { threadInputDecision } from "../panel-operation-policy";
import { threadSwitchPolicy } from "../threads/thread-switching";
import { dataTransitions, inputDeadlineId, onEvent, type QueuedRequest } from "./data-transitions";
import type { ChatSessionEvent, EventOf, SessionOperation } from "./events";
import {
  contextHasActiveTarget,
  dataThreadId,
  emptyPanelEphemeral,
  type HistoryRead,
  historySourceThreadId,
  initialSessionContext,
  type SessionContext,
} from "./model";
import { ownsWebReservation } from "./pending-submission";
import type { LoadedHistoryPage } from "./thread-stream";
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

function selectionResult(actor: AnyActorRef): Promise<boolean> {
  return toPromise(actor).then((opened: unknown) => opened === true);
}

type Args<E> = { context: SessionContext; event: E };
function reservationIn(phase: "cancellable" | "committed") {
  return ({ context, event }: Args<{ submissionId: string }>) => ownsWebReservation(context.pendingSubmission, event.submissionId, phase);
}

function matchesStartAnchor({ context, event }: Args<EventOf<"turn.start-failed" | "turn.start-acknowledged">>) {
  return contextHasActiveTarget(context, event.target) && context.activeTurn.anchorItemId === event.anchorItemId;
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
function switchPolicy({ context, event }: Args<ChatSessionEvent>) {
  if (event.type === "resume.requested") return threadSwitchPolicy(context, event.attempt.threadId);
  return event.type === "active-thread.resumed" ? threadSwitchPolicy(context, event.thread.id) : "blocked";
}
function acceptOperation({ event }: Args<SessionOperation>) {
  event.onAccepted?.(true);
}

function maySubmit({ context, event }: Args<EventOf<"turn.optimistic-started" | "turn.steer-pending">>) {
  return (
    contextHasActiveTarget(context, event.target) &&
    "thread" in context.panel &&
    threadInputDecision(context.panel.thread).kind === "allowed" &&
    context.pendingSubmission?.id === event.pendingSubmissionId &&
    (!context.pendingSubmission || context.pendingSubmission.phase === "committed")
  );
}

const beginCreation = {
  target: "creating",
  guard: currentOperation,
  actions: acceptOperation,
};
const creationEvents = {
  "creation.finished": { target: "ready", guard: currentOperation },
  "active-thread.created": { target: "#session.display.active", guard: currentOperation, ...onEvent(activateThread) },
};
const resetConnection = [onEvent(clearConnectionScopedState).actions, "connectionCleared"] as const;
const types: {
  context?: SessionContext;
  events?: ChatSessionEvent;
  emitted?: { type: "connection.cleared" } | QueuedRequest | Pick<EventOf<"turn.completed">, "type" | "outcome">;
} = {};
export const sessionMachine = setup({
  types,
  actors: {
    openThread: fromPromise<boolean, EventOf<"resume.requested">["attempt"]>(({ input, signal, self }) => {
      input.reply(selectionResult(self));
      return input.open(signal);
    }),
    readHistory: fromPromise<LoadedHistoryPage | null, HistoryRead>(({ input, self }) => {
      input.started(
        toPromise(self).then(
          () => undefined,
          () => undefined,
        ),
      );
      return input.read();
    }),
  },
  actions: { connectionCleared: emit({ type: "connection.cleared" }) },
  guards: {
    currentResume: ({ context, event }) =>
      event.type === "active-thread.resumed" &&
      context.resumeAttempt?.id === event.resumeId &&
      context.resumeAttempt.threadId === event.thread.id,
    requiresReadyFork: (args) => switchPolicy(args) === "fork-ready",
    maySwitch: or([
      (args) => switchPolicy(args) === "allowed",
      and(["requiresReadyFork", not(stateIn({ display: { "fork-draft": "creating" } }))]),
    ]),
    selectionAllowed: and(["maySwitch", ({ context, event }) => event.type === "resume.requested" && currentOperation({ context, event })]),
  },
}).createMachine({
  id: "session",
  type: "parallel",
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

    "active-thread.read-receipt-set": {
      guard: ({ context, event }) => context.threadReadReceipt !== event.receipt,
      actions: assign({ threadReadReceipt: ({ event }) => event.receipt }),
    },
    "input.deadline-elapsed": {
      guard: ({ context, event }) => context.requests.some((item) => item.type === "input" && item.value === event.input),
      actions: ({ event }) => {
        event.expire(event.input);
      },
    },
    "input.deadlines-cleared": {
      actions: enqueueActions(({ context, enqueue }) => {
        for (const { type, value } of context.requests) if (type === "input") enqueue.cancel(inputDeadlineId(value.requestId));
      }),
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
          event.takeOwnership();
        },
        acceptOperation,
      ],
    },
    "input.released": { guard: ({ context, event }) => context.inputClaim === event.claim, actions: assign({ inputClaim: null }) },
    "panel.ephemeral-default-set": {
      guard: ({ context, event }) => context.newConversationEphemeralDefault !== event.ephemeral,
      actions: assign({ newConversationEphemeralDefault: ({ event }) => event.ephemeral }),
    },
  },
  states: {
    selection: {
      initial: "idle",
      on: {
        "thread.unavailable": {
          guard: ({ context, event }) => context.resumeAttempt?.threadId === event.threadId,
          target: ".idle",
          actions: assign({ resumeAttempt: null }),
        },
        "resume.requested": [
          {
            guard: and([
              "selectionAllowed",
              ({ context, event }) => "thread" in context.panel && context.panel.thread.id === event.attempt.threadId,
            ]),
            target: ".idle",
            actions: [
              assign({ resumeAttempt: null }),
              ({ event }) => {
                event.attempt.reply(true);
              },
            ],
          },
          {
            guard: "selectionAllowed",
            target: ".opening",
            actions: [
              assign({ resumeAttempt: ({ event }) => ({ id: event.attempt.id, threadId: event.attempt.threadId }) }),
              raise({ type: "history.invalidated" }),
            ],
          },
          {
            guard: currentOperation,
            actions: ({ event }) => {
              event.attempt.reply("blocked");
            },
          },
        ],
      },
      states: {
        idle: {},
        opening: {
          tags: "resuming",
          invoke: {
            src: "openThread",
            id: "selection",
            input: ({ event }) => {
              assertEvent(event, "resume.requested");
              return event.attempt;
            },
            onDone: "idle",
          },
          always: { guard: ({ context }) => context.resumeAttempt === null, target: "idle" },
          on: {
            "resume.requested": [
              {
                guard: and(["selectionAllowed", ({ context, event }) => context.resumeAttempt?.threadId === event.attempt.threadId]),
                actions: ({ self, event }) => {
                  const selection = self.getSnapshot().children["selection"];
                  event.attempt.reply(selection ? selectionResult(selection) : false);
                },
              },
              {
                guard: and(["selectionAllowed", ({ event }) => event.intent === "focus"]),
                actions: ({ event }) => {
                  event.attempt.reply(true);
                },
              },
            ],
          },
        },
      },
    },
    history: {
      initial: "idle",
      on: {
        "history.requested": {
          guard: ({ context, event: { request } }) => {
            if (request.revision !== context.panelTargetRevision) return false;
            if (request.cursor === null) return "thread" in context.panel && context.panel.thread.id === request.threadId;
            return (
              !context.historyRead &&
              request.threadId === historySourceThreadId(context) &&
              request.cursor === context.threadStream.historyCursor
            );
          },
          target: ".loading",
          actions: assign({ historyRead: ({ event }) => event.request }),
        },
      },
      states: {
        idle: { entry: assign({ historyRead: null }) },
        loading: {
          tags: "loading-history",
          on: { "history.invalidated": "idle", "connection.scoped-cleared": "idle" },
          always: {
            guard: ({ context }) =>
              context.historyRead?.revision !== context.panelTargetRevision ||
              context.historyRead.threadId !== historySourceThreadId(context),
            target: "idle",
          },
          invoke: {
            src: "readHistory",
            input: ({ context }) => {
              if (!context.historyRead) throw new Error("Missing history read");
              return context.historyRead;
            },
            onDone: {
              target: "idle",
              actions: [
                assign({
                  threadStream: ({ context, event }) =>
                    event.output ? mergeHistoryPage(context.threadStream, event.output) : context.threadStream,
                }),
                ({ context, event }) => {
                  if (event.output) context.historyRead?.published();
                },
              ],
            },
            onError: { target: "idle", actions: ({ context, event }) => context.historyRead?.failed(event.error) },
          },
        },
      },
    },
    display: {
      initial: "empty",
      on: {
        "panel.disposed": {
          actions: assign({ resumeAttempt: null, panelTargetRevision: ({ context }) => context.panelTargetRevision + 1 }),
        },
        "active-thread.resumed": {
          target: ".active",
          guard: and([stateIn({ selection: "opening" }), currentOperation, "currentResume", "maySwitch"]),
          ...onEvent(activateThread),
        },
        "panel.fork-draft-applied": {
          target: ".fork-draft",
          ...onEvent(prepareFork),
        },
        "panel.restored-thread-applied": {
          target: ".awaiting-resume",
          ...onEvent((context, event: EventOf<"panel.restored-thread-applied">) =>
            restoreThread(context, event.threadId, event.fallbackTitle),
          ),
        },
        "thread.unavailable": [
          { guard: sameThread, target: ".empty", ...onEvent((context) => clearThreadScopedState(context)) },
          {
            guard: ({ context, event }) => context.ui.archiveConfirmThreadId === event.threadId,
            actions: assign({ ui: ({ context }) => ({ ...context.ui, archiveConfirmThreadId: null }) }),
          },
        ],
        "active-thread.cleared": {
          target: ".empty",
          guard: ({ context, event }) =>
            event.expectedPanelTargetRevision === undefined || event.expectedPanelTargetRevision === context.panelTargetRevision,
          ...onEvent((context) => clearThreadScopedState(context)),
        },
        "panel.view-state-cleared": { target: ".empty", ...onEvent((context) => clearView(context)) },
        "connection.scoped-cleared": [
          {
            guard: ({ context }) => "thread" in context.panel && context.panel.thread.lifetime.kind === "ephemeral",
            target: ".empty",
            actions: resetConnection,
          },
          { guard: ({ context }) => "thread" in context.panel, target: ".awaiting-resume", actions: resetConnection },
          { actions: resetConnection },
        ],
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
              on: creationEvents,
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
                  actions: acceptOperation,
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
              on: creationEvents,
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
              always: { target: "running", guard: ({ context }) => context.activeTurn.turnId !== null },
              on: {
                "turn.optimistic-started": {
                  target: "starting",
                  guard: maySubmit,
                  actions: [onEvent(reduceTurnOptimisticStartedTransition).actions, acceptOperation],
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
                  guard: ({ context, event }) =>
                    contextHasActiveTarget(context, event.target) && context.activeTurn.turnId === event.turnId,
                  ...onEvent(reduceTurnStartedTransition),
                },
                "turn.steer-pending": {
                  guard: (args) =>
                    maySubmit(args) &&
                    args.event.item.turnId === args.context.activeTurn.turnId &&
                    !!args.event.item.clientId &&
                    !args.context.threadStream.pendingSteers.some((item) => item.clientId === args.event.item.clientId),
                  actions: [onEvent(acceptPendingSteer).actions, acceptOperation],
                },
                "turn.completed": {
                  target: "idle",
                  guard: ({ context, event }) => context.activeTurn.turnId === event.turnId,
                  actions: [
                    onEvent(reduceTurnCompletedTransition).actions,
                    emit(({ event }) => ({ type: "turn.completed" as const, outcome: event.outcome })),
                  ],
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
          },
        },
      },
    },
  },
});
