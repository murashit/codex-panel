import { codexTextInput } from "../../../../domain/input/input";
import { errorMessage } from "../../../../domain/text/error-message";
import type { ComposerInput } from "../composer/input";
import type { PreparedInput } from "../composer/prepared-input";
import type { LocalIdSource } from "../local-id-source";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import {
  type ActiveThreadTarget,
  activeThreadId,
  activeThreadTargetIsCurrent,
  activeTurnTargetIsCurrent,
  type ChatSessionSnapshot,
  pendingForkReplacement,
} from "../state/model";
import { pendingSubmissionMatches } from "../state/pending-submission";
import { beginForkReplacement, type ForkReplacementEffects } from "../threads/fork-replacement";
import type { StartThread } from "../threads/thread-start-command";
import type { ChatTurnPort } from "../turns/turn-port";
import type { ComposerSubmissionClaim } from "./input-claim";
import { localUserDialogueItemFromInput } from "./local-user-dialogue";

export interface SubmissionHost {
  sessionActor: ChatSessionActor;
  forkReplacement: ForkReplacementEffects;
  localItemIds: LocalIdSource;
  turnPort: ChatTurnPort;
  ensureConnected(): Promise<boolean>;
  ensureRestoredThreadLoaded(): Promise<boolean>;
  startThread: StartThread;
  applyPendingThreadSettings(): Promise<boolean>;
  setStatus(status: string): void;
  addSystemMessage(message: string): void;
}
export type InputResult = { kind: "failed" } | { kind: "accepted"; replacementDraft?: string };
type Receipt =
  | InputResult
  | { kind: "started"; target: ActiveThreadTarget; anchorItemId: string; turnId: string }
  | { kind: "steered"; target: ActiveThreadTarget; turnId: string };
const failed = { kind: "failed" } as const;
interface SubmissionRequest {
  submissionClaim: ComposerSubmissionClaim;
  prepare: () => Promise<InputResult | PreparedInput>;
  pendingSubmissionId?: string;
  whenConnected?: () => boolean;
}
type Fork = ReturnType<typeof beginForkReplacement>;

export interface TextSubmissionHost extends SubmissionHost {
  composer: Pick<ComposerInput, "claimTextSubmission">;
}

export async function submitText(
  host: TextSubmissionHost,
  text: string,
  options?: { restoreOnFailure: false; whenConnected: () => boolean },
) {
  const submissionClaim = await host.composer.claimTextSubmission(text, options && { restoreOnFailure: options.restoreOnFailure });
  return (
    !!submissionClaim &&
    runSubmission(host, {
      submissionClaim,
      prepare: async () => ({ text, input: codexTextInput(text) }),
      ...(options && { whenConnected: options.whenConnected }),
    })
  );
}

function submissionDestination(
  state: ChatSessionSnapshot,
):
  | { kind: "blocked"; message: string }
  | { kind: "start"; target: ActiveThreadTarget | null }
  | { kind: "steer"; target: ActiveThreadTarget; turnId: string } {
  const permission = activePanelOperationDecision(state, "submit");
  if (permission.kind === "blocked") return permission;
  const threadId = activeThreadId(state);
  const target = threadId ? { threadId, revision: state.context.panelTargetRevision } : null;
  if (!state.hasTag("turn-busy")) return { kind: "start", target };
  const turnId = state.context.activeTurn.turnId;
  return target && turnId ? { kind: "steer", target, turnId } : { kind: "blocked", message: "Current turn is not steerable yet." };
}

export async function runSubmission(host: SubmissionHost, request: SubmissionRequest): Promise<boolean> {
  const claim = request.submissionClaim;
  const webId = request.pendingSubmissionId;
  const state = () => host.sessionActor.getSnapshot();
  const current = (phase?: "committed") => claim.isCurrent() && (!webId || pendingSubmissionMatches(state(), webId, phase));
  let fork: Fork | undefined;
  let receipt: Receipt = failed;

  async function deliver() {
    const input = await request.prepare();
    if ("kind" in input) return input;
    if (!current() || !(await host.ensureConnected()) || !current()) return failed;
    if (request.whenConnected && !request.whenConnected()) return failed;
    if (!(await host.ensureRestoredThreadLoaded()) || !current()) return failed;
    return deliverTurn(input);
  }

  async function deliverTurn(input: PreparedInput): Promise<Receipt> {
    const snapshot = state();
    let target: ActiveThreadTarget | null = null;
    try {
      const destination = submissionDestination(snapshot);
      if (destination.kind === "blocked") {
        host.addSystemMessage(destination.message);
        return failed;
      }
      target = destination.target;
      if (webId) host.sessionActor.send({ type: "web-submission.committed", submissionId: webId });
      if (!current("committed")) return failed;
      if (destination.kind === "steer") return await steerTurn(host, destination.target, destination.turnId, input, webId);

      const replacement = pendingForkReplacement(snapshot);
      if (replacement) fork = beginForkReplacement(host.forkReplacement, replacement, target ? "retry" : "create");
      if (!current("committed")) return failed;
      target ??= await host.startThread(input.text, fork?.attach);
      if (!target || !current("committed") || !activeThreadTargetIsCurrent(state(), target)) return failed;
      if (!(await host.applyPendingThreadSettings()) || !current()) return failed;
      return await startTurn(host, target, input, webId);
    } catch (error) {
      if (current() && (!target || activeThreadTargetIsCurrent(state(), target))) host.addSystemMessage(errorMessage(error));
      return failed;
    }
  }
  function releaseWebReservation() {
    const snapshot = state();
    if (receipt.kind !== "failed" || !webId || !pendingSubmissionMatches(snapshot, webId)) return;
    const failure = { type: "web-submission.failed" as const, submissionId: webId };
    host.sessionActor.send(snapshot.can(failure) ? failure : { type: "web-submission.cancelled", submissionId: webId });
  }
  return deliver()
    .then((result) => {
      receipt = result;
      reflectReceipt(host, receipt);
      return receipt.kind !== "failed";
    })
    .finally(releaseWebReservation)
    .finally(() => {
      fork?.finish(receipt.kind === "started");
    })
    .finally(() => {
      claim.settle(receipt.kind === "failed" ? "failed" : "accepted", receipt.kind === "accepted" ? receipt.replacementDraft : undefined);
    });
}

