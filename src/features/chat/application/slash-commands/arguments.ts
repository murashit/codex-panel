import { shortThreadId, type Thread } from "../../../../domain/threads/model";
import { resolveThreadSearchQuery } from "../../../../domain/threads/search";
import { threadDisplayTitle } from "../../../../domain/threads/title";
import {
  goalSubcommandDefinition,
  isSlashCommandName,
  type SlashCommandName,
  slashCommandDefinition,
  slashCommandUsage,
  subcommandUsage,
} from "./catalog";
import type { SlashCommandExecutionContext } from "./execution-contracts";

export interface ParsedSlashCommand {
  command: SlashCommandName;
  args: string;
}

export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const match = /^\/([A-Za-z-]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  const command = match[1];
  if (!command || !isSlashCommandName(command)) return null;
  return { command, args: match.at(2)?.trim() ?? "" };
}

export function parseGoalCommand(args: string) {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim());
  if (!match) return { action: "show" } as const;
  const definition = goalSubcommandDefinition(match[1] ?? "");
  if (!definition) return { action: "invalid", message: usageError("goal", "requires a valid subcommand") } as const;
  const objective = match[2]?.trim() ?? "";
  if (definition.subcommand === "set" && objective) return { action: "set", objective } as const;
  if (definition.subcommand !== "set" && !objective) return { action: definition.subcommand };
  const usage = subcommandUsage("/goal", definition);
  const reason = objective ? "does not take arguments" : "requires an objective";
  return { action: "invalid", message: `${usage} ${reason}. Usage: ${usage}` } as const;
}

export function parseWebCommandArgs(args: string): { url: string; message: string } | null {
  const match = /^(\S+)(?:\s+([\s\S]*\S))?\s*$/.exec(args);
  if (!match) return null;
  const url = match[1];
  const message = match[2] ?? "";
  return url !== undefined ? { url, message } : null;
}

export const THREAD_TITLE_COMMANDS = ["resume", "refer", "archive", "rename"] as const;

export type ThreadTitleCommand = (typeof THREAD_TITLE_COMMANDS)[number];

export interface ThreadCommandTarget {
  readonly command: ThreadTitleCommand;
  readonly threadId: string;
  readonly title: string;
}

export interface ParsedThreadTitleArgument {
  readonly title: string;
  readonly rest: string;
}

export function threadCommandTargetForDraft(draft: string, target: ThreadCommandTarget | null): ThreadCommandTarget | null {
  if (!target) return null;
  const command = parseSlashCommand(draft.trim());
  if (command?.command !== target.command) return null;
  const parsed = parseThreadTitleArgument(command.args);
  return parsed?.title === target.title ? target : null;
}

export function quotedThreadTitleArgument(title: string): string {
  return `"${title.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function parseThreadTitleArgument(input: string): ParsedThreadTitleArgument | null {
  const source = input.trimStart();
  if (!source) return null;
  if (!source.startsWith('"')) {
    const match = /^(\S+)([\s\S]*)$/.exec(source);
    const title = match?.[1];
    const rest = match?.[2];
    return title === undefined || rest === undefined ? null : { title, rest: rest.trimStart() };
  }

  const { title, rest } = readQuotedTitle(source);
  if (rest === null || (rest && !/^\s/.test(rest))) return null;
  return { title, rest: rest.trimStart() };
}

export function partialThreadTitleQuery(input: string): string | null {
  if (!input.startsWith('"')) return /\s/.test(input) ? null : input;
  const { title, rest } = readQuotedTitle(input);
  return rest === null ? title : null;
}

// A null remainder means the closing quote has not been typed yet.
function readQuotedTitle(source: string): { title: string; rest: string | null } {
  let title = "";
  for (let index = 1; index < source.length; index += 1) {
    const character = source.charAt(index);
    if (character === "\\") {
      const escaped = source.charAt(index + 1);
      if (!escaped) break;
      if (escaped !== "\\" && escaped !== '"') title += "\\";
      title += escaped;
      index += 1;
      continue;
    }
    if (character === '"') return { title, rest: source.slice(index + 1) };
    title += character;
  }
  return { title, rest: null };
}

export function usageError(command: SlashCommandName, message: string): string {
  const definition = slashCommandDefinition(command);
  return `${definition.command} ${message}. Usage: ${slashCommandUsage(definition)}`;
}

type ThreadCommandContext = Pick<SlashCommandExecutionContext, "listedThreads" | "submission" | "activeThreadId" | "addSystemMessage">;

export function resolveThreadCommand(
  command: ThreadTitleCommand,
  args: string,
  context: ThreadCommandContext,
): { thread: Thread; text: string } | null {
  const parsed = parseThreadTitleArgument(args);
  const query = parsed?.title.trim() ?? "";
  const text = parsed?.rest.trim() ?? "";
  const invalid = threadArgumentError(command, args, query, text);
  if (invalid) {
    context.addSystemMessage(usageError(command, invalid));
    return null;
  }
  const threads = context.listedThreads;
  const completedTarget = context.submission.inputSnapshot.threadCommandTarget;
  if (completedTarget?.command === command && completedTarget.title === query) {
    const completedThread = threads.find((thread) => thread.id === completedTarget.threadId);
    if (completedThread) return { thread: completedThread, text };
    context.addSystemMessage(`Completed thread is no longer available: ${completedTarget.title}`);
    return null;
  }

  const excludedId = command === "refer" ? context.activeThreadId : null;
  const searchThreads = excludedId ? threads.filter((thread) => thread.id !== excludedId) : threads;
  const resolution = resolveThreadSearchQuery(searchThreads, query);
  if (resolution.kind === "match") return { thread: resolution.match.thread, text };
  if (resolution.kind === "multiple") {
    const matches = resolution.matches.map(({ thread }) => `${threadDisplayTitle(thread)} (${shortThreadId(thread.id)})`).join(", ");
    context.addSystemMessage(`Multiple matching threads: ${matches}`);
    return null;
  }
  const exactExcluded =
    excludedId &&
    threads.find((thread) => thread.id === excludedId && threadDisplayTitle(thread).trim().toLowerCase() === query.toLowerCase());
  if (exactExcluded) return { thread: exactExcluded, text };
  context.addSystemMessage(query ? `No matching thread: ${query}` : "No recent threads to resume.");
  return null;
}

function threadArgumentError(command: ThreadTitleCommand, args: string, query: string, text: string): string | null {
  switch (command) {
    case "resume":
      return args.trim() && (!query || text) ? "requires a quoted title when the title contains spaces" : null;
    case "archive":
      if (!args) return "requires a thread";
      return query && !text ? null : "requires one thread title";
    case "rename":
      return query && text ? null : "requires a thread and a name";
    case "refer":
      return query && text ? null : "requires a thread and a message";
  }
}
