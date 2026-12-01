import type { ActivePanelOperation } from "../panel-operation-policy";

type SlashCommandSurface = "panelAction" | "threadSetting" | "diagnostic" | "composition";

const SLASH_COMMAND_SURFACE_LABELS: Record<SlashCommandSurface, string> = {
  panelAction: "Panel actions",
  threadSetting: "Thread settings",
  diagnostic: "Diagnostics",
  composition: "Composition",
};

export interface SlashCommandSubcommandDefinition {
  subcommand: string;
  arguments?: string;
  detail: string;
}

export interface SlashCommandDefinitionShape {
  command: string;
  arguments?: string;
  surface: SlashCommandSurface;
  detail: string;
  subcommands?: readonly SlashCommandSubcommandDefinition[];
}

const GOAL_SUBCOMMANDS = [
  { subcommand: "set", arguments: "<objective>", detail: "Create or update the thread goal." },
  { subcommand: "edit", detail: "Load the current thread goal into the composer." },
  { subcommand: "pause", detail: "Pause the current thread goal." },
  { subcommand: "resume", detail: "Resume the current thread goal." },
  { subcommand: "clear", detail: "Clear the current thread goal." },
] as const satisfies readonly SlashCommandSubcommandDefinition[];

type GoalSubcommandDefinition = (typeof GOAL_SUBCOMMANDS)[number];

export const SLASH_COMMANDS = [
  {
    command: "/clear",
    surface: "panelAction",
    detail: "Clear the current panel and start a fresh Codex thread.",
  },
  {
    command: "/resume",
    arguments: "[thread]",
    surface: "panelAction",
    detail: "Resume a recent Codex thread.",
  },
  {
    command: "/reconnect",
    surface: "panelAction",
    detail: "Reconnect to Codex app-server and resume the active thread.",
  },
  {
    command: "/refer",
    arguments: "<thread> <message>",
    surface: "composition",
    detail: "Send a message with recent turns from another non-archived thread.",
  },
  {
    command: "/web",
    arguments: "<url> [message]",
    surface: "composition",
    detail: "Fetch readable web content as context and send it with an optional message.",
  },
  {
    command: "/fork",
    surface: "panelAction",
    detail: "Fork the active Codex thread.",
  },
  {
    command: "/btw",
    arguments: "[message]",
    surface: "panelAction",
    detail: "Open a temporary side chat, optionally with an initial message.",
  },
  {
    command: "/rollback",
    surface: "panelAction",
    detail: "Roll back the latest turn and restore its prompt.",
  },
  { command: "/compact", surface: "panelAction", detail: "Compact the current thread context." },
  {
    command: "/archive",
    arguments: "<thread>",
    surface: "panelAction",
    detail: "Archive the selected Codex thread.",
  },
  {
    command: "/rename",
    arguments: "<thread> <name>",
    surface: "panelAction",
    detail: "Rename the selected Codex thread.",
  },
  {
    command: "/auto-review",
    surface: "threadSetting",
    detail: "Toggle auto-review for subsequent turns.",
  },
  {
    command: "/fast",
    surface: "threadSetting",
    detail: "Toggle fast mode for subsequent turns.",
  },
  {
    command: "/plan",
    arguments: "[message]",
    surface: "threadSetting",
    detail: "Toggle Plan mode for subsequent turns, optionally with a message.",
  },
  {
    command: "/goal",
    arguments: `[${GOAL_SUBCOMMANDS.map(subcommandSyntax).join("|")}]`,
    surface: "threadSetting",
    detail: "Show or manage the current thread goal.",
    subcommands: GOAL_SUBCOMMANDS,
  },
  {
    command: "/status",
    surface: "diagnostic",
    detail: "Show current thread, context, and usage limits.",
  },
  {
    command: "/permissions",
    arguments: "[profile|default]",
    surface: "threadSetting",
    detail: "Show or set the permission profile for subsequent turns.",
  },
  {
    command: "/doctor",
    surface: "diagnostic",
    detail: "Show Codex CLI and Codex app-server diagnostics.",
  },
  {
    command: "/tools",
    surface: "diagnostic",
    detail: "Show Codex plugins, tool providers, and skills reported by Codex app-server.",
  },
  {
    command: "/model",
    arguments: "[model|default]",
    surface: "threadSetting",
    detail: "Show or set the model for subsequent turns.",
  },
  {
    command: "/reasoning",
    arguments: "[level|default]",
    surface: "threadSetting",
    detail: "Show or set reasoning effort for subsequent turns.",
  },
  {
    command: "/help",
    surface: "diagnostic",
    detail: "Show this command list.",
  },
] as const satisfies readonly SlashCommandDefinitionShape[];

