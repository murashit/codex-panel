import type { ReasoningEffort } from "../../../../domain/runtime/catalog";
import { normalizeReasoningEffort } from "../../../../domain/runtime/catalog";
import { modelOverrideMessage, permissionProfileOverrideMessage, reasoningEffortOverrideMessage } from "../../domain/runtime/labels";
import { slashCommandDefinition, slashCommandHelpSections, slashCommandUsage } from "./catalog";
import type { SlashCommandExecutionContext, SlashCommandHandler } from "./execution-contracts";

const DEFAULT_RUNTIME_SETTING_ALIASES = new Set(["default", "reset", "clear", "off"]);

type RuntimeSlashCommandContext = Pick<
  SlashCommandExecutionContext,
  | "runtimeSettings"
  | "addSystemMessage"
  | "addStructuredSystemMessage"
  | "statusDetails"
  | "permissionDetails"
  | "connectionDiagnosticDetails"
  | "toolInventoryDetails"
  | "modelStatusDetails"
  | "effortStatusDetails"
>;

export const runtimeSlashCommands = {
  async fast(context) {
    await context.runtimeSettings.toggleFastMode();
    return { kind: "consumed" };
  },
  async "auto-review"(context) {
    await context.runtimeSettings.toggleAutoReview();
    return { kind: "consumed" };
  },
  async plan(context, args) {
    await context.runtimeSettings.toggleCollaborationMode();
    return args ? { kind: "send-text", text: args } : { kind: "consumed" };
  },
  status(context) {
    context.addStructuredSystemMessage("Thread status", context.statusDetails());
    return { kind: "consumed" };
  },
  async permissions(context, args) {
    const requested = parsePermissionProfileOverride(args);
    if (requested === undefined) {
      context.addStructuredSystemMessage("Permissions & Approvals", context.permissionDetails());
      return { kind: "consumed" };
    }
    if (await applyPermissionProfileOverride(context, requested)) context.addSystemMessage(permissionProfileOverrideMessage(requested));
    return { kind: "consumed" };
  },
  doctor(context) {
    context.addStructuredSystemMessage("Connection diagnostics", context.connectionDiagnosticDetails());
    return { kind: "consumed" };
  },
  async tools(context) {
    context.addStructuredSystemMessage("Codex capabilities", await context.toolInventoryDetails());
    return { kind: "consumed" };
  },
  async model(context, args) {
    const requested = parseModelOverride(args);
    if (requested === undefined) {
      context.addStructuredSystemMessage("Model settings", context.modelStatusDetails());
      return { kind: "consumed" };
    }
    if (await applyModelOverride(context, requested)) context.addSystemMessage(modelOverrideMessage(requested));
    return { kind: "consumed" };
  },
  async reasoning(context, args) {
    const requested = parseReasoningEffortOverride(args);
    if (requested === undefined) {
      if (args) {
        context.addSystemMessage(`Unsupported reasoning level: ${args}. Usage: ${slashCommandUsage(slashCommandDefinition("reasoning"))}`);
        return { kind: "consumed" };
      }
      context.addStructuredSystemMessage("Reasoning effort", context.effortStatusDetails());
      return { kind: "consumed" };
    }
    if (await applyReasoningEffortOverride(context, requested)) context.addSystemMessage(reasoningEffortOverrideMessage(requested));
    return { kind: "consumed" };
  },
  help(context) {
    context.addStructuredSystemMessage("Available slash commands", slashCommandHelpSections());
    return { kind: "consumed" };
  },
} satisfies Record<string, SlashCommandHandler<RuntimeSlashCommandContext>>;

function applyModelOverride(context: RuntimeSlashCommandContext, requested: string | null) {
  return requested === null ? context.runtimeSettings.resetModelToConfig() : context.runtimeSettings.requestModel(requested);
}

function applyPermissionProfileOverride(context: RuntimeSlashCommandContext, requested: string | null) {
  return requested === null
    ? context.runtimeSettings.resetPermissionProfileToConfig()
    : context.runtimeSettings.requestPermissionProfile(requested);
}

function applyReasoningEffortOverride(context: RuntimeSlashCommandContext, requested: ReasoningEffort | null) {
  return requested === null
    ? context.runtimeSettings.resetReasoningEffortToConfig()
    : context.runtimeSettings.requestReasoningEffort(requested);
}

function parseModelOverride(args: string): string | null | undefined {
  const model = args.trim();
  if (!model) return undefined;
  return DEFAULT_RUNTIME_SETTING_ALIASES.has(model.toLowerCase()) ? null : model;
}

function parsePermissionProfileOverride(args: string): string | null | undefined {
  const profile = args.trim();
  if (!profile) return undefined;
  return profile.toLowerCase() === "default" ? null : profile;
}

function parseReasoningEffortOverride(args: string): ReasoningEffort | null | undefined {
  const effort = args.trim();
  if (!effort) return undefined;
  if (DEFAULT_RUNTIME_SETTING_ALIASES.has(effort.toLowerCase())) return null;
  return normalizeReasoningEffort(effort) ?? undefined;
}
