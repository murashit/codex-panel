import { assign, createActor, fromPromise, setup, toPromise } from "xstate";
import { errorMessage } from "../../../../domain/text/error-message";
import type { ThreadReplacementPublication } from "../../../../domain/threads/catalog";
import type { PreparedInput } from "../composer/prepared-input";
import type { LocalIdSource } from "../local-id-source";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import {
  type ActiveThreadTarget,
  activeThreadState,
  activeThreadTargetIsCurrent,
  type ChatSessionSnapshot,
  pendingForkReplacement,
} from "../state/model";
import { pendingSubmissionMatches } from "../state/pending-submission";
import { archiveForkSource, type ForkReplacementEffects } from "../threads/fork-replacement";
import type { ThreadStartCommand } from "../threads/thread-start-command";
import type { ChatTurnPort } from "../turns/turn-port";
import { activeTurnId, chatTurnBusy } from "../turns/turn-state";
import type { ComposerSubmissionClaim } from "./input-claim";
import { localUserDialogueItemFromInput } from "./local-user-dialogue";

const STATUS_STEERED_CURRENT_TURN = "Steered current turn.";

export interface TurnSubmissionCommandHost {
  sessionActor: ChatSessionActor;
  forkReplacement: ForkReplacementEffects;
  localItemIds: LocalIdSource;
  turnPort: ChatTurnPort;
  ensureConnected: () => Promise<boolean>;
  ensureRestoredThreadLoaded: () => Promise<boolean>;
  startThread: ThreadStartCommand["startThread"];
  applyPendingThreadSettings: () => Promise<boolean>;
  setStatus: (status: string) => void;
  addSystemMessage: (text: string) => void;
}

export interface TurnSubmissionCommand {
  sendTurnText(request: TurnSubmissionRequest): Promise<boolean>;
}

type TurnSubmissionPlan =
  | { kind: "blocked"; message: string }
  | { kind: "steer"; target: ActiveThreadTarget; turnId: string }
  | { kind: "start-thread-then-turn" }
  | { kind: "start-turn"; target: ActiveThreadTarget };

interface SubmissionContext {
  plan?: TurnSubmissionPlan;
  replacement?: ReturnType<typeof pendingForkReplacement>;
  target?: ActiveThreadTarget | undefined;
  prompt?: { clientId: string; anchorItemId: string };
}

export interface TurnSubmissionRequest {
  preparedInput: PreparedInput;
  pendingSubmissionId?: string;
  submissionClaim: ComposerSubmissionClaim;
}

export function createTurnSubmissionCommand(host: TurnSubmissionCommandHost): TurnSubmissionCommand {
  return {
    sendTurnText: async (request) => {
      let accepted = false;
      try {
        accepted = await sendTurnText(host, request);
        return accepted;
      } finally {
        request.submissionClaim.settle(accepted ? "accepted" : "failed");
      }
    },
  };
}

