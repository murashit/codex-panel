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
  const openThread = async (threadId: string, allowAnotherPanel: boolean): Promise<void> => {
    const originSwitchable = canSwitchToThread(host.sessionActor.getSnapshot(), threadId);
    if (!originSwitchable && !allowAnotherPanel) {
      host.addSystemMessage("Finish or interrupt the current turn before switching threads.");
      return;
    }
    host.closeForThreadSelection();
    host.sessionActor.send({ type: "ui.panel-set", panel: null });
    await host.openThreadFromPanel(threadId, originSwitchable);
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
    selectThread: (threadId) => openThread(threadId, false),
    selectThreadFromToolbar: (threadId) => openThread(threadId, true),
  };
}
