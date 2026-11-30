import { type ChatActiveThreadState, type ChatSessionSnapshot, emptyPanelEphemeral, isSideChatLifetime } from "./state/model";

export type ActivePanelOperationDecision =
  | { readonly kind: "allowed" }
  | { readonly kind: "blocked"; readonly message: string }
  | { readonly kind: "resume-required" };

const ALLOWED = { kind: "allowed" } as const;
const savedConversation = "This action requires a saved conversation. Start a regular chat to use it.";
const sideChatGoals = "Goals are unavailable in side chats.";

interface OperationRule {
  agent: string | null;
  /** Requires a saved conversation. Side chats have their own explanation. */
  requiresSavedConversation?: string;
  needsCreatedFork?: boolean;
  restored?: ActivePanelOperationDecision;
}

const operations = {
  submit: { agent: "Messages are unavailable in agent threads. Start a new chat to continue." },
  "start-side-chat": {
    agent: "Side chats cannot be started from agent threads.",
    requiresSavedConversation: "Side chats cannot be started from another side chat.",
    needsCreatedFork: true,
  },
  compact: { agent: "Agent threads cannot be compacted.", needsCreatedFork: true },
  fork: { agent: null, requiresSavedConversation: "Side chats cannot be forked." },
  rollback: { agent: "Agent threads cannot be rolled back.", requiresSavedConversation: "Side chats cannot be rolled back." },
  "thread-settings": {
    agent: "Thread settings are unavailable in agent threads.",
    restored: { kind: "blocked", message: "Wait for the conversation to load before changing its settings." },
  },
  "goal-read": { agent: null, requiresSavedConversation: sideChatGoals, needsCreatedFork: true },
  "goal-mutation": {
    agent: "Goals are read-only in agent threads.",
    requiresSavedConversation: sideChatGoals,
    needsCreatedFork: true,
    restored: { kind: "resume-required" },
  },
  "implement-plan": { agent: "Plans cannot be implemented from agent threads." },
} satisfies Record<string, OperationRule>;

export type ActivePanelOperation = keyof typeof operations;

function permission(message?: string | null): ActivePanelOperationDecision {
  return message ? { kind: "blocked", message } : ALLOWED;
}

export function threadInputDecision(thread: ChatActiveThreadState): ActivePanelOperationDecision {
  if (thread.canAcceptDirectInput === false) return permission("This thread cannot accept messages.");
  return thread.canAcceptDirectInput === null && thread.provenance?.kind === "subagent" ? permission(operations.submit.agent) : ALLOWED;
}

export function activePanelOperationDecision(state: ChatSessionSnapshot, operation: ActivePanelOperation): ActivePanelOperationDecision {
  if (state.hasTag("creating-conversation")) return permission("Wait for conversation creation to finish.");
  if (state.hasTag("fork-busy")) return permission("Wait for the current fork operation to finish.");

  const rule: OperationRule = operations[operation];
  const { panel } = state.context;
  if ("threadId" in panel) return panel.provenance?.kind === "subagent" ? permission(rule.agent) : (rule.restored ?? ALLOWED);
  if ("draft" in panel) {
    const sideChat = panel.draft.kind === "side-chat";
    if (sideChat && rule.requiresSavedConversation) return permission(rule.requiresSavedConversation);
    return rule.needsCreatedFork
      ? permission(`Send a message to create this ${sideChat ? "side chat" : "fork"} before using this action.`)
      : ALLOWED;
  }
  if ("thread" in panel) {
    const { thread } = panel;
    if (operation === "submit") return threadInputDecision(thread);
    const sideChat = isSideChatLifetime(thread.lifetime);
    if (thread.provenance?.kind === "subagent") {
      if (rule.agent) return permission(rule.agent);
      if (sideChat && operation === "fork") return ALLOWED;
    }
    if (sideChat) return permission(rule.requiresSavedConversation);
    return rule.requiresSavedConversation && thread.lifetime?.kind === "ephemeral" ? permission(savedConversation) : ALLOWED;
  }
  return rule.requiresSavedConversation && emptyPanelEphemeral(state.context) ? permission(savedConversation) : ALLOWED;
}
