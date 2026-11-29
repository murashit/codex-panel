import type { ChatSessionActor } from "../state/actor";
import type { ActiveThreadIdentitySync } from "./active-thread-identity-sync";
import { canSwitchToThread } from "./thread-switching";

export interface ThreadNavigationCommandsHost {
  sessionActor: ChatSessionActor;
  identity: ActiveThreadIdentitySync;
  closeForThreadSelection: () => void;
  openThreadFromPanel: (threadId: string, originSwitchable: boolean) => Promise<void>;
  addSystemMessage: (text: string) => void;
  focusComposer: () => void;
}

export interface ThreadNavigationCommands {
  startNewThread(options?: { focus?: boolean }): Promise<void>;
  selectThread(threadId: string): Promise<void>;
  selectThreadFromToolbar(threadId: string): Promise<void>;
}

export function createThreadNavigationCommands(host: ThreadNavigationCommandsHost): ThreadNavigationCommands {
  const selectThread = async (threadId: string): Promise<void> => {
    if (!canSwitchToThread(host.sessionActor.getSnapshot(), threadId)) {
      host.addSystemMessage("Finish or interrupt the current turn before switching threads.");
      return;
    }
    host.closeForThreadSelection();
    host.sessionActor.send({ type: "ui.panel-set", panel: null });
    await host.openThreadFromPanel(threadId, true);
  };

  return {
    async startNewThread(options: { focus?: boolean } = {}): Promise<void> {
      const state = host.sessionActor.getSnapshot();
      if (!canSwitchToThread(state, null)) return;

      host.identity.clearActiveThreadIdentity();
      host.sessionActor.send({ type: "ui.panel-set", panel: null });
      host.sessionActor.send({ type: "connection.status-set", statusText: "New chat." });
      if (options.focus !== false) host.focusComposer();
    },
    selectThread,
    async selectThreadFromToolbar(threadId) {
      const originSwitchable = canSwitchToThread(host.sessionActor.getSnapshot(), threadId);
      host.closeForThreadSelection();
      host.sessionActor.send({ type: "ui.panel-set", panel: null });
      await host.openThreadFromPanel(threadId, originSwitchable);
    },
  };
}
