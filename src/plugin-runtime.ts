import type { Signal } from "@preact/signals";
import type { App } from "obsidian";
import { VIEW_TYPE_CODEX_PANEL, VIEW_TYPE_CODEX_THREADS, VIEW_TYPE_CODEX_TURN_DIFF } from "./constants";
import type { ThreadFact } from "./domain/threads/facts";
import { CodexExecutionRuntime } from "./execution-runtime";
import type { ChatRuntimeView, ChatSharedThreadSurface, ChatViewRuntimeOwner } from "./features/chat/host/contracts";
import { CodexChatView } from "./features/chat/host/view.obsidian";
import type { SelectionRewriteCommandController } from "./features/selection-rewrite/command.obsidian";
import type { GenerateSelectionRewrite } from "./features/selection-rewrite/port";
import { CodexThreadsView, type ThreadsRuntimeView, type ThreadsViewRuntimeOwner } from "./features/threads/view/view.obsidian";
import type { TurnDiffViewState } from "./features/turn-diff/model";
import { CodexTurnDiffView } from "./features/turn-diff/view.obsidian";
import { getVaultPath } from "./plugin-vault.obsidian";
import type { SettingsResources } from "./settings/application/resources";
import type { SettingsTabHost } from "./settings/host/contracts";
import { type CodexPanelSettings, normalizeSettings, settingsMatchStoredSettings } from "./settings/preferences";
import { OwnerLifetime } from "./shared/async/owner-lifetime";
import { WorkspacePanelCoordinator } from "./workspace/panel-coordinator";

interface CodexPanelRuntimeHost {
  app: App;
  preferences: Signal<CodexPanelSettings>;
  loadData(): Promise<unknown>;
  saveData(settings: CodexPanelSettings): Promise<void>;
}

interface ExecutionBinding {
  runtime: CodexExecutionRuntime;
  lifetime: OwnerLifetime;
}

export class CodexPanelRuntime implements ChatViewRuntimeOwner, ThreadsViewRuntimeOwner {
  private readonly panels: WorkspacePanelCoordinator;
  private execution: ExecutionBinding | null = null;
  private readonly workspaceLifetime = new OwnerLifetime();
  private selectionRewriteController: SelectionRewriteCommandController | null = null;

  constructor(private readonly host: CodexPanelRuntimeHost) {
    this.panels = new WorkspacePanelCoordinator({
      app: host.app,
      workspaceSignal: () => this.workspaceLifetime.signal(),
      notifyPanelActivityChanged: () => {
        this.execution?.runtime.notifyPanelActivityChanged();
      },
    });
  }

  initialize(): void {
    if (this.execution) throw new Error("Codex execution runtime is already initialized.");
    this.workspaceLifetime.activate();
    this.execution = this.createExecutionRuntime(this.host.preferences.peek().codexPath);
  }

  reconnectWorkspaceViews(): void {
    this.reattachWorkspaceViews(this.currentExecutionRuntime());
  }

  reset(): void {
    this.selectionRewriteController?.closeAll();
    this.selectionRewriteController = null;
    const executionRuntime = this.execution;
    this.workspaceLifetime.dispose();
    executionRuntime?.lifetime.dispose();
    const viewCleanup = executionRuntime ? this.detachWorkspaceViews() : Promise.resolve();
    this.execution = null;
    executionRuntime?.runtime.dispose();
    void viewCleanup.catch(() => undefined);
    this.panels.reset();
  }

  attachChatView(view: ChatRuntimeView): void {
    this.currentExecutionRuntime().attachChatView(view);
  }

  attachThreadsView(view: ThreadsRuntimeView): void {
    this.currentExecutionRuntime().attachThreadsView(view);
  }

  activeWorkspaceLeafChanged(leaf: Parameters<WorkspacePanelCoordinator["activeLeafChanged"]>[0]): void {
    this.panels.activeLeafChanged(leaf);
  }

  activatePanel(): Promise<unknown> {
    return this.panels.activateView();
  }

  activateNewPanel(): Promise<unknown> {
    return this.panels.activateNewView();
  }

  async startNewChat(): Promise<void> {
    await this.panels.startNewChat();
  }

  openThreadPicker(): void {
    this.currentExecutionRuntime().openThreadPicker();
  }

  async activateThreadsView(): Promise<void> {
    await this.host.app.workspace.ensureSideLeaf(VIEW_TYPE_CODEX_THREADS, "left", {
      active: true,
      reveal: true,
    });
  }

  scheduleWorkspacePanelReconcile(options: { restore?: boolean } = {}): void {
    if (!this.execution) return;
    this.panels.scheduleWorkspacePanelReconcile(options);
  }

  cancelWorkspacePanelReconcile(): void {
    this.panels.cancelWorkspacePanelReconcile();
  }

  setSelectionRewriteController(controller: SelectionRewriteCommandController): void {
    this.selectionRewriteController = controller;
  }

  readonly generateSelectionRewrite: GenerateSelectionRewrite = (request) =>
    this.currentExecutionRuntime().generateSelectionRewrite(request);

  settingTabHost(): SettingsTabHost {
    const workspace = this.workspaceLifetime.signal();
    return {
      settings: this.host.preferences,
      resources: this.currentExecutionRuntime().settingsResources,
      publishSettings: async (settings) => {
        if (!this.workspaceLifetime.isCurrent(workspace)) throw new Error("Workspace runtime reset before saving settings.");
        await this.host.saveData(settings);
        return this.applySettings(settings, workspace);
      },
      reloadSettings: async () => {
        const settings = normalizeSettings(await this.host.loadData());
        if (!this.workspaceLifetime.isCurrent(workspace) || settingsMatchStoredSettings(settings, this.host.preferences.peek()))
          return null;
        return this.applySettings(settings, workspace);
      },
    };
  }

