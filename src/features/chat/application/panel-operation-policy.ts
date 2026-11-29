import { type ChatActiveThreadState, type ChatSessionSnapshot, isSideChatLifetime, newConversationEphemeral } from "./state/model";

/**
 * Operations whose availability derives from the panel's current thread mode.
 *
 * This intentionally excludes connection, turn-busy, and operations aimed at a
 * different listed thread. Those are workflow concerns rather than properties
 * of the active panel thread.
 */
export type ActivePanelOperation =
  | "submit"
  | "start-side-chat"
  | "compact"
  | "fork"
  | "rollback"
  | "thread-settings"
  | "permission-settings"
  | "goal-read"
  | "goal-mutation"
  | "implement-plan";

export type ActivePanelOperationDecision =
  | { readonly kind: "allowed" }
  | { readonly kind: "blocked"; readonly message: string }
  | { readonly kind: "resume-required" };

type ConversationMode = "regular" | "temporary" | "side-chat";

const ALLOWED: ActivePanelOperationDecision = { kind: "allowed" };

export function activePanelOperationDecision(state: ChatSessionSnapshot, operation: ActivePanelOperation): ActivePanelOperationDecision {
  const { panel: details } = state.context;

  if ("threadId" in details) {
    if (details.provenance?.kind === "subagent") return permission(agentRestrictions[operation]);
    if (operation === "thread-settings" || operation === "permission-settings") {
      return { kind: "blocked", message: "Wait for the conversation to load before changing its settings." };
    }
    return operation === "goal-mutation" ? { kind: "resume-required" } : ALLOWED;
  }
  if (state.matches("empty")) {
    return state.matches({ empty: "creating" })
      ? { kind: "blocked", message: "Wait for conversation creation to finish." }
      : conversationModeDecision(newConversationEphemeral(state) ? "temporary" : "regular", operation);
  }
  if ("draft" in details) {
    if (!state.matches({ "fork-draft": "ready" })) return { kind: "blocked", message: "Wait for the current fork operation to finish." };
    if (details.draft.kind === "side-chat") {
      return operation === "compact" ? uncreatedFork("side chat") : permission(sideChatRestrictions[operation]);
    }
    switch (operation) {
      case "submit":
      case "fork":
      case "rollback":
      case "thread-settings":
      case "permission-settings":
      case "implement-plan":
        return ALLOWED;
      default:
        return uncreatedFork("fork");
    }
  }
  if ("thread" in details) {
    const { lifetime, provenance } = details.thread;
    const mode = isSideChatLifetime(lifetime) ? "side-chat" : lifetime?.kind === "ephemeral" ? "temporary" : "regular";
    if (operation === "submit") return threadInputDecision(details.thread);
    if (provenance?.kind === "subagent") {
      if (mode === "side-chat" && operation !== "goal-read") return permission(agentRestrictions[operation]);
      const decision = permission(agentRestrictions[operation]);
      if (decision.kind !== "allowed") return decision;
    }
    return conversationModeDecision(mode, operation);
  }
  throw new Error("Missing panel context");
}

function conversationModeDecision(mode: ConversationMode, operation: ActivePanelOperation): ActivePanelOperationDecision {
  if (mode === "side-chat") return permission(sideChatRestrictions[operation]);
  if (mode === "regular") return ALLOWED;
  switch (operation) {
    case "goal-read":
    case "goal-mutation":
    case "fork":
    case "rollback":
    case "start-side-chat":
      return { kind: "blocked", message: "This action requires a saved conversation. Start a regular chat to use it." };
    default:
      return ALLOWED;
  }
}

function uncreatedFork(kind: "fork" | "side chat"): ActivePanelOperationDecision {
  return { kind: "blocked", message: `Send a message to create this ${kind} before using this action.` };
}

export function threadInputDecision(thread: ChatActiveThreadState): ActivePanelOperationDecision {
  if (thread.canAcceptDirectInput === false) return { kind: "blocked", message: "This thread cannot accept messages." };
  return thread.canAcceptDirectInput === null && thread.provenance?.kind === "subagent" ? permission(agentRestrictions.submit) : ALLOWED;
}

const agentRestrictions: Record<ActivePanelOperation, string | null> = {
  submit: "Messages are unavailable in agent threads. Start a new chat to continue.",
  "goal-mutation": "Goals are read-only in agent threads.",
  "goal-read": null,
  "implement-plan": "Plans cannot be implemented from agent threads.",
  compact: "Agent threads cannot be compacted.",
  fork: null,
  rollback: "Agent threads cannot be rolled back.",
  "start-side-chat": "Side chats cannot be started from agent threads.",
  "thread-settings": "Thread settings are unavailable in agent threads.",
  "permission-settings": "Thread settings are unavailable in agent threads.",
};

const sideChatRestrictions: Partial<Record<ActivePanelOperation, string>> = {
  "goal-mutation": "Goals are unavailable in side chats.",
  "goal-read": "Goals are unavailable in side chats.",
  fork: "Side chats cannot be forked.",
  rollback: "Side chats cannot be rolled back.",
  "start-side-chat": "Side chats cannot be started from another side chat.",
};

function permission(message: string | null | undefined): ActivePanelOperationDecision {
  return message ? { kind: "blocked", message } : ALLOWED;
}
