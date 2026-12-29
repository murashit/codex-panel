import { computed, type Signal, signal } from "@preact/signals";
import {
  type App,
  Notice,
  type Plugin,
  PluginSettingTab,
  type Setting,
  type SettingDefinition,
  type SettingDefinitionItem,
} from "obsidian";
import type { ComponentChild as UiNode } from "preact";
import { DEFAULT_CODEX_PATH } from "../../constants";
import type { SendShortcut } from "../../domain/input/send-shortcut";
import { errorMessage } from "../../domain/text/error-message";
import { renderObsidianUiRoot } from "../../shared/obsidian/preact-root.obsidian";
import { disposeDomListeners, listenDomEvent } from "../../shared/ui/events.dom";
import { IconButton } from "../../shared/ui/icon.dom";
import { unmountUiRoot } from "../../shared/ui/preact-root.dom";
import type { SettingsResources, SettingsTabHost } from "../contracts";
import {
  type CodexPanelSettings,
  DEFAULT_ARCHIVE_EXPORT_FILENAME_TEMPLATE,
  DEFAULT_ARCHIVE_EXPORT_FOLDER_TEMPLATE,
  DEFAULT_ATTACHMENT_FOLDER,
  isCodexPanelSettingsKey,
  normalizeTextPreference,
  type TextPreferenceKey,
} from "../preferences";
import { ArchivedThreadsContent, type ArchivedThreadsViewModel } from "../ui/archived-threads";
import { CodexHooksContent, type CodexHooksViewModel } from "../ui/codex-hooks";
import { ObsidianCommitTextInput } from "../ui/controls.obsidian";
import { ModelEffortControl } from "../ui/panel-helpers";
import { renderSecretEnvironment } from "../ui/secret-environment.obsidian";
import { SettingsTabResources } from "./tab-resources";

export class CodexPanelSettingTab extends PluginSettingTab {
  private readonly resourceView: Signal<SettingsTabResources>;
  private get resources(): SettingsTabResources {
    return this.resourceView.value;
  }
  private settingsRefreshNeeded = false;
  private settingsMutationQueue: Promise<void> = Promise.resolve();
  private disposeDisplayListeners: (() => void) | null = null;
  private readonly cancelArchivedDeleteConfirmOnOutsidePointer = (event: PointerEvent): void => {
    if (!this.resources.deleteConfirmation.value) return;
    const target = event.target;
    const viewWindow = this.containerEl.ownerDocument.defaultView;
    if (viewWindow && target instanceof viewWindow.Element) {
      const deleteConfirm = target.closest(".codex-panel-settings__archived-row--delete-confirming");
      if (deleteConfirm && this.containerEl.contains(deleteConfirm)) return;
    }
    this.resources.deleteConfirmation.value = null;
  };

