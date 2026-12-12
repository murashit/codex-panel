import type { Thread } from "../../../../domain/threads/model";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, forkDraft } from "../state/model";
import { type ParsedSlashCommand, usageError } from "./arguments";
import { activePanelOperationForSlashCommand, type SlashCommandName, slashCommandDefinition } from "./catalog";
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
  listedThreads: () => readonly Thread[];
}

export async function executePanelSlashCommand(
  host: PanelSlashCommandHost,
  { command, args }: ParsedSlashCommand,
  submission: SlashCommandExecutionContext["submission"],
): Promise<SlashCommandExecutionResult> {
  const snapshot = host.sessionActor.getSnapshot();
  const operation = activePanelOperationForSlashCommand(command, args);
  if (operation) {
    const decision = activePanelOperationDecision(snapshot, operation);
    if (decision.kind === "blocked") throw new Error(decision.message);
  }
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
    listedThreads: host.listedThreads(),
    submission,
  };
  if (args && !("arguments" in slashCommandDefinition(command))) {
    context.addSystemMessage(usageError(command, "does not take arguments"));
    return { kind: "consumed" };
  }
  return commandHandlers[command](context, args);
}
