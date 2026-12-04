import { vi } from "vitest";
import type { Thread } from "../../../../src/domain/threads/model";
import { createChatSessionActor } from "../../../../src/features/chat/application/state/actor";
import {
  ThreadActivation,
  type ThreadActivationHost,
  type ThreadResumeEffects,
  type ThreadResumeSnapshot,
} from "../../../../src/features/chat/application/threads/activation";
import { HistoryController, type ThreadHistorySource } from "../../../../src/features/chat/application/threads/history-controller";
import { createSystemItem } from "../../../../src/features/chat/domain/thread-stream/factories/system-items";
import { panelThreadFixture } from "../../../support/panel-thread";
import { threadActivationFixture } from "../../../support/thread-activation";

export function resumeSnapshot(threadId: string, overrides: Partial<ThreadResumeSnapshot> = {}): ThreadResumeSnapshot {
  return {
    activation: threadActivationFixture(panelThreadFixture({ id: threadId }), { model: "gpt-test", approvalsReviewer: "user" }),
    rolloutPath: null,
    initialHistoryPage: null,
    ...overrides,
  };
}

export function createThreadActivationFixture({
  response,
  ...overrides
}: Partial<Omit<ThreadActivationHost, "history">> & { response?: ThreadResumeSnapshot | null } = {}) {
  const sessionActor = overrides.sessionActor ?? createChatSessionActor();
  const resumeThread = vi.fn<ThreadResumeEffects["resumeThread"]>(async (threadId, adopt) => {
    if (response !== null) adopt(response ?? resumeSnapshot(threadId));
  });
  const readHistoryPage = vi.fn<ThreadHistorySource["readHistoryPage"]>().mockResolvedValue({ turns: [], nextCursor: null });
  const addSystemMessage = vi.fn((text: string) => {
    sessionActor.send({
      type: "thread-stream.system-item-added",
      item: createSystemItem(`system-${addSystemMessage.mock.calls.length}`, text),
    });
  });
  const showLatestPageAtBottom = vi.fn();
  const history = new HistoryController({
    sessionActor,
    source: { readHistoryPage },
    addSystemMessage: overrides.addSystemMessage ?? addSystemMessage,
    showLatestPageAtBottom,
  });
  const recordResumedThread = vi.fn<(thread: Thread) => boolean>(() => true);
  const host: ThreadActivationHost = {
    sessionActor,
    history,
    closing: () => false,
    withThreadActivation: async (_threadId, operation) => operation(recordResumedThread),
    notifyActiveThreadIdentityChanged: vi.fn(),
    addSystemMessage,
    effects: { resumeThread },
    ensureConnected: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  return {
    commands: new ThreadActivation(host),
    host,
    recordResumedThread,
    sessionActor,
    resumeThread,
    readHistoryPage,
    showLatestPageAtBottom,
  };
}
