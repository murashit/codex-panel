import type { Thread } from "../../../../domain/threads/model";
import type { ComposerInputSnapshot } from "../composer/input-snapshot";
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
import { contextSlashCommands } from "./execute-context";
import { runtimeSlashCommands } from "./execute-runtime";
import { threadSlashCommands } from "./execute-thread";
import type {
  SlashCommandExecutionContext,
  SlashCommandExecutionPorts,
  SlashCommandExecutionResult,
  SlashCommandHandler,
} from "./execution-contracts";

const commandHandlers: Record<SlashCommandName, SlashCommandHandler> = {
  ...threadSlashCommands,
  ...contextSlashCommands,
  ...runtimeSlashCommands,
};

export interface PanelSlashCommandHost extends SlashCommandExecutionPorts {
  sessionActor: ChatSessionActor;
  connectionAvailable: () => boolean;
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
  const context: SlashCommandExecutionContext = {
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
    ...(inputSnapshot !== undefined ? { inputSnapshot } : {}),
    submission,
  };
  if (args && !("arguments" in slashCommandDefinition(command))) {
    context.addSystemMessage(usageError(command, "does not take arguments"));
    return;
  }
  return (await commandHandlers[command](context, args)) ?? undefined;
}

const NOOP_SUBMISSION_ADOPTION: ComposerSubmissionAdoption = {
  isCurrent: () => true,
  adoptPanelTarget: () => undefined,
};
