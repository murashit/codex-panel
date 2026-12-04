import { computed, signal } from "@preact/signals";
import { type App, Notice } from "obsidian";
import { codexPanelAppServerInitializeParams } from "./app-server/connection/client-profile";
import { AppServerContextConnection } from "./app-server/connection/context-connection";
import type { AppServerLaunchOptions } from "./app-server/connection/transport";
import { AppServerMetadataQueries } from "./app-server/query/metadata-queries";
import { AppServerQueryScope } from "./app-server/query/query-scope";
import { ThreadCatalog } from "./app-server/query/thread-catalog/thread-catalog";
import { AppServerThreadGoalQueries } from "./app-server/query/thread-goal-queries";
import { AppServerToolInventoryQueries } from "./app-server/query/tool-inventory-queries";
import { type EphemeralStructuredTurnRunner, runEphemeralStructuredTurn } from "./app-server/services/ephemeral-structured-turn";
import type { AppServerExecutionContext } from "./domain/runtime/execution-context";
import { type PanelThreadActivity, panelBlocksArchive, threadListActivity } from "./domain/threads/activity";
import type { ThreadFact } from "./domain/threads/facts";
import type { ChatRuntimeView, CodexChatHost, RuntimePanelOperations, WorkspacePresentation } from "./features/chat/host/contracts";
import { generateSelectionRewrite } from "./features/selection-rewrite/app-server-adapter";
import type { GenerateSelectionRewrite } from "./features/selection-rewrite/port";
import { threadFactFromLifecycleNotification } from "./features/threads/app-server/thread-lifecycle-notifications";
import { createThreadMutationAdapter, createThreadTitleAdapter } from "./features/threads/app-server/workflow-adapters";
import { openThreadPicker, type ThreadPickerController } from "./features/threads/picker/modal.obsidian";
import type { ThreadsViewHost } from "./features/threads/view/session";
import type { ThreadsRuntimeView } from "./features/threads/view/view.obsidian";
import { createThreadAutoTitleWork, type ThreadAutoTitleWork } from "./features/threads/workflows/thread-auto-title-work";
import { createThreadMutationCommands } from "./features/threads/workflows/thread-mutation-commands";
import type { SettingsResources } from "./settings/application/resources";
import type { CodexPanelSettings } from "./settings/preferences";
import { secretEnvironment } from "./settings/secret-environment";
import { createKeyedOperationCoordinator } from "./shared/async/keyed-operation-coordinator";
import { createObsidianVaultMarkdownDestination } from "./shared/vault/write-destination.obsidian";

export interface CodexExecutionRuntimeOptions {
  app: App;
  context: AppServerExecutionContext;
  settings: () => CodexPanelSettings;
  workspace: ExecutionWorkspaceOperations;
  onThreadFacts(facts: readonly ThreadFact[]): void;
}

interface ExecutionWorkspaceOperations extends RuntimePanelOperations, WorkspacePresentation {
  openNewPanel(): Promise<unknown>;
  openPanelActivities(): readonly PanelThreadActivity[];
}

export class CodexExecutionRuntime {
  private readonly context: Readonly<AppServerExecutionContext>;
  private readonly launch: AppServerLaunchOptions;
  readonly appServerConnection: AppServerContextConnection;
  private readonly queryScope: AppServerQueryScope;
  private readonly appServerQueries: AppServerMetadataQueries;
  private readonly toolInventoryQueries: AppServerToolInventoryQueries;
  private readonly threadGoalQueries: AppServerThreadGoalQueries;
  private readonly threadCatalog: ThreadCatalog;
  private readonly threadMutations: ReturnType<typeof createThreadMutationCommands>;
  private readonly activityRevision = signal(0);
  private readonly threadActivity = computed(() => {
    // Scan workspace leaves only when a view reads the invalidated activity.
    this.activityRevision.valueOf();
    return threadListActivity(this.options.workspace.openPanelActivities(), this.threadMutations.archivingThreadIds);
  });
  private readonly threadTitlePort: ReturnType<typeof createThreadTitleAdapter>;
  private readonly threadAutoTitleWork: ThreadAutoTitleWork;
  readonly settingsResources: SettingsResources;
  private readonly runtimeSettingsCommitQueue = createKeyedOperationCoordinator<string>();
  private readonly lifetime = new AbortController();
  private activeThreadPicker: ThreadPickerController | null = null;

