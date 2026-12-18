import type { ActivePanelOperation } from "../panel-operation-policy";

type SlashCommandSurface = "panelAction" | "threadSetting" | "diagnostic" | "composition";

const SLASH_COMMAND_SURFACE_LABELS: Record<SlashCommandSurface, string> = {
  panelAction: "Panel actions",
  threadSetting: "Thread settings",
  diagnostic: "Diagnostics",
  composition: "Composition",
};

interface SlashCommandSubcommandDefinition {
  readonly subcommand: string;
  readonly arguments?: string;
  readonly detail: string;
}

interface SlashCommandDefinition {
  readonly operation: ActivePanelOperation | null | ((args: string) => ActivePanelOperation | null);
  readonly requires: readonly ("connection" | "restored-thread")[];
  readonly arguments?: string;
  readonly surface: SlashCommandSurface;
  readonly detail: string;
  readonly subcommands?: readonly SlashCommandSubcommandDefinition[];
}

const GOAL_SUBCOMMANDS = [
  { subcommand: "set", arguments: "<objective>", detail: "Create or update the thread goal." },
  { subcommand: "edit", detail: "Load the current thread goal into the composer." },
  { subcommand: "pause", detail: "Pause the current thread goal." },
  { subcommand: "resume", detail: "Resume the current thread goal." },
  { subcommand: "clear", detail: "Clear the current thread goal." },
] as const satisfies readonly SlashCommandSubcommandDefinition[];

type GoalSubcommandDefinition = (typeof GOAL_SUBCOMMANDS)[number];

function overrideOperation(args: string): ActivePanelOperation | null {
  return args ? "thread-settings" : null;
}

const commands = {
  clear: {
    surface: "panelAction",
    requires: [],
    operation: "submit",
    detail: "Clear the current panel and start a fresh Codex thread.",
  },
  resume: {
    surface: "panelAction",
    requires: ["connection"],
    operation: "submit",
    arguments: "[thread]",
    detail: "Resume a recent Codex thread.",
  },
  reconnect: {
    surface: "panelAction",
    requires: [],
    operation: "submit",
    detail: "Reconnect to Codex app-server and resume the active thread.",
  },
  refer: {
    surface: "composition",
    requires: ["connection", "restored-thread"],
    operation: "submit",
    arguments: "<thread> <message>",
    detail: "Send a message with recent turns from another non-archived thread.",
  },
  web: {
    surface: "composition",
    requires: ["connection", "restored-thread"],
    operation: "submit",
    arguments: "<url> [message]",
    detail: "Fetch readable web content as context and send it with an optional message.",
  },
  fork: {
    surface: "panelAction",
    requires: ["connection", "restored-thread"],
    operation: "fork",
    detail: "Fork the active Codex thread.",
  },
  btw: {
    surface: "panelAction",
    requires: ["connection", "restored-thread"],
    operation: "start-side-chat",
    arguments: "[message]",
    detail: "Open a temporary side chat, optionally with an initial message.",
  },
  rollback: {
    surface: "panelAction",
    requires: ["connection", "restored-thread"],
    operation: "rollback",
    detail: "Roll back the latest turn and restore its prompt.",
  },
  compact: {
    surface: "panelAction",
    requires: ["restored-thread"],
    operation: "compact",
    detail: "Compact the current thread context.",
  },
  archive: {
    surface: "panelAction",
    requires: ["connection", "restored-thread"],
    operation: "submit",
    arguments: "<thread>",
    detail: "Archive the selected Codex thread.",
  },
  rename: {
    surface: "panelAction",
    requires: ["connection", "restored-thread"],
    operation: "submit",
    arguments: "<thread> <name>",
    detail: "Rename the selected Codex thread.",
  },
  "auto-review": {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: "thread-settings",
    detail: "Toggle auto-review for subsequent turns.",
  },
  fast: {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: "thread-settings",
    detail: "Toggle fast mode for subsequent turns.",
  },
  plan: {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: "thread-settings",
    arguments: "[message]",
    detail: "Toggle Plan mode for subsequent turns, optionally with a message.",
  },
  goal: {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: (args) => (args.trim() ? "goal-mutation" : "goal-read"),
    arguments: `[${GOAL_SUBCOMMANDS.map(subcommandSyntax).join("|")}]`,
    detail: "Show or manage the current thread goal.",
    subcommands: GOAL_SUBCOMMANDS,
  },
  status: {
    surface: "diagnostic",
    requires: ["connection", "restored-thread"],
    operation: null,
    detail: "Show current thread, context, and usage limits.",
  },
  permissions: {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: overrideOperation,
    arguments: "[profile|default]",
    detail: "Show or set the permission profile for subsequent turns.",
  },
  doctor: {
    surface: "diagnostic",
    requires: [],
    operation: null,
    detail: "Show Codex CLI and Codex app-server diagnostics.",
  },
  tools: {
    surface: "diagnostic",
    requires: ["connection", "restored-thread"],
    operation: null,
    detail: "Show Codex plugins, tool providers, and skills reported by Codex app-server.",
  },
  model: {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: overrideOperation,
    arguments: "[model|default]",
    detail: "Show or set the model for subsequent turns.",
  },
  reasoning: {
    surface: "threadSetting",
    requires: ["connection", "restored-thread"],
    operation: overrideOperation,
    arguments: "[level|default]",
    detail: "Show or set reasoning effort for subsequent turns.",
  },
  help: {
    surface: "diagnostic",
    requires: [],
    operation: null,
    detail: "Show this command list.",
  },
} as const satisfies Record<string, SlashCommandDefinition>;