async function startTurn(
  host: SubmissionHost,
  target: ActiveThreadTarget,
  prepared: PreparedInput,
  webId: string | undefined,
): Promise<Receipt> {
  const { sessionActor } = host;
  const clientId = host.localItemIds.next("local-user");
  const anchorItemId = webId ?? clientId;
  const failure = { type: "turn.start-failed" as const, target, anchorItemId };
  try {
    const item = localUserDialogueItemFromInput({
      id: anchorItemId,
      ...(webId ? { clientId } : {}),
      text: prepared.text,
      codexInput: prepared.input,
    });
    const start = { type: "turn.optimistic-started" as const, target, item, ...(webId ? { pendingSubmissionId: webId } : {}) };
    if (!sessionActor.getSnapshot().can(start)) {
      return failed;
    }
    sessionActor.send(start);
    const published = sessionActor.getSnapshot();
    if (
      !activeThreadTargetIsCurrent(published, target) ||
      !published.matches({ display: { active: "starting" } }) ||
      published.context.activeTurn.anchorItemId !== anchorItemId
    )
      return failed;
    const result = await host.turnPort.startTurn({ threadId: target.threadId, input: prepared.input, clientUserMessageId: clientId });
    if (result.kind === "completed") return { kind: "started", target, anchorItemId, turnId: result.value.turnId };
    if (activeThreadTargetIsCurrent(sessionActor.getSnapshot(), target)) sessionActor.send(failure);
  } catch (error) {
    if (!sessionActor.getSnapshot().can(failure)) return failed;
    sessionActor.send(failure);
    const state = sessionActor.getSnapshot();
    if (activeThreadTargetIsCurrent(state, target) && !state.hasTag("turn-busy")) host.addSystemMessage(errorMessage(error));
  }
  return failed;
}

async function steerTurn(
  host: SubmissionHost,
  target: ActiveThreadTarget,
  turnId: string,
  prepared: PreparedInput,
  webId: string | undefined,
): Promise<Receipt> {
  const state = () => host.sessionActor.getSnapshot();
  if (!activeTurnTargetIsCurrent(state(), target, turnId)) return failed;
  const clientId = host.localItemIds.next("local-steer");
  const item = localUserDialogueItemFromInput({
    id: webId ?? clientId,
    clientId,
    interaction: "steer",
    turnId,
    text: prepared.text,
    codexInput: prepared.input,
  });
  host.sessionActor.send(
    webId ? { type: "web-submission.steer-pending", submissionId: webId, item } : { type: "thread-stream.pending-steer-added", item },
  );
  if (
    !activeTurnTargetIsCurrent(state(), target, turnId) ||
    !state().context.threadStream.pendingSteers.some((pending) => pending.clientId === clientId)
  )
    return failed;
  const result = await host.turnPort.steerTurn({ threadId: target.threadId, turnId, input: prepared.input, clientUserMessageId: clientId });
  if (result.kind === "completed") return { kind: "steered", target, turnId };
  if (result.kind === "delivery-unknown") return { kind: "accepted" };
  if (activeThreadTargetIsCurrent(state(), target)) {
    host.sessionActor.send({ type: "thread-stream.pending-steer-removed", clientId });
    if (result.kind === "failed" && activeTurnTargetIsCurrent(state(), target, turnId)) host.addSystemMessage(errorMessage(result.error));
  }
  return failed;
}
function reflectReceipt(host: SubmissionHost, receipt: Receipt) {
  const state = host.sessionActor.getSnapshot();
  try {
    if (receipt.kind === "steered" && activeTurnTargetIsCurrent(state, receipt.target, receipt.turnId))
      host.setStatus("Steered current turn.");
    if (receipt.kind === "started" && state.status === "active")
      host.sessionActor.send({
        type: "turn.start-acknowledged",
        target: receipt.target,
        anchorItemId: receipt.anchorItemId,
        turnId: receipt.turnId,
      });
  } catch (error) {
    host.addSystemMessage(`Codex accepted the input, but Panel could not update the conversation: ${errorMessage(error)}`);
  }
}
