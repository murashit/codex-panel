import { formatGoalElapsed, formatGoalTokens, type ThreadGoal } from "../../../../domain/threads/goal";
import type { ThreadStreamAuditFact, ThreadStreamNoticeSection } from "../../domain/thread-stream/items";
import { parseWebCommandArgs, resolveThreadCommand, usageError } from "./arguments";
import { goalSubcommandDefinition, subcommandUsage } from "./catalog";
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
  const trimmed = args.trim();
  if (!trimmed) {
    const goal = context.goals.activeGoal();
    if (!goal) context.addSystemMessage("No goal set.");
    else context.addStructuredSystemMessage("Thread goal", goalDetails(goal));
    return;
  }
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const definition = goalSubcommandDefinition(match?.[1] ?? "");
  if (!definition) {
    context.addSystemMessage(usageError("goal", "requires a valid subcommand"));
    return;
  }
  const objective = match?.[2]?.trim() ?? "";
  const action = definition.subcommand;
  if ((action === "set") !== Boolean(objective)) {
    const usage = subcommandUsage("/goal", definition);
    const reason = action === "set" ? "requires an objective" : "does not take arguments";
    context.addSystemMessage(`${usage} ${reason}. Usage: ${usage}`);
    return;
  }
  if (action === "set") {
    await context.goals.setObjective(objective, context.submission);
    return;
  }
  const threadId = context.activeThreadId;
  if (!threadId) {
    context.addSystemMessage("No active thread for goal management.");
    return;
  }
  const goal = context.goals.activeGoal();
  if (!goal) {
    context.addSystemMessage("No goal set.");
    return;
  }
  if (action === "edit") return { composerDraft: `/goal set ${goal.objective}` };
  switch (action) {
    case "pause":
      await context.goals.setStatus(threadId, "paused");
      return;
    case "resume":
      await context.goals.setStatus(threadId, "active");
      return;
    case "clear":
      await context.goals.clear(threadId);
      return;
    default:
      return action satisfies never;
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
