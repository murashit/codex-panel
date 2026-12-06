import { onTestFinished, vi } from "vitest";
import type { AppServerClient } from "../../../../../src/app-server/connection/client";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { createSessionThreadReadState } from "../../../../../src/features/chat/host/session/thread-read-state";
import { sessionFixture } from "../../support/state";

export function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

export function receipt(revision: string, unread = true) {
  return { revision, firstUnread: unread ? { type: "turn" as const, turnId: "turn" } : null };
}

export async function fixture() {
  const sessionActor = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
  const request = vi.fn().mockResolvedValue({ readState: null });
  const client = { request } as unknown as AppServerClient;
  let currentClient: AppServerClient | null = client;
  let foreground = false;
  const owner = createSessionThreadReadState({ sessionActor, currentClient: () => currentClient, isForeground: () => foreground });
  onTestFinished(owner.dispose);
  await flush();
  return {
    sessionActor,
    request,
    client,
    owner,
    setForeground: () => {
      foreground = true;
      owner.activate();
    },
    setClient: (next: AppServerClient | null) => {
      currentClient = next;
      sessionActor.send({ type: "connection.status-set", statusText: next ? "connected" : "disconnected" });
    },
    notify: (revision: string, unread = true) => owner.receive({ threadId: "thread", readState: receipt(revision, unread) }),
  };
}
