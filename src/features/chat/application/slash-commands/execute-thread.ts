import { errorMessage } from "../../../../domain/text/error-message";
import { parseThreadAndTextArgs, parseThreadOnlyArgs, resolveThreadArgument, usageError } from "./arguments";
import type { SlashCommandExecutionContext, SlashCommandExecutionResult } from "./execution-contracts";

export type ThreadSlashCommandName = "clear" | "resume" | "reconnect" | "fork" | "btw" | "rollback" | "compact" | "archive" | "rename";

type ThreadSlashCommandContext = Pick<
  SlashCommandExecutionContext,
  | "activeThreadId"
  | "forkSourceThreadId"
  | "listedThreads"
  | "threadCommandTarget"
  | "submission"
  | "startNewThread"
  | "resumeThread"
  | "reconnect"
  | "threadCommands"
  | "openSideChat"
  | "addSystemMessage"
>;

export async function executeThreadSlashCommand(
  command: ThreadSlashCommandName,
  args: string,
  context: ThreadSlashCommandContext,
): Promise<SlashCommandExecutionResult | undefined> {
  const reportFailure = (error: unknown): void => {
    context.addSystemMessage(errorMessage(error));
  };
  const forkSourceThreadId = context.forkSourceThreadId ?? context.activeThreadId;
  switch (command) {
    case "clear":
      context.submission.adoptPanelTarget(null);
      await context.startNewThread();
      return;
    case "resume": {
      const query = parseThreadOnlyArgs(args, { allowEmpty: true });
      if (query === null) {
        context.addSystemMessage(usageError(command, "requires a quoted title when the title contains spaces"));
        return;
      }
      const thread = resolveThreadArgument(command, query, context.listedThreads, context.threadCommandTarget);
      if (!thread.ok) {
        context.addSystemMessage(thread.message);
        return;
      }
      context.submission.adoptPanelTarget(thread.thread.id);
      await context.resumeThread(thread.thread.id);
      return;
    }
    case "reconnect":
      await context.reconnect({
        beforeTargetReset: () => {
          context.submission.adoptPanelTarget(null);
        },
      });
      return;
    case "fork":
      if (!forkSourceThreadId) {
        noActiveThread(context, "to fork");
        return;
      }
      await context.threadCommands.forkThread(forkSourceThreadId).catch(reportFailure);
      return;
    case "btw":
      if (!context.activeThreadId) {
        noActiveThread(context, "for a side chat");
        return;
      }
      if (!context.openSideChat) {
        context.addSystemMessage("Side chat is not available.");
        return;
      }
      if (args) await context.openSideChat(context.activeThreadId, args);
      else await context.openSideChat(context.activeThreadId);
      return;
    case "rollback":
      if (!forkSourceThreadId) {
        noActiveThread(context, "to roll back");
        return;
      }
      await context.threadCommands
        .rollbackThread(forkSourceThreadId, { adoptPanelTarget: context.submission.adoptPanelTarget })
        .catch(reportFailure);
      return;
    case "compact":
      if (!context.activeThreadId) {
        noActiveThread(context, "to compact");
        return;
      }
      await context.threadCommands.compactThread(context.activeThreadId);
      return;
    case "archive": {
      const query = parseThreadOnlyArgs(args);
      if (query === null) {
        context.addSystemMessage(usageError(command, args ? "requires one thread title" : "requires a thread"));
        return;
      }
      const thread = resolveThreadArgument(command, query, context.listedThreads, context.threadCommandTarget);
      if (!thread.ok) {
        context.addSystemMessage(thread.message);
        return;
      }
      await context.threadCommands
        .archiveThread(
          thread.thread.id,
          undefined,
          thread.thread.id === context.activeThreadId
            ? () => {
                context.submission.adoptPanelTarget(null);
              }
            : undefined,
        )
        .catch(reportFailure);
      return;
    }
    case "rename": {
      const parsed = parseThreadAndTextArgs(args);
      if (!parsed) {
        context.addSystemMessage(usageError(command, "requires a thread and a name"));
        return;
      }
      const thread = resolveThreadArgument(command, parsed.threadQuery, context.listedThreads, context.threadCommandTarget);
      if (!thread.ok) {
        context.addSystemMessage(thread.message);
        return;
      }
      await context.threadCommands.renameThread(thread.thread.id, parsed.text).catch(reportFailure);
      return;
    }
  }
  const _exhaustive: never = command;
  return _exhaustive;
}

function noActiveThread(context: Pick<ThreadSlashCommandContext, "addSystemMessage">, suffix: string): undefined {
  context.addSystemMessage(`No active thread ${suffix}.`);
}
