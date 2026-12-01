import { errorMessage } from "../../../../domain/text/error-message";
import { resolveThreadCommand } from "./arguments";
import type { SlashCommandExecutionContext, SlashCommandHandler } from "./execution-contracts";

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

export const threadSlashCommands = {
  async clear(context) {
    context.submission.adoptPanelTarget(null);
    await context.startNewThread();
  },
  async resume(context, args) {
    const target = resolveThreadCommand("resume", args, context);
    if (!target) return;
    context.submission.adoptPanelTarget(target.thread.id);
    await context.resumeThread(target.thread.id);
  },
  async reconnect(context) {
    await context.reconnect({
      beforeTargetReset: () => {
        context.submission.adoptPanelTarget(null);
      },
    });
  },
  async fork(context) {
    const forkSourceThreadId = context.forkSourceThreadId ?? context.activeThreadId;
    if (!forkSourceThreadId) {
      noActiveThread(context, "to fork");
      return;
    }
    await context.threadCommands.forkThread(forkSourceThreadId).catch(reportFailure(context));
  },
  async btw(context, args) {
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
  },
  async rollback(context) {
    const forkSourceThreadId = context.forkSourceThreadId ?? context.activeThreadId;
    if (!forkSourceThreadId) {
      noActiveThread(context, "to roll back");
      return;
    }
    await context.threadCommands
      .rollbackThread(forkSourceThreadId, { adoptPanelTarget: context.submission.adoptPanelTarget })
      .catch(reportFailure(context));
  },
  async compact(context) {
    if (!context.activeThreadId) {
      noActiveThread(context, "to compact");
      return;
    }
    await context.threadCommands.compactThread(context.activeThreadId);
  },
  async archive(context, args) {
    const target = resolveThreadCommand("archive", args, context);
    if (!target) return;
    await context.threadCommands
      .archiveThread(
        target.thread.id,
        undefined,
        target.thread.id === context.activeThreadId
          ? () => {
              context.submission.adoptPanelTarget(null);
            }
          : undefined,
      )
      .catch(reportFailure(context));
  },
  async rename(context, args) {
    const target = resolveThreadCommand("rename", args, context);
    if (!target) return;
    await context.threadCommands.renameThread(target.thread.id, target.text).catch(reportFailure(context));
  },
} satisfies Record<string, SlashCommandHandler<ThreadSlashCommandContext>>;

function noActiveThread(context: Pick<ThreadSlashCommandContext, "addSystemMessage">, suffix: string): undefined {
  context.addSystemMessage(`No active thread ${suffix}.`);
}

function reportFailure(context: ThreadSlashCommandContext) {
  return (error: unknown): void => {
    context.addSystemMessage(errorMessage(error));
  };
}