type SlashCommand = (typeof SLASH_COMMANDS)[number]["command"];

export type SlashCommandName = SlashCommand extends `/${infer Name}` ? Name : never;

export function isSlashCommandName(value: string): value is SlashCommandName {
  return SLASH_COMMANDS.some((item) => item.command === `/${value}`);
}

export type SlashCommandDefinition = (typeof SLASH_COMMANDS)[number];

const CONNECTION_INDEPENDENT_SLASH_COMMANDS = new Set<SlashCommandName>(["compact", "reconnect", "clear", "help", "doctor"]);

const RESTORATION_INDEPENDENT_SLASH_COMMANDS = new Set<SlashCommandName>(["help", "doctor", "reconnect", "clear", "resume"]);

export function slashCommandRequiresRestoredThread(command: SlashCommandName): boolean {
  return !RESTORATION_INDEPENDENT_SLASH_COMMANDS.has(command);
}

export interface SlashCommandHelpSection {
  readonly title: string;
  readonly auditFacts: readonly { key: string; value: string }[];
}

export function slashCommandRequiresConnection(command: SlashCommandName): boolean {
  return !CONNECTION_INDEPENDENT_SLASH_COMMANDS.has(command);
}

export function activePanelOperationForSlashCommand(command: SlashCommandName, args: string): ActivePanelOperation | null {
  switch (command) {
    case "goal":
      return args.trim() ? "goal-mutation" : "goal-read";
    case "compact":
      return "compact";
    case "fork":
      return "fork";
    case "rollback":
      return "rollback";
    case "btw":
      return "start-side-chat";
    case "fast":
    case "auto-review":
    case "plan":
      return "thread-settings";
    case "permissions":
    case "model":
    case "reasoning":
      return args ? "thread-settings" : null;
    case "status":
    case "doctor":
    case "tools":
    case "help":
      return null;
    case "clear":
    case "resume":
    case "reconnect":
    case "refer":
    case "web":
    case "archive":
    case "rename":
      return "submit";
    default:
      return command satisfies never;
  }
}

export function activePanelOperationForSlashCommandSuggestion(command: SlashCommandName): ActivePanelOperation | null {
  switch (command) {
    case "goal":
    case "compact":
    case "fork":
    case "rollback":
    case "btw":
    case "fast":
    case "auto-review":
    case "plan":
      return activePanelOperationForSlashCommand(command, "");
    default:
      return null;
  }
}

export function slashCommandDefinition(command: SlashCommandName): SlashCommandDefinition {
  const definition = SLASH_COMMANDS.find((item) => item.command === `/${command}`);
  if (!definition) throw new Error(`Unknown slash command: ${command}`);
  return definition;
}

export function slashCommandSubcommands(command: SlashCommandName): readonly SlashCommandSubcommandDefinition[] {
  const definition = slashCommandDefinition(command);
  return "subcommands" in definition ? definition.subcommands : [];
}

function subcommandSyntax(definition: SlashCommandSubcommandDefinition): string {
  return definition.arguments ? `${definition.subcommand} ${definition.arguments}` : definition.subcommand;
}

export function subcommandUsage(command: string, definition: SlashCommandSubcommandDefinition): string {
  return `${command} ${subcommandSyntax(definition)}`;
}

export function slashCommandUsage(definition: SlashCommandDefinitionShape): string {
  return definition.arguments ? `${definition.command} ${definition.arguments}` : definition.command;
}

export function goalSubcommandDefinition(subcommand: string): GoalSubcommandDefinition | null {
  return GOAL_SUBCOMMANDS.find((item) => item.subcommand === subcommand) ?? null;
}

export function slashCommandHelpSections(): SlashCommandHelpSection[] {
  return Object.entries(SLASH_COMMAND_SURFACE_LABELS)
    .map(([surface, title]) => ({
      title,
      auditFacts: SLASH_COMMANDS.filter((item) => item.surface === surface).flatMap(slashCommandHelpRows),
    }))
    .filter((section) => section.auditFacts.length > 0);
}

function slashCommandHelpRows(command: SlashCommandDefinition): readonly { key: string; value: string }[] {
  if (!("subcommands" in command)) return [{ key: slashCommandUsage(command), value: command.detail }];

  return [
    { key: command.command, value: command.detail },
    ...command.subcommands.map((subcommand) => ({
      key: subcommandUsage(command.command, subcommand),
      value: subcommand.detail,
    })),
  ];
}
