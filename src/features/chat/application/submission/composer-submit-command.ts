import { errorMessage } from "../../../../domain/text/error-message";
import type { ComposerInput } from "../composer/input";
import type { NoteCandidateProvider } from "../composer/note-context";
import { type PreparedInput, prepareComposerInput } from "../composer/prepared-input";
import { composerPrimaryAction } from "../composer/primary-action";
import { type ParsedSlashCommand, parseSlashCommand, parseWebCommandArgs } from "../slash-commands/arguments";
import { slashCommandRequiresConnection, slashCommandRequiresRestoredThread } from "../slash-commands/catalog";
import { executePanelSlashCommand, type PanelSlashCommandHost } from "../slash-commands/execute";
import type { SlashCommandExecutionResult } from "../slash-commands/execution-contracts";
import {
  activeThreadState,
  activeTurnTargetIsCurrent,
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  panelTargetLeaseIsCurrent,
} from "../state/model";
import { pendingSubmissionMatches } from "../state/pending-submission";
import type { ComposerSubmissionClaim } from "./input-claim";
import { type InputResult, runSubmission, type SubmissionHost } from "./submission-workflow";
import { pendingWebSubmissionItem } from "./web-submission";

const STATUS_INTERRUPT_REQUESTED = "Interrupt requested.";

export interface ComposerSubmitCommandHost extends SubmissionHost, PanelSlashCommandHost {
  connectionAvailable(): boolean;
  resolveFileReference: NoteCandidateProvider["resolveFileReference"];
  composer: Pick<ComposerInput, "draft" | "claimSubmission">;
  showLatest(): void;
}

export async function submitComposer(host: ComposerSubmitCommandHost): Promise<void> {
  const state = host.sessionActor.getSnapshot();
  const draft = host.composer.draft.trim();
  const initial = composerPrimaryAction(state, draft);
  if (initial.action === "cancel-web" && state.context.pendingSubmission) {
    const id = state.context.pendingSubmission.id;
    if (pendingSubmissionMatches(state, id)) {
      host.sessionActor.send({ type: "web-submission.cancelled", submissionId: id });
      state.context.inputClaim?.settle("failed");
    }
    return;
  }
  // Resume can reveal a different direct-input policy for this thread.
  if (initial.actionDisabled && !initial.blockedMessage) return;
  if (initial.action === "interrupt") return interruptTurn(host, state);
  if (!draft) {
    const lease = capturePanelTargetLease(state);
    if ((await host.ensureRestoredThreadLoaded()) && panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), lease))
      admitComposer(host, draft, false);
    return;
  }
  const command = parseSlashCommand(draft);
  const web = command?.command === "web" ? parseWebCommandArgs(command.args) : null;
  const item = web ? pendingWebSubmissionItem(host.localItemIds.next("local-web"), web.url, web.message) : null;
  const id = item?.id;
  const claim = await host.composer.claimSubmission();
  if (!claim) return;
  await runSubmission(host, {
    submissionClaim: claim,
    ...(id ? { pendingSubmissionId: id } : {}),
    prepare: async () => {
      if ((!command || slashCommandRequiresRestoredThread(command.command)) && !(await host.ensureRestoredThreadLoaded()))
        return { kind: "failed" };
      if (!claim.isCurrent() || !admitComposer(host, draft, true)) return { kind: "failed" };
      if (command) {
        if (item) {
          host.sessionActor.send({
            type: "web-submission.pending",
            submission: { id: item.id, item, targetThreadId: activeThreadState(host.sessionActor.getSnapshot())?.id ?? null },
          });
          host.showLatest();
        }
        return executeCommand(host, claim, command, id);
      }
      host.showLatest();
      return prepareComposerInput(draft, claim.inputSnapshot, host.resolveFileReference);
    },
  });
}
function admitComposer(host: ComposerSubmitCommandHost, draft: string, claimed: boolean) {
  const snapshot = host.sessionActor.getSnapshot();
  if (snapshot.context.pendingSubmission) return false;
  const decision = composerPrimaryAction(snapshot, draft, claimed);
  if (decision.blockedMessage) host.addSystemMessage(decision.blockedMessage);
  return !decision.actionDisabled && decision.action !== "interrupt";
}
async function executeCommand(
  host: ComposerSubmitCommandHost,
  claim: ComposerSubmissionClaim,
  command: ParsedSlashCommand,
  id: string | undefined,
): Promise<PreparedInput | InputResult> {
  const current = () => claim.isCurrent() && (!id || pendingSubmissionMatches(host.sessionActor.getSnapshot(), id, "cancellable"));
  if (slashCommandRequiresConnection(command.command) && (!(await host.ensureConnected()) || !current() || !host.connectionAvailable()))
    return { kind: "failed" };
  let result: SlashCommandExecutionResult;
  try {
    result = await executePanelSlashCommand(host, command, {
      inputSnapshot: claim.inputSnapshot,
      isCurrent: current,
      adoptPanelTarget: claim.adoptPanelTarget,
    });
  } catch (error) {
    if (current()) host.addSystemMessage(errorMessage(error));
    return { kind: "failed" };
  }
  if (!claim.isCurrent()) return { kind: "failed" };
  switch (result.kind) {
    case "keep-draft":
      return { kind: "failed" };
    case "consumed":
      return { kind: "accepted" };
    case "replace-draft":
      return { kind: "accepted", replacementDraft: result.text };
    case "send-input":
    case "send-text":
      if (!current()) return { kind: "failed" };
      if (!id) host.showLatest();
      return result.kind === "send-input"
        ? result.input
        : prepareComposerInput(result.text, claim.inputSnapshot, host.resolveFileReference);
  }
}
async function interruptTurn(host: ComposerSubmitCommandHost, state: ChatSessionSnapshot): Promise<void> {
  const threadId = activeThreadState(state)?.id;
  const turnId = state.context.activeTurn.turnId;
  if (!threadId || !turnId) return;
  const target = { threadId, revision: state.context.panelTargetRevision };
  const isCurrent = () => activeTurnTargetIsCurrent(host.sessionActor.getSnapshot(), target, turnId);
  try {
    if (!(await host.turnPort.interruptTurn(threadId, turnId))) return;
    if (!isCurrent()) return;
    host.setStatus(STATUS_INTERRUPT_REQUESTED);
  } catch (error) {
    if (!isCurrent()) return;
    host.addSystemMessage(errorMessage(error));
  }
}
