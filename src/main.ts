import { signal } from "@preact/signals";
import { Notice, Plugin } from "obsidian";
import { VIEW_TYPE_CODEX_PANEL, VIEW_TYPE_CODEX_THREADS, VIEW_TYPE_CODEX_TURN_DIFF } from "./constants";
import { errorMessage } from "./domain/text/error-message";
import { registerReadingSourceSections } from "./features/chat/host/obsidian/reading-source-section.obsidian";
import { CodexChatView } from "./features/chat/host/view.obsidian";
import { registerSelectionRewriteCommand } from "./features/selection-rewrite/command.obsidian";
import { CodexThreadsView } from "./features/threads/view/view.obsidian";
import { CodexTurnDiffView } from "./features/turn-diff/view.obsidian";
import { CodexPanelRuntime } from "./plugin-runtime";
import { CodexPanelSettingTab } from "./settings/host/tab.obsidian";
import { DEFAULT_SETTINGS, normalizeSettings, settingsMatchStoredSettings } from "./settings/preferences";
import { editorSelectionEmphasisExtension } from "./shared/obsidian/editor-selection-emphasis.obsidian";
import { disposeDocumentTextareaHeightMirrors, disposeTextareaHeightMirrors } from "./shared/ui/textarea-autogrow.measure";

export default class CodexPanelPlugin extends Plugin {
  readonly preferences = signal(DEFAULT_SETTINGS);
  private settingsTab: CodexPanelSettingTab | undefined;
  private loadGeneration = 0;
  readonly runtime = new CodexPanelRuntime(this);

  override async onload(): Promise<void> {
    disposeTextareaHeightMirrors();
    registerReadingSourceSections(this);
    this.registerEditorExtension(editorSelectionEmphasisExtension);
    this.runtime.reset();
    const generation = ++this.loadGeneration;
    const storedSettings: unknown = await this.loadData();
    if (generation !== this.loadGeneration) return;
    const settings = normalizeSettings(storedSettings);
    if (!settingsMatchStoredSettings(storedSettings, settings)) {
      await this.saveData(settings);
      if (generation !== this.loadGeneration) return;
    }
    this.preferences.value = settings;
    this.runtime.initialize();
    this.runtime.reconnectWorkspaceViews();

    this.registerView(VIEW_TYPE_CODEX_PANEL, (leaf) => new CodexChatView(leaf, this.runtime));
    this.registerView(VIEW_TYPE_CODEX_TURN_DIFF, (leaf) => new CodexTurnDiffView(leaf));
    this.registerView(VIEW_TYPE_CODEX_THREADS, (leaf) => new CodexThreadsView(leaf, this.runtime));
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        this.runtime.activeWorkspaceLeafChanged(leaf);
      }),
    );

    this.registerEvent(
      this.app.workspace.on("layout-change", () => {
        this.runtime.scheduleWorkspacePanelReconcile({ restore: false });
      }),
    );

    this.registerEvent(
      this.app.workspace.on("window-close", (_workspaceWindow, win) => {
        disposeDocumentTextareaHeightMirrors(win.document);
      }),
    );

    const openPanel = () => void this.runtime.activatePanel().catch(reportCommandError);
    this.addRibbonIcon("bot-message-square", "Open panel", openPanel);

    this.addCommand({
      id: "open-panel",
      name: "Open panel",
      callback: openPanel,
    });

    this.addCommand({
      id: "open-new-panel",
      name: "Open new panel",
      callback: () => void this.runtime.activateNewPanel().catch(reportCommandError),
    });

    this.addCommand({
      id: "open-threads-view",
      name: "Open threads view",
      callback: () => void this.runtime.activateThreadsView().catch(reportCommandError),
    });

    this.addCommand({
      id: "open-thread",
      name: "Open thread...",
      callback: () => {
        this.runtime.openThreadPicker();
      },
    });

    this.addCommand({
      id: "new-chat",
      name: "Start new chat",
      callback: () => void this.runtime.startNewChat().catch(reportCommandError),
    });

    this.runtime.setSelectionRewriteController(registerSelectionRewriteCommand(this, this.runtime.generateSelectionRewrite));

    this.settingsTab = new CodexPanelSettingTab(this.app, this, this.runtime.settingTabHost());
    this.addSettingTab(this.settingsTab);

    this.app.workspace.onLayoutReady(() => {
      if (generation !== this.loadGeneration) return;
      for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_CODEX_TURN_DIFF)) leaf.detach();
      this.runtime.scheduleWorkspacePanelReconcile();
    });
  }

  override async onExternalSettingsChange(): Promise<void> {
    await this.settingsTab?.reloadSettings();
  }

  override onunload(): void {
    this.loadGeneration++;
    this.settingsTab = undefined;
    this.runtime.cancelWorkspacePanelReconcile();
    this.runtime.reset();
    disposeTextareaHeightMirrors();
  }
}

function reportCommandError(error: unknown): void {
  new Notice(`Codex Panel command failed: ${errorMessage(error)}`);
}