  private applySettings(settings: CodexPanelSettings, workspace: AbortSignal): SettingsResources | null {
    if (!this.workspaceLifetime.isCurrent(workspace)) throw new Error("Workspace runtime reset before applying settings.");
    const previousSettings = this.host.preferences.peek();
    const previousRuntime = this.execution;
    if (previousSettings.codexPath === settings.codexPath) {
      this.host.preferences.value = settings;
      return null;
    }
    if (!previousRuntime) {
      throw new Error("Codex execution runtime reset while replacing the execution runtime.");
    }
    previousRuntime.lifetime.dispose();
    this.selectionRewriteController?.closeAll();
    const cleanup = this.detachWorkspaceViews();
    void cleanup.catch(() => undefined);
    if (this.execution !== previousRuntime) {
      throw new Error("Codex execution runtime reset while replacing the execution runtime.");
    }
    this.execution = null;
    previousRuntime.runtime.dispose();
    this.host.preferences.value = settings;
    const nextRuntime = this.createExecutionRuntime(settings.codexPath);
    this.execution = nextRuntime;
    this.reattachWorkspaceViews(nextRuntime.runtime);
    return nextRuntime.runtime.settingsResources;
  }

  private async openTurnDiff(state: TurnDiffViewState): Promise<void> {
    const signal = this.workspaceLifetime.signal();
    const isCurrent = () => !signal.aborted;
    if (!isCurrent()) return;
    const existing = this.host.app.workspace.getLeavesOfType(VIEW_TYPE_CODEX_TURN_DIFF).at(0);
    const leaf = existing ?? this.host.app.workspace.getLeaf("tab");
    if (!existing) {
      await leaf.setViewState({ type: VIEW_TYPE_CODEX_TURN_DIFF, active: true });
    }
    if (!isCurrent()) return;
    await leaf.loadIfDeferred();
    if (!isCurrent()) return;
    if (leaf.view instanceof CodexTurnDiffView) {
      leaf.view.setDiffPayload(state);
    }
    if (isCurrent()) await this.host.app.workspace.revealLeaf(leaf);
  }

  private applyThreadRenamed(threadId: string, name: string | null): void {
    for (const view of this.panels.panelViews()) {
      const surface: ChatSharedThreadSurface = view.surface;
      surface.applyThreadRenamed(threadId, name);
    }
  }

  private applyThreadFacts(facts: readonly ThreadFact[]): void {
    for (const fact of facts) {
      switch (fact.type) {
        case "thread-archived":
        case "thread-deleted":
          this.panels.applyThreadUnavailable(fact.threadId);
          for (const view of this.threadsViews()) view.applyThreadUnavailable(fact.threadId);
          break;
        case "thread-renamed":
          this.applyThreadRenamed(fact.threadId, fact.name);
          break;
      }
    }
  }

  private threadsViews(): CodexThreadsView[] {
    return this.host.app.workspace
      .getLeavesOfType(VIEW_TYPE_CODEX_THREADS)
      .flatMap((leaf) => (leaf.view instanceof CodexThreadsView ? [leaf.view] : []));
  }

  private chatRuntimeViews(): ChatRuntimeView[] {
    return this.host.app.workspace
      .getLeavesOfType(VIEW_TYPE_CODEX_PANEL)
      .flatMap((leaf) => (leaf.view instanceof CodexChatView ? [leaf.view] : []));
  }

  private async detachWorkspaceViews(): Promise<void> {
    await Promise.all([...this.chatRuntimeViews(), ...this.threadsViews()].map((view) => view.detachRuntime()));
  }

  private reattachWorkspaceViews(runtime: CodexExecutionRuntime): void {
    for (const view of this.chatRuntimeViews()) runtime.attachChatView(view);
    for (const view of this.threadsViews()) runtime.attachThreadsView(view);
    this.panels.scheduleWorkspacePanelReconcile();
  }

  private currentExecutionRuntime(): CodexExecutionRuntime {
    if (!this.execution) throw new Error("Codex execution runtime is not initialized.");
    return this.execution.runtime;
  }

  private createExecutionRuntime(codexPath: string): ExecutionBinding {
    const lifetime = new OwnerLifetime();
    const workspaceSignal = this.workspaceLifetime.signal();
    const runtime = new CodexExecutionRuntime({
      app: this.host.app,
      context: { codexPath, vaultPath: getVaultPath(this.host.app) },
      settings: () => this.host.preferences.value,
      workspace: {
        ...this.panels.forRuntime(lifetime.signal()),
        openTurnDiff: (state) => (workspaceSignal.aborted ? Promise.resolve() : this.openTurnDiff(state)),
        notifyPanelActivityChanged: (change) => {
          if (!lifetime.isActive()) return;
          if (change === "ownership") this.scheduleWorkspacePanelReconcile({ restore: false });
          this.execution?.runtime.notifyPanelActivityChanged();
        },
        openNewPanel: () => (workspaceSignal.aborted ? Promise.resolve() : this.panels.openNewPanel()),
        openPanelActivities: () => this.panels.getOpenPanelSnapshots(),
      },
      onThreadFacts: (facts) => {
        this.applyThreadFacts(facts);
      },
    });
    return { runtime, lifetime };
  }
}
