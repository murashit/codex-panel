import { errorMessage } from "../../../../domain/text/error-message";
import { resolveThreadCommand } from "./arguments";
import type { SlashCommandExecutionContext, SlashCommandHandler } from "./execution-contracts";

type ThreadSlashCommandContext = Pick<
  SlashCommandExecutionContext,
  | "activeThreadId"
  | "forkSourceThreadId"
  | "listedThreads"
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
    return { kind: "consumed" };
  },
  async resume(context, args) {
    const target = resolveThreadCommand("resume", args, context);
    if (!target) return { kind: "consumed" };
    context.submission.adoptPanelTarget(target.thread.id);
    await context.resumeThread(target.thread.id);
    return { kind: "consumed" };
  },
  async reconnect(context) {
    await context.reconnect({
      beforeTargetReset: () => {
        context.submission.adoptPanelTarget(null);
      },
    });
    return { kind: "consumed" };
  },
  async fork(context) {
    const forkSourceThreadId = context.forkSourceThreadId ?? context.activeThreadId;
    if (!forkSourceThreadId) return noActiveThread(context, "to fork");
    await context.threadCommands.forkThread(forkSourceThreadId).catch(reportFailure(context));
    return { kind: "consumed" };
  },
  async btw(context, args) {
    if (!context.activeThreadId) return noActiveThread(context, "for a side chat");
    await context.openSideChat(context.activeThreadId, args || undefined);
    return { kind: "consumed" };
  },
  async rollback(context) {
    const forkSourceThreadId = context.forkSourceThreadId ?? context.activeThreadId;
    if (!forkSourceThreadId) return noActiveThread(context, "to roll back");
    await context.threadCommands
      .rollbackThread(forkSourceThreadId, { adoptPanelTarget: context.submission.adoptPanelTarget })
      .catch(reportFailure(context));
    return { kind: "consumed" };
  },
  async compact(context) {
    if (!context.activeThreadId) return noActiveThread(context, "to compact");
    await context.threadCommands.compactThread(context.activeThreadId);
    return { kind: "consumed" };
  },
  async archive(context, args) {
    const target = resolveThreadCommand("archive", args, context);
    if (!target) return { kind: "consumed" };
    const options =
      target.thread.id === context.activeThreadId
        ? {
            afterArchive: () => {
              context.submission.adoptPanelTarget(null);
            },
          }
        : {};
    await context.threadCommands.archiveThread(target.thread.id, options).catch(reportFailure(context));
    return { kind: "consumed" };
  },
  async rename(context, args) {
    const target = resolveThreadCommand("rename", args, context);
    if (!target) return { kind: "consumed" };
    await context.threadCommands.renameThread(target.thread.id, target.text).catch(reportFailure(context));
    return { kind: "consumed" };
  },
} satisfies Record<string, SlashCommandHandler<ThreadSlashCommandContext>>;

function noActiveThread(context: Pick<ThreadSlashCommandContext, "addSystemMessage">, suffix: string) {
  context.addSystemMessage(`No active thread ${suffix}.`);
  return { kind: "consumed" } as const;
}

function reportFailure(context: ThreadSlashCommandContext) {
  return (error: unknown): void => {
    context.addSystemMessage(errorMessage(error));
  };
}
