import type { ChatSessionActor } from "../state/actor";
import { panelThreadId } from "../state/model";

export interface ActiveThreadIdentitySyncHost {
  sessionActor: ChatSessionActor;
  notifyActiveThreadIdentityChanged: () => void;
}

export interface ActiveThreadIdentitySync {
  clearActiveThreadIdentity: () => void;
  applyThreadUnavailable: (threadId: string) => void;
  applyThreadRenameToActiveIdentity: (threadId: string, name: string | null) => void;
}

export function createActiveThreadIdentitySync(host: ActiveThreadIdentitySyncHost): ActiveThreadIdentitySync {
  function clearActiveThreadIdentity(): void {
    host.sessionActor.send({ type: "active-thread.cleared" });
    host.notifyActiveThreadIdentityChanged();
  }
  return {
    clearActiveThreadIdentity,
    applyThreadUnavailable(threadId) {
      const displayed = panelThreadId(host.sessionActor.getSnapshot()) === threadId;
      host.sessionActor.send({ type: "thread.unavailable", threadId });
      if (displayed) host.notifyActiveThreadIdentityChanged();
    },
    applyThreadRenameToActiveIdentity(threadId, name) {
      const rename = { type: "panel.thread-renamed", threadId, name } as const;
      if (!host.sessionActor.getSnapshot().can(rename)) return;
      host.sessionActor.send(rename);
      host.notifyActiveThreadIdentityChanged();
    },
  };
}
