import { vi } from "vitest";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import {
  createGoalCommands as createGoalCommandsImpl,
  type ThreadGoalEffects,
} from "../../../../../src/features/chat/application/threads/goal-commands";

type GoalCommandsHost = Parameters<typeof createGoalCommandsImpl>[0];

export function createGoalCommands(
  host: Omit<GoalCommandsHost, "ensureConnected" | "ensureRestoredThreadLoaded" | "goalQueries" | "startThread" | "addSystemMessage"> &
    Partial<Pick<GoalCommandsHost, "ensureConnected" | "ensureRestoredThreadLoaded" | "goalQueries" | "startThread" | "addSystemMessage">>,
) {
  const context = {
    startThread: vi.fn().mockResolvedValue({ threadId: "thread", revision: 0 }),
    addSystemMessage: vi.fn(),
    ...host,
    ensureConnected: host.ensureConnected ?? (async () => true),
    ensureRestoredThreadLoaded: host.ensureRestoredThreadLoaded ?? (async () => true),
    goalQueries: host.goalQueries ?? { snapshot: () => null },
  };
  return createGoalCommandsImpl(context);
}

export function effectsFixture(overrides: Partial<ThreadGoalEffects> = {}): ThreadGoalEffects {
  return {
    setThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
    clearThreadGoal: vi.fn().mockResolvedValue(completed(undefined)),
    ...overrides,
  };
}

export function completed<T>(value: T): EffectOutcome<T> {
  return { kind: "completed", value };
}
