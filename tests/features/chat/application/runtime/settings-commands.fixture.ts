import { vi } from "vitest";
import type { ModelMetadata } from "../../../../../src/domain/runtime/catalog";
import {
  type ChatRuntimeSettingsCommands,
  createChatRuntimeSettingsCommands,
  type RuntimeSettingsPort,
} from "../../../../../src/features/chat/application/runtime/settings-commands";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import type { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ChatSessionSnapshot } from "../../../../../src/features/chat/application/state/model";
import { modelMetadataFixture } from "../../../../support/model-metadata";
import { runtimeConfigFixture } from "../../../../support/runtime-config";

export function runtimeCommandsFixture(
  store: ReturnType<typeof createChatSessionActor>,
  port: RuntimeSettingsPort,
  messages: string[],
  shared: RuntimeSnapshotFixtureShared = {},
  notifications: readonly Partial<ChatSessionSnapshot["context"]["runtime"]["active"]>[] = [],
): ChatRuntimeSettingsCommands {
  let notificationIndex = 0;
  return createChatRuntimeSettingsCommands({
    sessionActor: store,
    runtimeSettingsPort: {
      updateThreadSettings: async (threadId, update) => {
        const notification = notifications[notificationIndex++];
        const accepted = await port.updateThreadSettings(threadId, update);
        if (accepted.kind === "accepted" && notification) applySettingsNotification(store, notification);
        return accepted;
      },
    },
    runtimeSnapshotForState: (state) => runtimeSnapshotFixture(state, shared),
    collaborationModeLabel: () => "Plan",
    addSystemMessage: (text) => messages.push(text),
  });
}

export function settingsPortFixture(overrides: Partial<RuntimeSettingsPort> = {}): RuntimeSettingsPort {
  return {
    updateThreadSettings: vi.fn().mockResolvedValue({ kind: "accepted" }),
    ...overrides,
  };
}

interface RuntimeSnapshotFixtureShared {
  runtimeConfig?: ReturnType<typeof runtimeConfigFixture>;
  availableModels?: readonly ModelMetadata[];
}

function runtimeSnapshotFixture(state: ChatSessionSnapshot, shared: RuntimeSnapshotFixtureShared = {}) {
  return runtimeSettingsForSession(state, {
    runtimeConfigSnapshot: () => shared.runtimeConfig ?? runtimeConfigFixture({ model: "gpt-5.5" }),
    modelsSnapshot: () => shared.availableModels ?? [modelFixture("gpt-5.5", "fast")],
  });
}

export function modelFixture(model: string, fastTierId: string, efforts: readonly string[] = ["low", "medium", "high"]): ModelMetadata {
  return modelMetadataFixture(model, {
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: "" })),
    defaultReasoningEffort: "medium",
    serviceTiers: [{ id: fastTierId, name: "Fast" }],
  });
}

export function applySettingsNotification(
  store: ReturnType<typeof createChatSessionActor>,
  patch: Partial<ChatSessionSnapshot["context"]["runtime"]["active"]>,
): void {
  const active = { ...store.getSnapshot().context.runtime.active, ...patch };
  store.send({ type: "active-thread.settings-applied", ...active, collaborationMode: active.collaborationMode ?? "default" });
}
