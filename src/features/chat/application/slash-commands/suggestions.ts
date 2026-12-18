import type { ModelMetadata } from "../../../../domain/runtime/catalog";
import {
  findModelMetadataByIdOrName,
  reasoningEffortDescriptionForModelMetadata,
  sortedModelMetadata,
  supportedEffortsForModelMetadata,
} from "../../../../domain/runtime/catalog";
import type { RuntimePermissionProfileSummary } from "../../../../domain/runtime/permissions";
import type { Thread } from "../../../../domain/threads/model";
import { shortThreadId } from "../../../../domain/threads/model";
import { threadSearchMatches } from "../../../../domain/threads/search";
import { threadCommandDisplayTitle } from "../../../../domain/threads/title";
import type { ComposerSuggestion } from "../composer/suggestion";
import { partialThreadTitleQuery, quotedThreadTitleArgument } from "./arguments";
import {
  commandNames,
  isSlashCommandName,
  isThreadTitleCommand,
  slashCommandDefinition,
  type SlashCommandName,
  slashCommandUsage,
  subcommandUsage,
  threadTitleCommands,
  type ThreadTitleCommand,
} from "./catalog";

interface SlashSuggestionContext {
  threads: readonly Thread[];
  models: readonly ModelMetadata[];
  currentModel: string | null;
  activeThreadId: string | null;
  permissionProfiles: readonly RuntimePermissionProfileSummary[];
  available: (command: SlashCommandName) => boolean;
}

const SUGGESTION_LIMIT = 8;

function completion(display: string, detail: string, start: number, replacement = display): ComposerSuggestion {
  return { display, detail, replacement, start, appendSpaceOnInsert: true };
}

export function activeSlashCommandSuggestions(beforeCursor: string, context: SlashSuggestionContext): ComposerSuggestion[] | null {
  const name = /^\/([A-Za-z-]*)/.exec(beforeCursor)?.[1];
  if (name === undefined) return null;
  if (isSlashCommandName(name) && !context.available(name)) return [];
  const rest = beforeCursor.slice(name.length + 1);
  if (!rest) return commandSuggestions(name.toLowerCase(), context.available);
  if (!isSlashCommandName(name)) return null;

  const raw = /^\s+([^\n]{0,120})$/.exec(rest)?.[1];
  if (raw === undefined) return null;
  const start = beforeCursor.length - raw.length;
  if (isThreadTitleCommand(name)) return threadCommandSuggestions(name, raw, start, context);
  const { subcommands } = slashCommandDefinition(name);
  if (subcommands) {
    const query = raw.toLowerCase();
    if (!/^[A-Za-z-]*$/.test(raw) || subcommands.some((item) => item.subcommand === query)) return null;
    return subcommands
      .filter((item) => item.subcommand.startsWith(query))
      .slice(0, SUGGESTION_LIMIT)
      .map((item) => completion(item.subcommand, `${subcommandUsage(`/${name}`, item)} - ${item.detail}`, start));
  }

  const value = raw.trim();
  const query = value.toLowerCase();
  if (query === "default" || (query && /\s$/.test(raw))) return null;
  switch (name) {
    case "model":
      return modelOverrideSuggestions(query, start, context.models);
    case "reasoning":
      return reasoningEffortOverrideSuggestions(query, start, context.models, context.currentModel);
    case "permissions":
      return permissionProfileOverrideSuggestions(value, start, context.permissionProfiles);
    default:
      return null;
  }
}

function commandSuggestions(query: string, available: SlashSuggestionContext["available"]) {
  if (isSlashCommandName(query)) return null;
  return commandNames
    .filter((name) => name.startsWith(query) && available(name))
    .slice(0, SUGGESTION_LIMIT)
    .map((name) => completion(`/${name}`, `${slashCommandUsage(name)} - ${slashCommandDefinition(name).detail}`, 0));
}

function threadCommandSuggestions(
  command: ThreadTitleCommand,
  raw: string,
  start: number,
  { threads, activeThreadId }: SlashSuggestionContext,
) {
  const query = partialThreadTitleQuery(raw);
  if (query === null) return null;
  const policy = threadTitleCommands[command];
  const candidates = policy === "exclude-active" ? threads.filter((thread) => thread.id !== activeThreadId) : threads;
  const matches = threadSearchMatches(candidates, query);
  if (policy === "active-first-when-empty" && !query && activeThreadId) {
    const activeIndex = matches.findIndex(({ thread }) => thread.id === activeThreadId);
    if (activeIndex > 0) matches.unshift(...matches.splice(activeIndex, 1));
  }
  return matches.map(({ thread }) => {
    const title = threadCommandDisplayTitle(thread);
    return {
      ...completion(title, shortThreadId(thread.id), start, quotedThreadTitleArgument(title)),
      threadCommandTarget: { command, threadId: thread.id, title },
    };
  });
}

function modelOverrideSuggestions(query: string, start: number, models: readonly ModelMetadata[]) {
  if (models.some((model) => !model.hidden && model.model.toLowerCase() === query)) return null;
  const suggestions = [
    completion("default", "Reset model override", start),
    ...sortedModelMetadata(models)
      .map((model) => {
        const id = model.id.toLowerCase();
        const name = model.model.toLowerCase();
        const displayName = model.displayName.toLowerCase();
        const score = name.startsWith(query) ? 0 : displayName.includes(query) ? 1 : id.includes(query) ? 2 : -1;
        return { model, score };
      })
      .filter((item) => item.score !== -1)
      .sort((a, b) => a.score - b.score)
      .map(({ model }) => completion(model.model, model.displayName || model.description, start)),
  ];
  return suggestions
    .filter((item) => item.display.toLowerCase().startsWith(query) || item.detail.toLowerCase().includes(query))
    .slice(0, SUGGESTION_LIMIT);
}

function reasoningEffortOverrideSuggestions(query: string, start: number, models: readonly ModelMetadata[], currentModel: string | null) {
  const model = findModelMetadataByIdOrName(models, currentModel);
  const efforts = supportedEffortsForModelMetadata(model);
  if (efforts.includes(query)) return null;
  const modelDetail = model ? `Supported by ${model.model}` : "Supported reasoning effort";
  const suggestions = [
    completion("default", "Reset effort override", start),
    ...efforts.map((effort) => completion(effort, reasoningEffortDescriptionForModelMetadata(model, effort) ?? modelDetail, start)),
  ];
  return suggestions.filter((item) => item.display.toLowerCase().startsWith(query)).slice(0, SUGGESTION_LIMIT);
}

function permissionProfileOverrideSuggestions(value: string, start: number, profiles: readonly RuntimePermissionProfileSummary[]) {
  const query = value.toLowerCase();
  const allowed = profiles.filter((profile) => profile.allowed);
  if (allowed.some((profile) => profile.id === value)) return null;
  const choices = [
    completion("default", "Reset permission profile", start),
    ...allowed.map((profile) => completion(profile.id, profile.description ?? "Permission profile", start)),
  ];
  const byName = (choice: ComposerSuggestion) => choice.display.toLowerCase().startsWith(query);
  const byDescription = (choice: ComposerSuggestion) =>
    choice.display !== "default" && !byName(choice) && choice.detail.toLowerCase().includes(query);
  return [...choices.filter(byName), ...choices.filter(byDescription)].slice(0, SUGGESTION_LIMIT);
}
