import type { ChatSessionActor } from "../state/actor";
import { panelThreadId } from "../state/model";

export interface ActiveThreadIdentitySyncHost {
  sessionActor: ChatSessionActor;
  invalidateThreadWork: () => void;
  resetThreadTurnPresence: (hadTurns: boolean) => void;
  notifyActiveThreadIdentityChanged: () => void;
}

export interface ActiveThreadIdentitySync {
  clearActiveThreadIdentity: () => void;
  applyThreadUnavailableToActiveIdentity: (threadId: string) => void;
  applyThreadRenameToActiveIdentity: (threadId: string, name: string | null) => void;
}

export function createActiveThreadIdentitySync(host: ActiveThreadIdentitySyncHost): ActiveThreadIdentitySync {
  function clearActiveThreadIdentity(): void {
    host.invalidateThreadWork();
    host.sessionActor.send({ type: "active-thread.cleared" });
    host.resetThreadTurnPresence(false);
    host.notifyActiveThreadIdentityChanged();
  }
  return {
    clearActiveThreadIdentity,
    applyThreadUnavailableToActiveIdentity(threadId) {
      if (panelThreadId(host.sessionActor.getSnapshot()) === threadId) clearActiveThreadIdentity();
    },
    applyThreadRenameToActiveIdentity(threadId, name) {
      const rename = { type: "panel.thread-renamed", threadId, name } as const;
      if (!host.sessionActor.getSnapshot().can(rename)) return;
      host.sessionActor.send(rename);
      host.notifyActiveThreadIdentityChanged();
    },
  };
}
