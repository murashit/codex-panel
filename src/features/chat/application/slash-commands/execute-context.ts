import { formatGoalElapsed, formatGoalTokens, type ThreadGoal } from "../../../../domain/threads/goal";
import type { ThreadStreamAuditFact, ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import { parseGoalCommand, parseWebCommandArgs, resolveThreadCommand, usageError } from "./arguments";
import type { SlashCommandExecutionContext, SlashCommandExecutionResult, SlashCommandHandler } from "./execution-contracts";

type ContextSlashCommandContext = Pick<
  SlashCommandExecutionContext,
  | "activeThreadId"
  | "listedThreads"
  | "threadCommandTarget"
  | "inputSnapshot"
  | "submission"
  | "referThread"
  | "readWebUrl"
  | "goals"
  | "addSystemMessage"
  | "addStructuredSystemMessage"
>;

export const contextSlashCommands = {
  async refer(context, args) {
    const target = resolveThreadCommand("refer", args, context);
    if (!target) return;
    if (target.thread.id === context.activeThreadId) {
      context.addSystemMessage("Use the current thread directly instead of referencing it.");
      return;
    }
    if (!context.inputSnapshot) {
      context.addSystemMessage("Cannot reference a thread without composer input context.");
      return;
    }
    const reference = await context.referThread(target.thread, target.text, context.inputSnapshot);
    return { sendInput: reference };
  },
  async web(context, args) {
    const parsed = parseWebCommandArgs(args);
    if (!parsed) {
      context.addSystemMessage(usageError("web", "requires a URL"));
      return;
    }
    if (!context.inputSnapshot) {
      context.addSystemMessage("Cannot read a web URL without composer input context.");
      return;
    }
    const web = await context.readWebUrl(parsed.url, parsed.message, context.inputSnapshot, context.submission.isCurrent);
    return { sendInput: web };
  },
  goal: executeGoalCommand,
} satisfies Record<string, SlashCommandHandler<ContextSlashCommandContext>>;

async function executeGoalCommand(context: ContextSlashCommandContext, args: string): Promise<SlashCommandExecutionResult | undefined> {
  const command = parseGoalCommand(args);
  if (command.action === "invalid") {
    context.addSystemMessage(command.message);
    return;
  }
  if (command.action === "set") {
    await context.goals.setObjective(command.objective, context.submission);
    return;
  }
  const threadId = context.activeThreadId;
  if (command.action === "show") {
    const goal = context.goals.activeGoal();
    if (goal) context.addStructuredSystemMessage("Thread goal", goalDetails(goal));
    else context.addSystemMessage("No goal set.");
    return;
  }
  if (!threadId) {
    context.addSystemMessage("No active thread for goal management.");
    return;
  }
  const goal = context.goals.activeGoal();
  if (!goal) {
    context.addSystemMessage("No goal set.");
    return;
  }
  switch (command.action) {
    case "edit":
      return { composerDraft: `/goal set ${goal.objective}` };
    case "clear":
      await context.goals.clear(threadId);
      return;
    case "pause":
    case "resume":
      await context.goals.setStatus(threadId, command.action === "pause" ? "paused" : "active");
      return;
  }
}

function goalDetails(goal: ThreadGoal): ThreadStreamNoticeSection[] {
  const auditFacts: ThreadStreamAuditFact[] = [
    { key: "status", value: goal.status },
    { key: "objective", value: goal.objective },
    { key: "tokens", value: formatGoalTokens(goal) },
    { key: "elapsed", value: formatGoalElapsed(goal.timeUsedSeconds) },
  ];
  return [{ auditFacts }];
}
