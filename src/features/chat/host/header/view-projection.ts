import { shortThreadId, type Thread } from "../../../../domain/threads/model";
import { threadMeaningfulTitle } from "../../../../domain/threads/title";
import {
  activeThreadState,
  awaitingResumeThreadState,
  type ChatSessionSnapshot,
  isSideChatLifetime,
  newConversationEphemeral,
  panelThreadId,
} from "../../application/state/model";

export function panelThreadTitle(state: ChatSessionSnapshot, threads: readonly Thread[]): string | null {
  const id = panelThreadId(state);
  const thread = threads.find((row) => row.id === id) ?? activeThreadState(state);
  return thread ? threadMeaningfulTitle(thread) : (awaitingResumeThreadState(state)?.fallbackTitle ?? null);
}

export function conversationIdentity(state: ChatSessionSnapshot, threads: readonly Thread[]): { title: string; ephemeral: boolean | null } {
  const panel = state.context.panel;
  if (state.matches({ display: "empty" })) return { title: "New chat", ephemeral: newConversationEphemeral(state) };
  if (panel.draft) {
    return {
      title: panel.draft.kind === "side-chat" ? sideChatTitle(panel.draft.sourceThreadTitle) : "Fork draft",
      ephemeral: panel.draft.kind === "side-chat",
    };
  }
  if (panel.thread && isSideChatLifetime(panel.thread.lifetime)) {
    return { title: sideChatTitle(panel.thread.lifetime.sourceThreadTitle), ephemeral: true };
  }
  if (!panel.thread && panel.threadId === undefined) throw new Error("Missing thread identity");
  const id = panel.thread ? panel.thread.id : panel.threadId;
  const title = panelThreadTitle(state, threads);
  return {
    title: title || `Untitled thread · ${shortThreadId(id)}`,
    ephemeral: panel.thread ? panel.thread.lifetime.kind === "ephemeral" : null,
  };
}

function sideChatTitle(source: string | null): string {
  return source ? `Side chat — ${source}` : "Side chat";
}