async function sendTurnText(host: TurnSubmissionCommandHost, request: TurnSubmissionRequest): Promise<boolean> {
  const { localItemIds } = host;
  const prepared = request.preparedInput;
  const current = () => submissionIsCurrent(host, request);
  const committed = () =>
    current() && (!request.pendingSubmissionId || !!host.sessionActor.getSnapshot().context.pendingSubmission?.matches("committed"));
  const fail = () => {
    failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
  };
  let publication: ThreadReplacementPublication | undefined;

  async function startTurn({ input }: { input: SubmissionContext }) {
    const { target, replacement, prompt } = input;
    if (!target || !prompt) throw new Error("Missing turn target or prompt");
    const activeThreadId = target.threadId;
    const { clientId: clientUserMessageId, anchorItemId: optimisticItemId } = prompt;
    const optimistic = localUserDialogueItemFromInput({
      id: optimisticItemId,
      ...(request.pendingSubmissionId ? { clientId: clientUserMessageId } : {}),
      text: prepared.text,
      codexInput: prepared.input,
    });
    const start = {
      type: "turn.optimistic-started" as const,
      target,
      item: optimistic,
      ...(request.pendingSubmissionId ? { pendingSubmissionId: request.pendingSubmissionId } : {}),
    };
    if (!host.sessionActor.getSnapshot().can(start)) {
      fail();
      return false;
    }
    host.sessionActor.send(start);

    const submitted = host.sessionActor.getSnapshot();
    if (
      !activeThreadTargetIsCurrent(submitted, target) ||
      !submitted.context.activeTurn.lifecycle.matches("starting") ||
      submitted.context.activeTurn.lifecycle.context.id !== optimisticItemId
    )
      return false;
    const outcome = await host.turnPort.startTurn({
      threadId: activeThreadId,
      input: prepared.input,
      clientUserMessageId,
    });
    if (outcome.kind === "not-started") {
      host.sessionActor.send({ type: "turn.start-failed", target, anchorItemId: optimisticItemId });
      return false;
    }
    host.sessionActor.send({
      type: "turn.start-acknowledged",
      target,
      anchorItemId: optimisticItemId,
      turnId: outcome.value.turnId,
    });
    if (replacement) {
      host.sessionActor.send({ type: "active-thread.fork-replacement-settled", target });
      const acceptedPublication = publication;
      publication = undefined;
      void archiveForkSource(host.forkReplacement, replacement).then((archived) => acceptedPublication?.finish(archived));
    }
    return true;
  }

  if (!current()) return false;
  const initialContext: SubmissionContext = {};
  const workflow = setup({
    types: { context: initialContext },
    actors: {
      connect: fromPromise(() => host.ensureConnected()),
      restore: fromPromise(() => host.ensureRestoredThreadLoaded()),
      createThread: fromPromise(() => host.startThread(prepared.text, publication?.attach)),
      applySettings: fromPromise(() => host.applyPendingThreadSettings()),
      startTurn: fromPromise(startTurn),
      steer: fromPromise(({ input: plan }: { input: TurnSubmissionPlan | undefined }) => {
        if (plan?.kind !== "steer") throw new Error("Missing steer target");
        return steerCurrentTurn(host, localItemIds, plan, prepared, request);
      }),
    },
  }).createMachine({
    context: initialContext,
    initial: "connecting",
    states: {
      connecting: {
        invoke: {
          src: "connect",
          onDone: [{ guard: ({ event }) => event.output && current(), target: "restoring" }, { target: "declined" }],
        },
      },
      restoring: {
        invoke: {
          src: "restore",
          onDone: [{ guard: ({ event }) => event.output && current(), target: "planning" }, { target: "declined" }],
        },
      },
      planning: {
        entry: assign(() => {
          const state = host.sessionActor.getSnapshot();
          const decision = activePanelOperationDecision(state, "submit");
          const plan = decision.kind === "blocked" ? decision : planTurnSubmission(state);
          return {
            plan,
            replacement: pendingForkReplacement(state),
            target: plan.kind === "start-turn" ? plan.target : undefined,
          };
        }),
        always: [
          {
            guard: ({ context: { plan } }) => plan?.kind === "blocked",
            target: "declined",
            actions: ({ context: { plan } }) => {
              if (plan?.kind === "blocked") host.addSystemMessage(plan.message);
            },
          },
          { target: "committing" },
        ],
      },
      committing: {
        entry: ({ context: { plan, replacement } }) => {
          if (replacement && (plan?.kind === "start-turn" || plan?.kind === "start-thread-then-turn")) {
            publication = host.forkReplacement.beginPublication(
              replacement.sourceThreadId,
              plan.kind === "start-turn" ? "retry" : "create",
            );
          }
          if (request.pendingSubmissionId && current())
            host.sessionActor.send({ type: "web-submission.committed", submissionId: request.pendingSubmissionId });
        },
        always: [
          { guard: () => !committed(), target: "declined" },
          { guard: ({ context: { plan } }) => plan?.kind === "steer" && steerTargetIsCurrent(host, plan), target: "steering" },
          { guard: ({ context: { plan } }) => plan?.kind === "start-thread-then-turn", target: "creating" },
          {
            guard: ({ context: { target } }) => !!target && activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), target),
            target: "applyingSettings",
          },
          { target: "declined" },
        ],
      },
      steering: {
        invoke: {
          src: "steer",
          input: ({ context }) => context.plan,
          onDone: [{ guard: ({ event }) => event.output, target: "accepted" }, { target: "declined" }],
        },
      },
      creating: {
        invoke: {
          src: "createThread",
          onDone: [
            { guard: ({ event }) => event.output.kind !== "created-activated", target: "declined", actions: fail },
            {
              guard: ({ event }) =>
                committed() &&
                event.output.kind === "created-activated" &&
                activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), event.output.target),
              target: "applyingSettings",
              actions: assign({
                target: ({ event }) => (event.output.kind === "created-activated" ? event.output.target : undefined),
              }),
            },
            { target: "declined" },
          ],
        },
      },
      applyingSettings: {
        invoke: {
          src: "applySettings",
          onDone: [
            { guard: ({ event }) => !event.output, target: "declined", actions: fail },
            {
              guard: current,
              target: "starting",
            },
            { target: "declined", actions: fail },
          ],
        },
      },
      starting: {
        entry: assign({
          prompt: () => {
            const clientId = localItemIds.next("local-user");
            return { clientId, anchorItemId: request.pendingSubmissionId ?? clientId };
          },
        }),
        invoke: {
          src: "startTurn",
          input: ({ context }) => context,
          onDone: [{ guard: ({ event }) => event.output, target: "accepted" }, { target: "declined" }],
        },
      },
      accepted: { type: "final" },
      declined: { type: "final" },
    },
  });
  const actor = createActor(workflow);
  try {
    const done = toPromise(actor);
    actor.start();
    await done;
    return actor.getSnapshot().matches("accepted");
  } catch (error) {
    const { plan, target, prompt } = actor.getSnapshot().context;
    const optimisticItemId = prompt?.anchorItemId;
    if (!plan) throw error;
    if (optimisticItemId && target) {
      const before = host.sessionActor.getSnapshot();
      const failure = { type: "turn.start-failed" as const, target, anchorItemId: optimisticItemId };
      if (!before.can(failure)) return false;
      host.sessionActor.send(failure);
    } else if (!submissionIsCurrent(host, request)) return false;
    failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
    const state = host.sessionActor.getSnapshot();
    if (
      (target ? activeThreadTargetIsCurrent(state, target) : request.submissionClaim.isCurrent()) &&
      (!optimisticItemId || state.context.activeTurn.lifecycle.matches("idle"))
    )
      host.addSystemMessage(errorMessage(error));
    return false;
  } finally {
    publication?.finish(false);
  }
}

