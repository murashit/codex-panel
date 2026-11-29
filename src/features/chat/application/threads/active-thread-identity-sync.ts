import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, awaitingResumeThreadState } from "../state/model";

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
  return {
    clearActiveThreadIdentity: () => {
      clearActiveThreadIdentity(host);
    },
    applyThreadUnavailableToActiveIdentity: (threadId) => {
      applyThreadUnavailableToActiveIdentity(host, threadId);
    },
    applyThreadRenameToActiveIdentity: (threadId, name) => {
      applyThreadRenameToActiveIdentity(host, threadId, name);
    },
  };
}

function clearActiveThreadIdentity(host: ActiveThreadIdentitySyncHost): void {
  host.invalidateThreadWork();
  host.sessionActor.send({ type: "active-thread.cleared" });
  host.resetThreadTurnPresence(false);
  host.notifyActiveThreadIdentityChanged();
}

function applyThreadUnavailableToActiveIdentity(host: ActiveThreadIdentitySyncHost, threadId: string): void {
  const state = host.sessionActor.getSnapshot();
  if (activeThreadId(state) !== threadId && awaitingResumeThreadState(state)?.threadId !== threadId) {
    return;
  }
  clearActiveThreadIdentity(host);
}

function applyThreadRenameToActiveIdentity(host: ActiveThreadIdentitySyncHost, threadId: string, name: string | null): void {
  const state = host.sessionActor.getSnapshot();
  const restoredThreadChanged = awaitingResumeThreadState(state)?.threadId === threadId;
  const activeThreadChanged = activeThreadId(state) === threadId;
  if (!restoredThreadChanged && !activeThreadChanged) return;
  if (activeThreadChanged) host.sessionActor.send({ type: "active-thread.renamed", threadId, name });
  if (restoredThreadChanged) host.sessionActor.send({ type: "panel.restored-thread-renamed", threadId, name });
  host.notifyActiveThreadIdentityChanged();
}
