import { CLIENT_VERSION } from "../../../../constants";
import type { MetadataResourceDiagnostics } from "../../../../domain/runtime/diagnostics";
import type { AppServerExecutionContext } from "../../../../domain/runtime/execution-context";
import type { ToolInventorySnapshot } from "../../../../domain/runtime/tool-inventory";
import { copyTextWithNotice } from "../../../../shared/ui/clipboard.obsidian";
import type { ChatConnectionCoordinator } from "../../application/connection/connection-coordinator";
import type { ChatSessionActor } from "../../application/state/actor";
import { activeThreadState, type ChatSessionSnapshot } from "../../application/state/model";
import type { GoalCommands } from "../../application/threads/goal-commands";
import type { ThreadCommands } from "../../application/threads/thread-commands";
import type { ThreadNavigationCommands } from "../../application/threads/thread-navigation-commands";
import type { ToolbarOutsidePointerHit } from "../../ui/toolbar/hit-test.dom";
import type { ToolbarActions } from "../../ui/toolbar/toolbar";
import type { ThreadRenameEditorActions } from "../session/rename-editor";

interface ToolbarPanelActionsHost {
  sessionActor: ChatSessionActor;
  threadCommands: ThreadCommands;
}

export interface ToolbarPanelActions {
  toggleHistory(): void;
  toggleChatActions(): void;
  toggleStatus(): void;
  closeForThreadSelection(): void;
  startArchive(threadId: string): void;
  archiveThread(threadId: string, saveMarkdown: boolean): Promise<void>;
  closeOnOutsidePointer(context: ToolbarOutsidePointerContext): void;
}

interface ToolbarUiActionDependencies {
  runPanelAction: (action: () => Promise<unknown>) => void;
  connectionCoordinator: ChatConnectionCoordinator;
  reconnectCommand: () => Promise<void>;
  threadCommands: ThreadCommands;
  goals: GoalCommands;
  toolbarPanel: ToolbarPanelActions;
  rename: ThreadRenameEditorActions;
  navigation: ThreadNavigationCommands;
  loadMoreThreads: () => Promise<void>;
  openSideChat: () => void;
  debugDetails: {
    sessionActor: ChatSessionActor;
    connected: () => boolean;
    appServerContext: AppServerExecutionContext;
    runtimeConfig: () => unknown;
    rateLimit: () => unknown;
    availableModels: () => readonly unknown[];
    metadataDiagnostics: () => MetadataResourceDiagnostics;
    toolInventory: () => ToolInventorySnapshot | null;
  };
}

interface ToolbarOutsidePointerContext {
  hit: ToolbarOutsidePointerHit;
  renameEditing: boolean;
}

export function createToolbarPanelActions(host: ToolbarPanelActionsHost): ToolbarPanelActions {
  const state = (): ChatSessionSnapshot => host.sessionActor.getSnapshot();
  const hasOpenPanel = (): boolean => state().context.ui.toolbarPanel !== null;
  const archiveConfirmId = (): string | null => state().context.ui.archiveConfirmThreadId;
  const setArchiveConfirm = (threadId: string | null): void => {
    host.sessionActor.send({ type: "ui.archive-confirm-set", threadId });
  };
  const close = (): void => {
    if (!hasOpenPanel()) return;

    host.sessionActor.send({ type: "ui.panel-set", panel: null });
    setArchiveConfirm(null);
  };

  return {
    toggleHistory(): void {
      host.sessionActor.send({ type: "ui.panel-set", panel: "history", toggle: true });
    },

    toggleChatActions(): void {
      host.sessionActor.send({ type: "ui.panel-set", panel: "chat-actions", toggle: true });
    },

    toggleStatus(): void {
      host.sessionActor.send({ type: "ui.panel-set", panel: "status-panel", toggle: true });
    },

    closeForThreadSelection(): void {
      setArchiveConfirm(null);
    },

    startArchive(threadId: string): void {
      setArchiveConfirm(threadId);
    },

    async archiveThread(threadId: string, saveMarkdown: boolean): Promise<void> {
      if (archiveConfirmId() === threadId) setArchiveConfirm(null);
      await host.threadCommands.archiveThread(threadId, saveMarkdown);
    },

    closeOnOutsidePointer(context: ToolbarOutsidePointerContext): void {
      if (archiveConfirmId() && !context.hit.insideArchiveConfirm) setArchiveConfirm(null);
      if (!hasOpenPanel() || context.hit.insideToolbarPanel || context.hit.insideArchiveConfirm) return;

      if (context.renameEditing) return;

      close();
    },
  };
}

