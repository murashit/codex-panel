import type { Thread } from "../../../../domain/threads/model";
import type { ComposerInputSnapshot } from "../composer/input-snapshot";
import type { PreparedInput } from "../composer/prepared-input";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, forkDraft } from "../state/model";
import type { ComposerSubmissionAdoption } from "../submission/input-claim";
import { usageError } from "./arguments";
import {
  activePanelOperationForSlashCommand,
  type SlashCommandName,
  slashCommandDefinition,
  slashCommandRequiresConnection,
} from "./catalog";
import { executeContextSlashCommand } from "./execute-context";
import { executeRuntimeSlashCommand } from "./execute-runtime";
import { executeThreadSlashCommand } from "./execute-thread";
import type { SlashCommandExecutionContext, SlashCommandExecutionPorts, SlashCommandExecutionResult } from "./execution-contracts";

async function executeSlashCommand(
  command: SlashCommandName,
  args: string,
  context: SlashCommandExecutionContext,
): Promise<SlashCommandExecutionResult | undefined> {
  if (args && !("arguments" in slashCommandDefinition(command))) {
    context.addSystemMessage(usageError(command, "does not take arguments"));
    return;
  }

  switch (command) {
    case "clear":
    case "resume":
    case "reconnect":
    case "fork":
    case "btw":
    case "rollback":
    case "compact":
    case "archive":
    case "rename":
      return executeThreadSlashCommand(command, args, context);
    case "refer":
    case "web":
    case "goal":
      return executeContextSlashCommand(command, args, context);
    case "fast":
    case "auto-review":
    case "plan":
    case "status":
    case "permissions":
    case "doctor":
    case "tools":
    case "model":
    case "reasoning":
    case "help":
      return executeRuntimeSlashCommand(command, args, context);
  }
  const _exhaustive: never = command;
  return _exhaustive;
}

export interface PanelSlashCommandHost extends SlashCommandExecutionPorts {
  sessionActor: ChatSessionActor;
  connectionAvailable: () => boolean;
  referThread: (thread: Thread, message: string, inputSnapshot: ComposerInputSnapshot) => Promise<PreparedInput>;
  readWebUrl: (url: string, message: string, inputSnapshot: ComposerInputSnapshot, isCurrent?: () => boolean) => Promise<PreparedInput>;
  listedThreads: () => readonly Thread[];
}

export async function executePanelSlashCommand(
  host: PanelSlashCommandHost,
  command: SlashCommandName,
  args: string,
  inputSnapshot?: ComposerInputSnapshot,
  submission: ComposerSubmissionAdoption = NOOP_SUBMISSION_ADOPTION,
): Promise<SlashCommandExecutionResult | undefined> {
  const snapshot = host.sessionActor.getSnapshot();
  const operation = activePanelOperationForSlashCommand(command, args);
  if (operation) {
    const decision = activePanelOperationDecision(snapshot, operation);
    if (decision.kind === "blocked") throw new Error(decision.message);
  }
  const listedThreads = host.listedThreads();
  if (!host.connectionAvailable() && slashCommandRequiresConnection(command)) return;
  const draft = forkDraft(snapshot);
  return executeSlashCommand(command, args, {
    ...host,
    addSystemMessage: (text) => {
      if (submission.isCurrent()) host.addSystemMessage(text);
    },
    addStructuredSystemMessage: (text, details) => {
      if (submission.isCurrent()) host.addStructuredSystemMessage(text, details);
    },
    activeThreadId: activeThreadId(snapshot),
    ...(draft ? { forkSourceThreadId: draft.sourceThreadId } : {}),
    listedThreads,
    ...(inputSnapshot?.threadCommandTarget ? { threadCommandTarget: inputSnapshot.threadCommandTarget } : {}),
    referThread: host.referThread,
    readWebUrl: host.readWebUrl,
    ...(inputSnapshot !== undefined ? { inputSnapshot } : {}),
    submission,
  });
}

const NOOP_SUBMISSION_ADOPTION: ComposerSubmissionAdoption = {
  isCurrent: () => true,
  adoptPanelTarget: () => undefined,
};
