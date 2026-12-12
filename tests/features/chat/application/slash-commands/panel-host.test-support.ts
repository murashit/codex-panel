import { onTestFinished, vi } from "vitest";
import type { Thread } from "../../../../../src/domain/threads/model";
import type { ComposerInputSnapshot } from "../../../../../src/features/chat/application/composer/input-snapshot";
import type { SlashCommandName } from "../../../../../src/features/chat/application/slash-commands/catalog";
import { executePanelSlashCommand, type PanelSlashCommandHost } from "../../../../../src/features/chat/application/slash-commands/execute";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { resumedThreadFixture } from "../../support/activation-event";
import { slashRuntimeSettingsFixture, slashSubmissionFixture } from "../../support/slash-command-ports";

export function panelSlashHost(sessionActor: ChatSessionActor, overrides: Partial<PanelSlashCommandHost> = {}): PanelSlashCommandHost {
  return {
    sessionActor,
    listedThreads: () => [],
    openSideChat: vi.fn().mockResolvedValue(undefined),
    referThread: vi.fn(),
    readWebUrl: vi.fn(),
    startNewThread: vi.fn(),
    resumeThread: vi.fn(),
    threadCommands: {
      forkThread: vi.fn().mockResolvedValue(undefined),
      rollbackThread: vi.fn().mockResolvedValue(undefined),
      compactThread: vi.fn().mockResolvedValue(undefined),
      archiveThread: vi.fn().mockResolvedValue(undefined),
      renameThread: vi.fn().mockResolvedValue(undefined),
    },
    reconnect: vi.fn(),
    runtimeSettings: slashRuntimeSettingsFixture(),
    goals: {
      activeGoal: vi.fn(() => null),
      setObjective: vi.fn().mockResolvedValue(true),
      setStatus: vi.fn().mockResolvedValue(true),
      clear: vi.fn().mockResolvedValue(true),
    },
    addSystemMessage: vi.fn(),
    addStructuredSystemMessage: vi.fn(),
    statusDetails: () => [],
    permissionDetails: () => [],
    connectionDiagnosticDetails: () => [],
    toolInventoryDetails: vi.fn(() => []),
    modelStatusDetails: () => [],
    effortStatusDetails: () => [],
    ...overrides,
  };
}

export function slashCommandFixture({
  activeThread = panelThreadFixture({ id: "thread-1", name: "Current" }),
  listedThreads = activeThread ? [activeThread] : [],
  inputSnapshot,
}: {
  activeThread?: Thread | null;
  listedThreads?: readonly Thread[];
  inputSnapshot?: ComposerInputSnapshot;
} = {}) {
  const actor = createChatSessionActor();
  onTestFinished(() => {
    actor.stop();
  });
  if (activeThread) actor.send(resumedThreadFixture(activeThread));
  const host = panelSlashHost(actor, { listedThreads: () => listedThreads });
  const submission = slashSubmissionFixture(inputSnapshot);
  return Object.assign(host, {
    submission,
    execute: (command: SlashCommandName, args = "") => executePanelSlashCommand(host, { command, args }, submission),
  });
}