  constructor(private readonly options: CodexExecutionRuntimeOptions) {
    this.context = Object.freeze({ ...options.context });
    this.launch = {
      codexPath: this.context.codexPath,
      cwd: this.context.vaultPath,
      readLaunchVariables: (inherited) => secretEnvironment(options.app, inherited),
    };
    this.appServerConnection = new AppServerContextConnection(this.launch, codexPanelAppServerInitializeParams(true), {
      onNotification: (notification) => {
        if (this.lifetime.signal.aborted) return true;
        if (notification.method === "thread/goal/updated" || notification.method === "thread/goal/cleared") {
          this.threadGoalQueries.applyNotification(notification);
          return true;
        }
        const fact = threadFactFromLifecycleNotification(notification);
        if (fact) {
          this.threadCatalog.facts.apply(fact);
          return true;
        }
        if (notification.method === "skills/changed") {
          this.appServerQueries.handleSkillsChanged();
          return true;
        }
        if (notification.method === "account/rateLimits/updated") {
          this.appServerQueries.handleRateLimitsUpdated();
          return true;
        }
        if (notification.method === "app/list/updated") {
          this.toolInventoryQueries.handleAppListUpdated();
          return true;
        }
        if (notification.method === "mcpServer/oauthLogin/completed") {
          this.toolInventoryQueries.handleMcpOauthLoginCompleted(notification.params.threadId);
          return true;
        }
        if (notification.method === "mcpServer/startupStatus/updated") {
          this.toolInventoryQueries.handleMcpStartupStatusUpdated(notification.params);
          return true;
        }
        return false;
      },
      onSubscriptionError: (message) => {
        new Notice(message);
      },
      onExit: () => {
        this.queryScope.invalidate();
      },
    });
    this.queryScope = new AppServerQueryScope(this.context, this.appServerConnection);
    this.appServerQueries = new AppServerMetadataQueries(this.queryScope);
    this.toolInventoryQueries = new AppServerToolInventoryQueries(this.queryScope);
    this.threadGoalQueries = new AppServerThreadGoalQueries(this.queryScope);
    this.threadCatalog = new ThreadCatalog(this.queryScope, (facts) => {
      if (this.lifetime.signal.aborted) return;
      for (const fact of facts) this.threadAutoTitleWork.applyThreadFact(fact);
      options.onThreadFacts(facts);
    });
    this.threadMutations = createThreadMutationCommands({
      port: createThreadMutationAdapter(this.appServerConnection),
      archiveExport: {
        settings: options.settings,
        vaultPath: this.context.vaultPath,
        vaultConfigDir: this.options.app.vault.configDir,
      },
      archiveDestination: () => createObsidianVaultMarkdownDestination(this.options.app.vault),
      threadIsBusy: (threadId) =>
        this.options.workspace.openPanelActivities().some((panel) => panel.threadId === threadId && panelBlocksArchive(panel)),
      archiveActivityChanged: () => {
        this.notifyPanelActivityChanged();
      },
    });
    this.threadTitlePort = createThreadTitleAdapter({
      clientAccess: this.appServerConnection,
      settings: options.settings,
      runner: this.runStructuredTurn,
    });
    this.threadAutoTitleWork = createThreadAutoTitleWork({
      titlePort: this.threadTitlePort,
      mutations: this.threadMutations,
    });
    this.settingsResources = {
      queries: this.appServerQueries,
      threadCatalog: this.threadCatalog,
      threadMutations: this.threadMutations,
    };
  }

  notifyPanelActivityChanged(): void {
    if (!this.lifetime.signal.aborted) this.activityRevision.value = this.activityRevision.peek() + 1;
  }

  private chatHost(): CodexChatHost {
    this.assertActive();
    return {
      appServerConnection: this.appServerConnection,
      appServerContext: this.context,
      settings: this.options.settings,
      threadActivity: this.threadActivity,
      workspace: this.options.workspace,
      appServerQueries: this.appServerQueries,
      toolInventoryQueries: this.toolInventoryQueries,
      threadGoalQueries: this.threadGoalQueries,
      threadCatalog: this.threadCatalog,
      threadFacts: this.threadCatalog.facts,
      threadMutations: this.threadMutations,
      threadTitlePort: this.threadTitlePort,
      threadAutoTitleWork: this.threadAutoTitleWork,
      runtimeSettingsCommitQueue: this.runtimeSettingsCommitQueue,
    };
  }

  private threadsHost(): ThreadsViewHost {
    this.assertActive();
    return {
      settings: this.options.settings,
      threadActivity: this.threadActivity,
      threadCatalog: this.threadCatalog,
      threadMutations: this.threadMutations,
      threadTitlePort: this.threadTitlePort,
      openNewPanel: () => this.options.workspace.openNewPanel(),
      openThreadInAvailableView: (threadId) => this.options.workspace.openThreadInAvailableView(threadId),
    };
  }

  attachChatView(view: ChatRuntimeView): void {
    view.attachRuntime(this.chatHost());
  }

  attachThreadsView(view: ThreadsRuntimeView): void {
    view.attachRuntime(this.threadsHost());
  }

  readonly generateSelectionRewrite: GenerateSelectionRewrite = (request) => generateSelectionRewrite(this.runStructuredTurn, request);

  openThreadPicker(): void {
    this.activeThreadPicker?.close();
    const picker = openThreadPicker(
      {
        app: this.options.app,
        threadCatalog: this.threadCatalog,
        openThreadInCurrentView: (threadId) => this.options.workspace.openThreadInCurrentView(threadId),
        openThreadInAvailableView: (threadId) => this.options.workspace.openThreadInAvailableView(threadId),
      },
      () => {
        if (this.activeThreadPicker === picker) this.activeThreadPicker = null;
      },
    );
    this.activeThreadPicker = picker;
  }

  dispose(): void {
    if (this.lifetime.signal.aborted) return;
    this.lifetime.abort();
    this.threadAutoTitleWork.dispose();
    this.tryCleanup(() => {
      this.activeThreadPicker?.close();
    });
    this.activeThreadPicker = null;
    this.tryCleanup(() => {
      this.appServerConnection.dispose();
    });
    this.tryCleanup(() => {
      this.queryScope.dispose();
    });
  }

  private readonly runStructuredTurn: EphemeralStructuredTurnRunner = async (options) => {
    this.assertActive();
    const signal = options.signal ? AbortSignal.any([options.signal, this.lifetime.signal]) : this.lifetime.signal;
    return runEphemeralStructuredTurn(this.launch, { ...options, signal });
  };

  private assertActive(): void {
    if (this.lifetime.signal.aborted) throw new Error("Codex execution runtime is no longer active.");
  }

  private tryCleanup(operation: () => void): boolean {
    try {
      operation();
      return true;
    } catch {
      return false;
    }
  }
}
