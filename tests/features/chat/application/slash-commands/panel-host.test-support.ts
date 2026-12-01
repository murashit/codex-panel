import { vi } from "vitest";
import type { PanelSlashCommandHost } from "../../../../../src/features/chat/application/slash-commands/execute";
import type { ChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { slashGoalsFixture, slashRuntimeSettingsFixture, slashThreadCommandsFixture } from "../../support/slash-command-ports";

export function panelSlashHost(sessionActor: ChatSessionActor, overrides: Partial<PanelSlashCommandHost> = {}): PanelSlashCommandHost {
  return {
    sessionActor,
    listedThreads: () => [],
    connectionAvailable: () => true,
    referThread: vi.fn(),
    readWebUrl: vi.fn(),
    startNewThread: vi.fn(),
    resumeThread: vi.fn(),
    threadCommands: slashThreadCommandsFixture(),
    reconnect: vi.fn(),
    runtimeSettings: slashRuntimeSettingsFixture(),
    goals: slashGoalsFixture(),
    addSystemMessage: vi.fn(),
    addStructuredSystemMessage: vi.fn(),
    statusDetails: () => [],
    permissionDetails: () => [],
    connectionDiagnosticDetails: () => [],
    toolInventoryDetails: () => [],
    modelStatusDetails: () => [],
    effortStatusDetails: () => [],
    ...overrides,
  };
}
