import { Component } from "obsidian";
import { onTestFinished, vi } from "vitest";
import type { AppServerClient } from "../../../../../src/app-server/connection/client";
import type { ConnectionManagerHandlers } from "../../../../../src/app-server/connection/connection-manager";
import { AppServerContextConnection } from "../../../../../src/app-server/connection/context-connection";
import type { ServerNotification } from "../../../../../src/app-server/connection/rpc-messages";
import type { ServerInitialization } from "../../../../../src/domain/runtime/metadata";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ChatPanelEnvironment, CodexChatHost } from "../../../../../src/features/chat/host/contracts";
import { createChatPanelSessionRuntime } from "../../../../../src/features/chat/host/session/runtime";
import { createChatThreadStreamScrollBinding } from "../../../../../src/features/chat/host/thread-stream/scroll-binding";
import { type CodexPanelSettings, DEFAULT_SETTINGS } from "../../../../../src/settings/preferences";
import { DeferredTask } from "../../../../../src/shared/async/deferred-task";
import { createKeyedOperationCoordinator } from "../../../../../src/shared/async/keyed-operation-coordinator";
import { chatMetadataCacheFixture, chatVaultFixture, chatWorkspaceFixture } from "../../../../support/chat-obsidian";
import { noThreadActivity, threadMutationCommandsMock } from "../../../../support/thread-mutations";
import {
  appServerQueriesFixture,
  chatThreadCatalogFixture,
  disconnectedChatLeaseFixture,
  threadGoalQueriesFixture,
  threadTitlePortFixture,
  toolInventoryQueriesFixture,
} from "../../support/host-contracts";

export function sessionRuntimeFixture(options: { environment?: PartialChatPanelEnvironment; getClosing?: () => boolean } = {}) {
  const sessionActor = createChatSessionActor();
  const appServerWarmup = new DeferredTask(() => window, 0);
  const threadStreamScrollBinding = createChatThreadStreamScrollBinding();
  const environment = chatPanelEnvironmentFixture(options.environment);
  const runtime = createChatPanelSessionRuntime({
    environment,
    sessionActor,
    appServerWarmup,
    threadStreamScrollBinding,
    getClosing: options.getClosing ?? (() => false),
    applyForkDraft: vi.fn().mockResolvedValue(undefined),
    cancelForkDraft: vi.fn(),
  });
  return { runtime, sessionActor, appServerWarmup, threadStreamScrollBinding };
}

interface PartialChatPanelEnvironment {
  obsidian?: Partial<ChatPanelEnvironment["obsidian"]>;
  plugin?: Partial<Omit<CodexChatHost, "workspace" | "threadCatalog" | "appServerQueries">> & {
    workspace?: Partial<CodexChatHost["workspace"]>;
    threadCatalog?: Partial<CodexChatHost["threadCatalog"]>;
    appServerQueries?: Partial<CodexChatHost["appServerQueries"]>;
  };
  view?: Partial<ChatPanelEnvironment["view"]>;
}

function chatPanelEnvironmentFixture(overrides: PartialChatPanelEnvironment = {}): ChatPanelEnvironment {
  const { workspace, threadCatalog, appServerQueries, ...plugin } = overrides.plugin ?? {};
  const settingsSource: CodexPanelSettings = {
    ...DEFAULT_SETTINGS,
    codexPath: "codex",
    sendShortcut: "enter",
  };
  const panelRoot = document.body.createDiv();
  const owner = new Component();
  owner.load();
  onTestFinished(() => {
    owner.unload();
    panelRoot.remove();
  });
  return {
    obsidian: {
      app: {
        workspace: chatWorkspaceFixture(),
        vault: chatVaultFixture(),
        metadataCache: chatMetadataCacheFixture(),
      } as never,
      owner,
      viewId: "codex-test-view",
      registerEvent: vi.fn(),
      registerPointerDown: vi.fn(),
      requestWorkspaceLayoutSave: vi.fn(),
      isForeground: vi.fn(() => true),
      ...overrides.obsidian,
    },
    plugin: {
      appServerConnection: contextConnectionFixture(),
      appServerContext: { codexPath: "codex", vaultPath: "/vault" },
      threadTitlePort: threadTitlePortFixture(),
      threadAutoTitleWork: { submit: vi.fn() },
      settings: () => settingsSource,
      workspace: {
        returnFromForkDraft: vi.fn().mockResolvedValue(true),
        openForkDraft: vi.fn(),
        openThreadInNewView: vi.fn().mockResolvedValue(undefined),
        openThreadInAvailableView: vi.fn().mockResolvedValue(undefined),
        notifyPanelActivityChanged: vi.fn(),
        openThreadFromPanel: vi.fn().mockResolvedValue(undefined),
        ...workspace,
      },
      appServerQueries: appServerQueriesFixture(appServerQueries),
      toolInventoryQueries: toolInventoryQueriesFixture(),
      threadGoalQueries: threadGoalQueriesFixture(),
      threadCatalog: chatThreadCatalogFixture(threadCatalog),
      threadActivity: noThreadActivity,
      threadMutations: threadMutationCommandsMock(),
      runtimeSettingsCommitQueue: createKeyedOperationCoordinator(),
      ...plugin,
    },
    view: {
      panelRoot: () => panelRoot,
      reveal: vi.fn(),
      viewWindow: () => window,
      refreshTabHeader: vi.fn(),
      ...overrides.view,
    },
  };
}

export function contextConnectionFixture(): CodexChatHost["appServerConnection"] {
  return {
    createLease: disconnectedChatLeaseFixture,
    withClient: vi.fn().mockRejectedValue(new Error("No app-server client connected.")),
  };
}

export function contextConnectionHarness(
  options: {
    currentClient?: () => AppServerClient | null;
    request?: ReturnType<typeof vi.fn>;
    initialization?: Promise<ServerInitialization>;
  } = {},
) {
  const client = { request: options.request ?? vi.fn().mockResolvedValue({}) } as unknown as AppServerClient;
  let handlers: ConnectionManagerHandlers | null = null;
  const connect = vi.fn((next: ConnectionManagerHandlers) => {
    handlers = next;
    return options.initialization ?? Promise.resolve(serverInitializationFixture());
  });
  const connection = new AppServerContextConnection(
    { codexPath: "codex", cwd: "/vault" },
    {} as never,
    { onNotification: () => false, onSubscriptionError: vi.fn(), onExit: vi.fn() },
    {
      connect,
      currentClient: options.currentClient ?? (() => client),
      disconnect: () => {
        handlers = null;
      },
    },
  );
  return {
    connection,
    connect,
    notify(notification: ServerNotification) {
      if (!handlers) throw new Error("Expected connected app-server handlers.");
      handlers.onNotification(notification);
    },
  };
}

export function serverInitializationFixture(): ServerInitialization {
  return {
    codexHome: "/tmp/codex",
    platformFamily: "unix",
    platformOs: "macos",
    userAgent: "codex-test",
  };
}
