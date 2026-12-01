// @vitest-environment jsdom

import { FileSystemAdapter } from "obsidian";
import { vi } from "vitest";
import { VIEW_TYPE_CODEX_PANEL, VIEW_TYPE_CODEX_THREADS, VIEW_TYPE_CODEX_TURN_DIFF } from "../../src/constants";
import type { ChatViewRuntimeOwner, CodexChatHost } from "../../src/features/chat/host/contracts";
import type { CodexChatView } from "../../src/features/chat/host/view.obsidian";
import type CodexPanelPlugin from "../../src/main";
import { type CodexPanelSettings, DEFAULT_SETTINGS } from "../../src/settings/preferences";
import { createKeyedOperationCoordinator } from "../../src/shared/async/keyed-operation-coordinator";
import {
  appServerQueriesFixture,
  disconnectedChatLeaseFixture,
  threadCatalogPublicationFixture,
  threadGoalQueriesFixture,
  threadTitlePortFixture,
  toolInventoryQueriesFixture,
  workspacePanelsFixture,
} from "../features/chat/support/host-contracts";
import { chatMetadataCacheFixture, chatVaultFixture, chatWorkspaceFixture } from "./chat-obsidian";
import { noThreadActivity, threadMutationCommandsMock } from "./thread-mutations";

const { default: CodexPanelPluginClass } = await import("../../src/main");

export async function pluginWithLeaves(
  leaves: TestLeaf[],
  options: { threadsLeaves?: TestLeaf[]; turnDiffLeaves?: TestLeaf[] } = {},
): Promise<CodexPanelPlugin> {
  const adapter = new FileSystemAdapter();
  vi.spyOn(adapter, "getBasePath").mockReturnValue("/vault");
  const plugin = new CodexPanelPluginClass(
    {
      vault: { adapter },
      workspace: {
        ...chatWorkspaceFixture(),
        getLeavesOfType: vi.fn((type: string) => {
          if (type === VIEW_TYPE_CODEX_PANEL) return leaves;
          if (type === VIEW_TYPE_CODEX_THREADS) return options.threadsLeaves ?? [];
          if (type === VIEW_TYPE_CODEX_TURN_DIFF) return options.turnDiffLeaves ?? [];
          return [];
        }),
        revealLeaf: vi.fn().mockResolvedValue(undefined),
        getRightLeaf: vi.fn(() => null),
        createLeafInParent: vi.fn(() => null),
        getMostRecentLeaf: vi.fn(() => null),
        ensureSideLeaf: vi.fn(() => Promise.reject(new Error("Unexpected ensureSideLeaf call."))),
        onLayoutReady: vi.fn((callback: () => void) => callback()),
        activeLeaf: null,
        rightSplit: {},
      },
    } as never,
    {} as never,
  );
  plugin.runtime.initialize();
  return plugin;
}

export async function publishCodexPath(plugin: CodexPanelPlugin, codexPath: string): Promise<void> {
  await plugin.runtime.settingTabHost().publishSettings({ ...plugin.preferences.peek(), codexPath });
}

export interface TestLeaf {
  view: unknown;
  getViewState: ReturnType<typeof vi.fn<() => { type: string; state: Record<string, unknown> }>>;
  getRoot: ReturnType<typeof vi.fn>;
  parent: object;
  setViewState: ReturnType<typeof vi.fn>;
  loadIfDeferred: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
}

export function leaf(options: { state?: Record<string, unknown> } = {}): TestLeaf {
  return {
    view: null,
    getViewState: vi.fn(() => ({ type: VIEW_TYPE_CODEX_PANEL, state: options.state ?? {} })),
    getRoot: vi.fn(() => ({})),
    parent: {},
    setViewState: vi.fn().mockResolvedValue(undefined),
    loadIfDeferred: vi.fn().mockResolvedValue(undefined),
    detach: vi.fn(),
  };
}

export function chatView(
  CodexChatViewCtor: typeof CodexChatView,
  leaf: TestLeaf,
  runtimeOwner: ChatViewRuntimeOwner = { attachChatView: (view) => view.attachRuntime(chatHostFixture()) },
): CodexChatView {
  const containerEl = document.createElement("div");
  containerEl.createDiv();
  containerEl.createDiv();
  const view = new CodexChatViewCtor(
    {
      ...leaf,
      app: {
        workspace: {
          ...chatWorkspaceFixture(),
          requestSaveLayout: vi.fn(),
        },
        vault: chatVaultFixture(),
        metadataCache: chatMetadataCacheFixture(),
      },
      containerEl,
    } as never,
    runtimeOwner,
  );
  const workspace = view.app.workspace as unknown as {
    getActiveViewOfType: ReturnType<typeof vi.fn>;
  };
  workspace.getActiveViewOfType.mockReturnValue(view);
  return view;
}

function chatHostFixture(): CodexChatHost {
  const settings: CodexPanelSettings = { ...DEFAULT_SETTINGS, codexPath: "codex", sendShortcut: "enter" };
  return {
    appServerConnection: {
      createLease: disconnectedChatLeaseFixture,
      withClient: vi.fn().mockRejectedValue(new Error("No app-server client connected.")),
    },
    appServerContext: { codexPath: settings.codexPath, vaultPath: "/vault" },
    threadActivity: noThreadActivity,
    threadMutations: threadMutationCommandsMock(),
    threadTitlePort: threadTitlePortFixture(),
    threadAutoTitleWork: { submit: vi.fn() },
    runtimeSettingsCommitQueue: createKeyedOperationCoordinator(),
    settings: () => settings,
    workspace: workspacePanelsFixture(),
    appServerQueries: appServerQueriesFixture(),
    toolInventoryQueries: toolInventoryQueriesFixture(),
    threadGoalQueries: threadGoalQueriesFixture(),
    threadCatalog: {
      ...threadCatalogPublicationFixture(),
      fetchActiveThreads: vi.fn(() => Promise.resolve([])),
      refreshActiveThreads: vi.fn(() => Promise.resolve()),
      activeThreadsSnapshot: vi.fn(() => null),
      recentActiveThreadsSnapshot: vi.fn(() => null),
      hasMoreActiveThreads: vi.fn(() => false),
      loadMoreActiveThreads: vi.fn(() => Promise.resolve()),
      observeActiveThreadsResult: vi.fn(() => () => undefined),
    },
    threadFacts: {
      apply: vi.fn(),
      applyBatch: vi.fn(),
    },
  };
}

export function attachChatHost(runtime: ChatViewRuntimeOwner): CodexChatHost {
  const attachRuntime = vi.fn<(host: CodexChatHost) => void>();
  runtime.attachChatView({ attachRuntime, detachRuntime: async () => {} });
  const host = attachRuntime.mock.calls[0]?.[0];
  if (!host) throw new Error("Expected an attached chat host.");
  return host;
}

export function panelSnapshot(
  overrides: Partial<ReturnType<CodexChatView["surface"]["openPanelSnapshot"]>> = {},
): ReturnType<CodexChatView["surface"]["openPanelSnapshot"]> {
  return {
    viewId: "view",
    availableForReuse: overrides.threadId === null,
    threadId: "thread",
    turnBusy: false,
    pending: false,
    unread: false,
    ...overrides,
  };
}
