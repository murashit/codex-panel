import { type App, type Component, displayTooltip } from "obsidian";
import { copyTextWithNotice } from "../../../../shared/obsidian/clipboard.obsidian";
import type { ChatSessionActor } from "../../application/state/actor";
import { renderStreamMarkdown, ThreadStreamMarkdownRenderer } from "./markdown-renderer.obsidian";
import type { PendingRequestActions } from "./pending-request-actions";
import type { ChatThreadStreamActions, ChatThreadStreamDependencies } from "./view-projection";

interface ChatThreadStreamDependencyOptions {
  panelId: string;
  app: App;
  owner: Component;
  sessionActor: ChatSessionActor;
  vaultPath: string;
  loadOlderTurns: () => void;
  actions: ChatThreadStreamActions;
  requests: PendingRequestActions;
}

export function createChatThreadStreamDependencies(options: ChatThreadStreamDependencyOptions): ChatThreadStreamDependencies {
  const obsidianMarkdownRenderer = new ThreadStreamMarkdownRenderer({
    app: options.app,
    owner: options.owner,
    vaultPath: options.vaultPath,
    openThread: options.actions.openThreadInAvailableView,
  });

  return {
    panelId: options.panelId,
    vaultPath: options.vaultPath,
    setDisclosureOpen: (bucket, id, open) => {
      options.sessionActor.send({ type: "ui.disclosure-set", bucket, id, open });
    },
    setForkMenuItem: (itemId) => {
      options.sessionActor.send({ type: "ui.thread-stream-fork-menu-set", itemId });
    },
    loadOlderTurns: options.loadOlderTurns,
    showTooltip: (target, text) => {
      displayTooltip(target, text, { placement: "right" });
    },
    renderObsidianMarkdown: (element, text) => obsidianMarkdownRenderer.renderObsidianMarkdown(element, text),
    renderStreamMarkdown,
    copyDialogueText: (text) => {
      void copyTextWithNotice(text, "Copied message.", "Could not copy message.");
    },
    actions: options.actions,
    requests: options.requests,
  };
}