export type SlashCommandName = keyof typeof commands;

export const threadTitleCommands = {
  resume: "exclude-active",
  refer: "exclude-active",
  archive: "active-first-when-empty",
  rename: "active-first-when-empty",
} as const satisfies Partial<Record<SlashCommandName, "exclude-active" | "active-first-when-empty">>;

export type ThreadTitleCommand = keyof typeof threadTitleCommands;

export function isThreadTitleCommand(name: SlashCommandName): name is ThreadTitleCommand {
  return Object.hasOwn(threadTitleCommands, name);
}

export function isSlashCommandName(value: string): value is SlashCommandName {
  return Object.hasOwn(commands, value);
}

export const commandNames: readonly SlashCommandName[] = Object.keys(commands).filter(isSlashCommandName);

export function slashCommandDefinition(name: SlashCommandName): SlashCommandDefinition {
  return commands[name];
}

export function slashCommandRequiresConnection(name: SlashCommandName): boolean {
  return slashCommandDefinition(name).requires.includes("connection");
}

export function slashCommandRequiresRestoredThread(name: SlashCommandName): boolean {
  return slashCommandDefinition(name).requires.includes("restored-thread");
}

export function activePanelOperationForSlashCommand(name: SlashCommandName, args: string): ActivePanelOperation | null {
  const { operation } = commands[name];
  return typeof operation === "function" ? operation(args) : operation;
}

function subcommandSyntax(definition: SlashCommandSubcommandDefinition): string {
  return definition.arguments ? `${definition.subcommand} ${definition.arguments}` : definition.subcommand;
}

export function subcommandUsage(command: string, definition: SlashCommandSubcommandDefinition): string {
  return `${command} ${subcommandSyntax(definition)}`;
}

export function slashCommandUsage(name: SlashCommandName): string {
  const { arguments: syntax } = slashCommandDefinition(name);
  return syntax ? `/${name} ${syntax}` : `/${name}`;
}

export function goalSubcommandDefinition(subcommand: string): GoalSubcommandDefinition | null {
  return GOAL_SUBCOMMANDS.find((item) => item.subcommand === subcommand) ?? null;
}

export interface SlashCommandHelpSection {
  readonly title: string;
  readonly auditFacts: readonly { key: string; value: string }[];
}

export function slashCommandHelpSections(): SlashCommandHelpSection[] {
  return Object.entries(SLASH_COMMAND_SURFACE_LABELS)
    .map(([surface, title]) => ({
      title,
      auditFacts: commandNames.filter((name) => commands[name].surface === surface).flatMap(slashCommandHelpRows),
    }))
    .filter((section) => section.auditFacts.length > 0);
}

function slashCommandHelpRows(name: SlashCommandName) {
  const command = slashCommandDefinition(name);
  if (!command.subcommands) return [{ key: slashCommandUsage(name), value: command.detail }];

  return [
    { key: `/${name}`, value: command.detail },
    ...command.subcommands.map((subcommand) => ({
      key: subcommandUsage(`/${name}`, subcommand),
      value: subcommand.detail,
    })),
  ];
}