  constructor(
    app: App,
    owner: Plugin,
    private readonly plugin: SettingsTabHost,
  ) {
    super(app, owner);
    this.resourceView = signal(
      new SettingsTabResources(plugin.resources, (message) => {
        new Notice(message);
      }),
    );
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: "Codex details",
        desc: "Codex Panel stores panel preferences only. Runtime settings still come from Codex.",
        searchable: false,
        render: (setting) => {
          queueMicrotask(() => {
            this.labelDeclarativeControls();
          });
          return this.renderDeclarativeControl(setting, () => (
            <IconButton
              icon="refresh-cw"
              label={this.resources.canRefresh() ? "Refresh Codex details" : "Refreshing Codex details"}
              className="clickable-icon"
              disabled={!this.resources.canRefresh()}
              onClick={() => void this.resources.refresh()}
            />
          ));
        },
      },
      this.commitTextDefinition({
        name: "Codex executable",
        desc: "Command used to start `codex app-server`. Use an absolute path when Obsidian cannot find `codex`.",
        key: "codexPath",
        placeholder: DEFAULT_CODEX_PATH,
      }),
      {
        name: "Show chat toolbar",
        desc: "Shows the toolbar above chat panels.",
        control: { type: "toggle", key: "showToolbar" },
      },
      {
        name: "Desktop notifications",
        desc: "Notify when a turn completes, fails, or needs your input while Obsidian is in the background.",
        control: { type: "toggle", key: "desktopNotifications" },
      },
      {
        name: "Temporary by default",
        desc: "Starts new conversations without saving them to history.",
        control: { type: "toggle", key: "newConversationsEphemeral" },
      },
      {
        type: "group",
        heading: "Environment variables",
        cls: "codex-panel-settings__section",
        items: [
          {
            name: "Secret environment variable mappings",
            searchable: false,
            render: (setting) => {
              setting.setClass("codex-panel-settings__declarative-section-island");
              renderSecretEnvironment(this.app, setting.settingEl);
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Panel helpers",
        cls: "codex-panel-settings__section",
        items: [
          this.modelEffortDefinition(
            "threadNaming",
            "Automatic thread naming",
            "Model and effort used when Codex Panel generates thread names.",
          ),
          this.modelEffortDefinition("rewriteSelection", "Selection rewrite", "Model and effort used by Rewrite selection."),
        ],
      },
      {
        type: "group",
        heading: "Composer",
        cls: "codex-panel-settings__section",
        items: [
          {
            name: "Send shortcut",
            desc: "Controls whether Enter or Cmd/Ctrl+Enter sends composer-style inputs. Shift+Enter adds a newline.",
            control: {
              type: "dropdown",
              key: "sendShortcut",
              defaultValue: "enter",
              options: { enter: "Enter", "mod-enter": "Cmd/Ctrl+Enter" } satisfies Record<SendShortcut, string>,
            },
          },
          {
            name: "Scroll conversation from composer line edges",
            desc: "Lets Up/Ctrl+P and Down/Ctrl+N scroll the conversation from composer line edges.",
            control: { type: "toggle", key: "scrollThreadFromComposerEdges" },
          },
          {
            name: "Reference active file on send",
            desc: "Adds the active file as context on each send without changing the prompt text.",
            control: { type: "toggle", key: "referenceActiveNoteOnSend" },
          },
          this.commitTextDefinition({
            name: "Attachment folder",
            desc: "Vault-relative folder for files pasted or dropped into composer inputs.",
            key: "attachmentFolder",
            placeholder: DEFAULT_ATTACHMENT_FOLDER,
          }),
        ],
      },
      {
        type: "group",
        heading: "Thread archiving",
        cls: "codex-panel-settings__dynamic-section",
        items: [
          {
            name: "Save note by default",
            desc: "Makes Save and archive thread the default archive action.",
            control: { type: "toggle", key: "archiveExportEnabled" },
          },
          this.commitTextDefinition({
            name: "Saved note folder",
            desc: "Vault-relative folder for archived thread notes.",
            key: "archiveExportFolderTemplate",
            placeholder: DEFAULT_ARCHIVE_EXPORT_FOLDER_TEMPLATE,
          }),
          this.commitTextDefinition({
            name: "Saved note filename",
            desc: "Filename template. Supports {{date}}, {{time}}, {{title}}, {{id}}, and {{shortId}}.",
            key: "archiveExportFilenameTemplate",
            placeholder: DEFAULT_ARCHIVE_EXPORT_FILENAME_TEMPLATE,
          }),
          this.commitTextDefinition({
            name: "Saved note tags",
            desc: "Comma-separated tags added to saved thread notes.",
            key: "archiveExportTags",
            placeholder: "codex, archive",
          }),
        ],
      },
      {
        type: "group",
        heading: "Archived threads",
        cls: "codex-panel-settings__dynamic-section",
        items: [
          {
            name: "Archived threads content",
            searchable: false,
            render: (setting) =>
              this.renderDeclarativeSection(setting, () => <ArchivedThreadsContent state={this.archivedThreadsViewModel()} />),
          },
        ],
      },
      {
        type: "group",
        heading: "Codex hooks",
        cls: "codex-panel-settings__dynamic-section",
        items: [
          {
            name: "Codex hooks content",
            searchable: false,
            render: (setting) => this.renderDeclarativeSection(setting, () => <CodexHooksContent state={this.codexHooksViewModel()} />),
          },
        ],
      },
    ];
  }

  override getControlValue(key: string): unknown {
    if (!isCodexPanelSettingsKey(key)) return undefined;
    return this.plugin.settings.value[key];
  }

  override async setControlValue(key: string, value: unknown): Promise<void> {
    switch (key) {
      case "desktopNotifications":
      case "showToolbar":
      case "newConversationsEphemeral":
      case "scrollThreadFromComposerEdges":
      case "referenceActiveNoteOnSend":
      case "archiveExportEnabled":
        if (typeof value === "boolean") await this.setPreference(key, value);
        return;
      case "sendShortcut":
        if (value === "enter" || value === "mod-enter") await this.setPreference(key, value);
        return;
      default:
        throw new Error(`Unknown declarative setting key: ${key}`);
    }
  }

  override hide(): void {
    this.disposeDisplayListeners?.();
    this.disposeDisplayListeners = null;
    this.settingsRefreshNeeded = false;
    this.resources.dispose();
    unmountUiRoot(this.containerEl);
    super.hide();
  }

  private labelDeclarativeControls(): void {
    for (const control of this.containerEl.querySelectorAll<HTMLElement>(
      '.setting-item-control input[type="checkbox"], .setting-item-control > select:not([aria-hidden="true"])',
    )) {
      const name = control.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent;
      if (name && !control.ariaLabel && !control.hasAttribute("aria-labelledby")) control.ariaLabel = name;
    }
  }

  private beginDeclarativeDisplay(): void {
    if (this.disposeDisplayListeners) return;
    this.containerEl.addClass("codex-panel-settings");
    this.disposeDisplayListeners = disposeDomListeners(
      listenDomEvent(this.containerEl, "pointerdown", this.cancelArchivedDeleteConfirmOnOutsidePointer),
      listenDomEvent(this.containerEl, "focusout", () => {
        void this.settingsMutationQueue.then(() => {
          this.rebuildSettingsUnlessEditing();
        });
      }),
    );
    this.resources.activate();
    queueMicrotask(() => {
      this.resources.maybeAutoLoad();
    });
  }

  private renderDeclarativeControl(setting: Setting, renderNode: () => UiNode): () => void {
    return this.renderDeclarativeIsland(setting.controlEl, renderNode);
  }

  private renderDeclarativeSection(setting: Setting, renderNode: () => UiNode): () => void {
    setting.setClass("codex-panel-settings__declarative-section-island");
    setting.settingEl.empty();
    return this.renderDeclarativeIsland(setting.settingEl, renderNode);
  }

  private renderDeclarativeIsland(container: HTMLElement, renderNode: () => UiNode): () => void {
    this.beginDeclarativeDisplay();
    const Island = renderNode;
    renderObsidianUiRoot(container, <Island />);
    return () => {
      unmountUiRoot(container);
    };
  }

  private commitTextDefinition(options: { name: string; desc: string; key: TextPreferenceKey; placeholder: string }): SettingDefinition {
    const savedValue = computed(() => this.plugin.settings.value[options.key]);
    return {
      name: options.name,
      desc: options.desc,
      render: (setting) =>
        this.renderDeclarativeControl(setting, () => (
          <ObsidianCommitTextInput
            value={savedValue.value}
            placeholder={options.placeholder}
            normalizeValue={(value) => normalizeTextPreference(options.key, value)}
            onCommit={(value) => void this.setPreference(options.key, value)}
          />
        )),
    };
  }

  private archivedThreadsViewModel(): ArchivedThreadsViewModel {
    const resources = this.resources;
    return {
      ...resources.archivedThreads(),
      deleteConfirmThreadId: resources.deleteConfirmation.value,
      onRestore: (threadId) => {
        resources.deleteConfirmation.value = null;
        void resources.restoreArchivedThread(threadId);
      },
      onStartDelete: (threadId) => {
        resources.deleteConfirmation.value = threadId;
      },
      onDelete: (threadId) => {
        resources.deleteConfirmation.value = null;
        void resources.deleteArchivedThread(threadId);
      },
    };
  }

  private codexHooksViewModel(): CodexHooksViewModel {
    const resources = this.resources;
    return {
      ...resources.hooks(),
      onTrust: (hook) => void resources.trustHook(hook),
      onToggleEnabled: (hook, enabled) => void resources.setHookEnabled(hook, enabled),
    };
  }

  private modelEffortDefinition(feature: "threadNaming" | "rewriteSelection", name: string, desc: string): SettingDefinition {
    const modelKey = `${feature}Model` as const;
    const effortKey = `${feature}Effort` as const;
    const savedModel = computed(() => this.plugin.settings.value[modelKey]);
    const savedEffort = computed(() => this.plugin.settings.value[effortKey]);
    return {
      name,
      desc,
      render: (setting) => {
        const dispose = this.renderDeclarativeControl(setting, () => {
          if (feature === "rewriteSelection") {
            const models = this.resources.lifecycle("models");
            setting.setDesc(models.kind === "failed" ? `${desc} ${models.error}` : desc);
          }
          return (
            <ModelEffortControl
              modelValue={savedModel.value}
              effortValue={savedEffort.value}
              models={this.resources.models.value}
              onModelChange={(model) =>
                void this.queueSettingsUpdate((settings) => {
                  settings[modelKey] = model;
                  if (!this.resources.effortSupported(model, settings[effortKey])) settings[effortKey] = null;
                })
              }
              onEffortChange={(effort) => void this.setPreference(effortKey, effort)}
            />
          );
        });
        const [model, effort] = setting.controlEl.querySelectorAll<HTMLSelectElement>('select:not([aria-hidden="true"])');
        if (model) model.ariaLabel = `${name} model`;
        if (effort) effort.ariaLabel = `${name} reasoning effort`;
        return dispose;
      },
    };
  }

  private setPreference<Key extends keyof CodexPanelSettings>(key: Key, value: CodexPanelSettings[Key]): Promise<void> {
    return this.queueSettingsUpdate((settings) => {
      if (key === "codexPath" && settings[key] === value) return false;
      settings[key] = value;
      return true;
    });
  }

  reloadSettings(): Promise<void> {
    return this.queueSettingsUpdate();
  }

  private queueSettingsUpdate(mutate?: (settings: CodexPanelSettings) => boolean | undefined): Promise<void> {
    const operation = this.settingsMutationQueue.then(async () => {
      try {
        const previous = this.plugin.settings.peek();
        let replacementResources: SettingsResources | null;
        if (mutate) {
          const settings = { ...previous };
          if (mutate(settings) === false) return;
          replacementResources = await this.plugin.publishSettings(settings);
        } else {
          replacementResources = await this.plugin.reloadSettings();
          if (previous !== this.plugin.settings.peek()) this.settingsRefreshNeeded = true;
        }
        if (replacementResources) {
          this.resourceView.value = this.resources.replaceResources(replacementResources);
          this.resources.maybeAutoLoad();
        }
      } catch (error) {
        this.settingsRefreshNeeded = true;
        new Notice(`Could not apply Codex Panel settings: ${errorMessage(error)}`);
        return;
      }
    });
    this.settingsMutationQueue = operation;
    return operation.then(() => {
      if (this.settingsMutationQueue === operation) this.rebuildSettingsUnlessEditing();
    });
  }

  private rebuildSettingsUnlessEditing(): void {
    if (!this.disposeDisplayListeners || !this.settingsRefreshNeeded) return;
    const active = this.containerEl.ownerDocument.activeElement;
    if (active?.matches("input:not([type]), input[type=text], textarea") && this.containerEl.contains(active)) return;
    this.settingsRefreshNeeded = false;
    this.update();
  }
}