function planTurnSubmission(state: ChatSessionSnapshot): TurnSubmissionPlan {
  const threadId = activeThreadState(state)?.id;
  const target = threadId ? { revision: state.context.panelTargetRevision, threadId } : null;
  const turnId = activeTurnId(state.context.activeTurn);
  if (chatTurnBusy(state.context.activeTurn)) {
    return target && turnId ? { kind: "steer", target, turnId } : { kind: "blocked", message: "Current turn is not steerable yet." };
  }
  return target ? { kind: "start-turn", target } : { kind: "start-thread-then-turn" };
}

async function steerCurrentTurn(
  host: TurnSubmissionCommandHost,
  localItemIds: LocalIdSource,
  plan: Extract<TurnSubmissionPlan, { kind: "steer" }>,
  prepared: PreparedInput,
  request: TurnSubmissionRequest,
): Promise<boolean> {
  const localSteerId = localItemIds.next("local-steer");
  const item = localUserDialogueItemFromInput({
    id: request.pendingSubmissionId ?? localSteerId,
    clientId: localSteerId,
    interaction: "steer",
    text: prepared.text,
    turnId: plan.turnId,
    codexInput: prepared.input,
  });
  host.sessionActor.send(
    request.pendingSubmissionId
      ? { type: "web-submission.steer-pending", submissionId: request.pendingSubmissionId, item }
      : { type: "thread-stream.pending-steer-added", item },
  );
  if (
    !steerTargetIsCurrent(host, plan) ||
    !host.sessionActor.getSnapshot().context.threadStream.pendingSteers.some((pending) => pending.clientId === localSteerId)
  )
    return false;

  const outcome = await host.turnPort.steerTurn({
    threadId: plan.target.threadId,
    turnId: plan.turnId,
    input: prepared.input,
    clientUserMessageId: localSteerId,
  });
  if (outcome.kind === "not-started") {
    host.sessionActor.send({ type: "thread-stream.pending-steer-removed", clientId: localSteerId });
    failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
    return false;
  }
  if (outcome.kind === "delivery-unknown") return true;
  if (outcome.kind === "failed") {
    host.sessionActor.send({ type: "thread-stream.pending-steer-removed", clientId: localSteerId });
    if (steerTargetIsCurrent(host, plan)) {
      failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
      if (steerTargetIsCurrent(host, plan)) host.addSystemMessage(errorMessage(outcome.error));
    }
    return false;
  }
  if (steerTargetIsCurrent(host, plan)) host.setStatus(STATUS_STEERED_CURRENT_TURN);
  return true;
}

function steerTargetIsCurrent(host: TurnSubmissionCommandHost, plan: Extract<TurnSubmissionPlan, { kind: "steer" }>): boolean {
  const state = host.sessionActor.getSnapshot();
  return activeThreadTargetIsCurrent(state, plan.target) && activeTurnId(state.context.activeTurn) === plan.turnId;
}

function submissionIsCurrent(host: TurnSubmissionCommandHost, request: TurnSubmissionRequest): boolean {
  return request.submissionClaim.isCurrent() && pendingSubmissionIsCurrent(host.sessionActor, request.pendingSubmissionId);
}

function pendingSubmissionIsCurrent(sessionActor: ChatSessionActor, submissionId: string | undefined): boolean {
  if (!submissionId) return true;
  const state = sessionActor.getSnapshot();
  return pendingSubmissionMatches(state, submissionId);
}

function failPendingSubmission(sessionActor: ChatSessionActor, submissionId: string | undefined): void {
  if (submissionId && pendingSubmissionIsCurrent(sessionActor, submissionId))
    sessionActor.send({ type: "web-submission.failed", submissionId });
}