export function createToolbarUiActions(deps: ToolbarUiActionDependencies): ToolbarActions {
  return {
    primary: {
      toggleChatActions: () => {
        deps.toolbarPanel.toggleChatActions();
      },
      toggleHistory: () => {
        deps.toolbarPanel.toggleHistory();
      },
      toggleStatusPanel: () => {
        deps.toolbarPanel.toggleStatus();
      },
    },
    chat: {
      startNewThread: () => {
        void deps.navigation.startNewThread();
      },
      startSideChat: () => {
        deps.openSideChat();
      },
      compactContext: () => {
        void deps.threadCommands.compactActiveThread();
      },
      setGoal: () => {
        deps.goals.startEditingCurrent();
      },
    },
    status: {
      connect: () => {
        void deps.reconnectCommand();
      },
      refreshStatus: () => {
        void deps.connectionCoordinator.refreshStatusPanel();
      },
      copyDebugDetails: () => {
        void copyTextWithNotice(runtimeDebugDetails(deps.debugDetails), "Copied debug details.", "Could not copy debug details.");
      },
    },
    threads: {
      loadMore: () => {
        void deps.loadMoreThreads().catch(() => undefined);
      },
      resume: (threadId) => {
        void deps.navigation.selectThreadFromToolbar(threadId);
      },
      setPinned: (threadId, isPinned) => {
        deps.runPanelAction(() => deps.threadCommands.setThreadPinned(threadId, isPinned));
      },
      archive: {
        start: (threadId) => {
          deps.toolbarPanel.startArchive(threadId);
        },
        confirm: (threadId, saveMarkdown) => {
          deps.runPanelAction(() => deps.toolbarPanel.archiveThread(threadId, saveMarkdown));
        },
      },
      rename: {
        start: (threadId) => deps.rename.start(threadId),
        updateDraft: (threadId, value) => {
          deps.rename.updateDraft(threadId, value);
        },
        save: (threadId, value) => {
          void deps.rename.save(threadId, value);
        },
        cancel: (threadId) => {
          deps.rename.cancel(threadId);
        },
        cancelAutoName: (threadId) => {
          deps.rename.cancelAutoName(threadId);
        },
        autoName: (threadId) => {
          void deps.rename.autoNameDraft(threadId);
        },
      },
    },
  };
}

function runtimeDebugDetails(input: ToolbarUiActionDependencies["debugDetails"]): string {
  const state = input.sessionActor.getSnapshot();
  const activeThread = activeThreadState(state);
  const connection = state.context.connection;
  return JSON.stringify(
    {
      clientVersion: CLIENT_VERSION,
      vaultPath: input.appServerContext.vaultPath,
      configuredCommand: input.appServerContext.codexPath,
      activeThreadId: activeThread?.id ?? null,
      connection: {
        connected: input.connected(),
        phase: connection.phase,
        statusText: connection.statusText,
        initializeResponse: connection.initializeResponse,
        rateLimit: input.rateLimit(),
        serverDiagnostics: {
          probes: input.metadataDiagnostics().probes,
          // Preserve the copied debug format. Startup notifications contain no auth status or tool count.
          mcpServers: (input.toolInventory()?.mcpDiagnostics ?? []).map((server) => ({ ...server, authStatus: null, toolCount: null })),
        },
      },
      runtimeConfig: input.runtimeConfig(),
      runtime: state.context.runtime,
      availableModels: input.availableModels(),
    },
    null,
    2,
  );
}
