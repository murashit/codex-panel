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
  activeTurnTargetIsCurrent,
  type ChatSessionSnapshot,
  pendingForkReplacement,
} from "../state/model";
import { pendingSubmissionMatches } from "../state/pending-submission";
import { archiveForkSource, type ForkReplacementEffects } from "../threads/fork-replacement";
import type { StartThread } from "../threads/thread-start-command";
import type { ChatTurnPort } from "../turns/turn-port";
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
  startThread: StartThread;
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
  const current = () => submissionIsCurrent(host, request);
  if (!current() || !(await host.ensureConnected()) || !current()) return false;
  if (!(await host.ensureRestoredThreadLoaded()) || !current()) return false;

  const state = host.sessionActor.getSnapshot();
  const decision = activePanelOperationDecision(state, "submit");
  const plan = decision.kind === "blocked" ? decision : planTurnSubmission(state);
  const replacement = pendingForkReplacement(state);
  const committed = () =>
    current() && (!request.pendingSubmissionId || !!host.sessionActor.getSnapshot().context.pendingSubmission?.matches("committed"));
  let publication: ThreadReplacementPublication | undefined;
  let target = plan.kind === "start-turn" ? plan.target : null;
  let optimisticItemId: string | undefined;
  try {
    if (plan.kind === "blocked") {
      host.addSystemMessage(plan.message);
      return false;
    }
    if (replacement && plan.kind !== "steer")
      publication = host.forkReplacement.beginPublication(replacement.sourceThreadId, plan.kind === "start-turn" ? "retry" : "create");

    if (request.pendingSubmissionId && current())
      host.sessionActor.send({ type: "web-submission.committed", submissionId: request.pendingSubmissionId });
    if (!committed()) return false;

    if (plan.kind === "steer") return steerTargetIsCurrent(host, plan) && (await steerCurrentTurn(host, plan, request));

    if (plan.kind === "start-thread-then-turn") {
      target = await host.startThread(request.preparedInput.text, publication?.attach);
      if (!target) {
        failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
        return false;
      }
      if (!committed()) return false;
    }
    if (!target || !activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), target)) return false;
    if (!(await host.applyPendingThreadSettings()) || !current()) {
      failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
      return false;
    }

    const clientId = host.localItemIds.next("local-user");
    optimisticItemId = request.pendingSubmissionId ?? clientId;
    if (!publishOptimisticPrompt(host, request, target, clientId, optimisticItemId)) return false;
    const outcome = await host.turnPort.startTurn({
      threadId: target.threadId,
      input: request.preparedInput.input,
      clientUserMessageId: clientId,
    });
    if (outcome.kind === "not-started") {
      if (activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), target))
        host.sessionActor.send({ type: "turn.start-failed", target, anchorItemId: optimisticItemId });
      return false;
    }
    if (activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), target))
      host.sessionActor.send({
        type: "turn.start-acknowledged",
        target,
        anchorItemId: optimisticItemId,
        turnId: outcome.value.turnId,
      });
    if (replacement) {
      if (host.sessionActor.getSnapshot().status === "active")
        host.sessionActor.send({ type: "active-thread.fork-replacement-settled", target });
      const acceptedPublication = publication;
      publication = undefined;
      void archiveForkSource(host.forkReplacement, replacement).then((archived) => acceptedPublication?.finish(archived));
    }
    return true;
  } catch (error) {
    if (optimisticItemId && target) {
      const before = host.sessionActor.getSnapshot();
      const failure = { type: "turn.start-failed" as const, target, anchorItemId: optimisticItemId };
      if (!activeThreadTargetIsCurrent(before, target) || !before.can(failure)) return false;
      host.sessionActor.send(failure);
    } else if (!submissionIsCurrent(host, request)) return false;
    failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
    const state = host.sessionActor.getSnapshot();
    if (
      (target ? activeThreadTargetIsCurrent(state, target) : request.submissionClaim.isCurrent()) &&
      (!optimisticItemId || !state.hasTag("turn-busy"))
    )
      host.addSystemMessage(errorMessage(error));
    return false;
  } finally {
    publication?.finish(false);
  }
}

function publishOptimisticPrompt(
  host: TurnSubmissionCommandHost,
  request: TurnSubmissionRequest,
  target: ActiveThreadTarget,
  clientUserMessageId: string,
  optimisticItemId: string,
): boolean {
  const prepared = request.preparedInput;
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
    failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
    return false;
  }
  host.sessionActor.send(start);

  const submitted = host.sessionActor.getSnapshot();
  return (
    activeThreadTargetIsCurrent(submitted, target) &&
    submitted.matches({ active: "starting" }) &&
    submitted.context.activeTurn.anchorItemId === optimisticItemId
  );
}

function planTurnSubmission(state: ChatSessionSnapshot): TurnSubmissionPlan {
  const threadId = activeThreadState(state)?.id;
  const target = threadId ? { revision: state.context.panelTargetRevision, threadId } : null;
  const turnId = state.context.activeTurn.turnId;
  if (state.hasTag("turn-busy")) {
    return target && turnId ? { kind: "steer", target, turnId } : { kind: "blocked", message: "Current turn is not steerable yet." };
  }
  return target ? { kind: "start-turn", target } : { kind: "start-thread-then-turn" };
}

async function steerCurrentTurn(
  host: TurnSubmissionCommandHost,
  plan: Extract<TurnSubmissionPlan, { kind: "steer" }>,
  request: TurnSubmissionRequest,
): Promise<boolean> {
  const prepared = request.preparedInput;
  const localSteerId = host.localItemIds.next("local-steer");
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
  if (outcome.kind === "not-started" || outcome.kind === "failed") {
    if (!activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), plan.target)) return false;
    host.sessionActor.send({ type: "thread-stream.pending-steer-removed", clientId: localSteerId });
    if (outcome.kind === "not-started" || steerTargetIsCurrent(host, plan)) {
      failPendingSubmission(host.sessionActor, request.pendingSubmissionId);
      if (outcome.kind === "failed" && steerTargetIsCurrent(host, plan)) host.addSystemMessage(errorMessage(outcome.error));
    }
    return false;
  }
  if (outcome.kind === "delivery-unknown") return true;
  if (steerTargetIsCurrent(host, plan)) host.setStatus(STATUS_STEERED_CURRENT_TURN);
  return true;
}

function steerTargetIsCurrent(host: TurnSubmissionCommandHost, plan: Extract<TurnSubmissionPlan, { kind: "steer" }>): boolean {
  return activeTurnTargetIsCurrent(host.sessionActor.getSnapshot(), plan.target, plan.turnId);
}

function submissionIsCurrent(host: TurnSubmissionCommandHost, request: TurnSubmissionRequest): boolean {
  return request.submissionClaim.isCurrent() && pendingSubmissionIsCurrent(host.sessionActor, request.pendingSubmissionId);
}

function pendingSubmissionIsCurrent(sessionActor: ChatSessionActor, submissionId: string | undefined): boolean {
  if (!submissionId) return true;
  const state = sessionActor.getSnapshot();
  return state.status === "active" && pendingSubmissionMatches(state, submissionId);
}

function failPendingSubmission(sessionActor: ChatSessionActor, submissionId: string | undefined): void {
  if (submissionId && pendingSubmissionIsCurrent(sessionActor, submissionId))
    sessionActor.send({ type: "web-submission.failed", submissionId });
}
