import { vi } from "vitest";
import { runtimeSettingsForSession } from "../../../../src/features/chat/application/runtime/snapshot";
import type { ChatSessionActor } from "../../../../src/features/chat/application/state/actor";
import {
  createThreadStartCommand,
  type ThreadStartCommandHost,
  type ThreadStartEffects,
} from "../../../../src/features/chat/application/threads/thread-start-command";

export function threadStartFixture(
  sessionActor: ChatSessionActor,
  effects: Partial<ThreadStartEffects>,
  overrides: Partial<Omit<ThreadStartCommandHost, "sessionActor" | "effects">> = {},
) {
  return createThreadStartCommand({
    sessionActor,
    effects: { startThread: vi.fn(), forkThread: vi.fn(), forkSideChat: vi.fn(), ...effects },
    withThreadActivation: async (operation) => operation(),
    onThreadActivated: vi.fn(),
    hydrateCreatedFork: vi.fn(),
    recordStartedThread: vi.fn(),
    runtimeSnapshotForState: (state) => runtimeSettingsForSession(state, { runtimeConfigSnapshot: () => null, modelsSnapshot: () => [] }),
    ...overrides,
  });
}
