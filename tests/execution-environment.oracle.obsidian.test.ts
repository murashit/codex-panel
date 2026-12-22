// @vitest-environment jsdom
/**
 * Navigation and confirmations belong to their originating panel and environment. Closing one panel
 * preserves unrelated settings decisions.
 *
 * ```ts
 * tab.reloadSettings() // → replacing the environment retires old confirmations
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { Modal } from "obsidian";
import { vi } from "vitest";
import { sideChatDraft } from "../src/features/chat/application/threads/fork-draft";
import { CodexPanelSettingTab } from "../src/settings/host/tab.obsidian";
import { definition } from "./execution-environment.model";
import { composerElement, connectedClient, resumedThread } from "./features/chat/host/view-connection-harness";
import {
  attachTestPanel,
  connectServer,
  currentChatHost,
  resumeThreadId,
  setupPluginRuntimeIntegration,
} from "./plugin-runtime.integration.fixture";
import { flushPromises } from "./settings/test-support";
import { changeInputValue, installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";
import { threadListRecord } from "./support/thread-catalog";

installObsidianDomShims();
setupPluginRuntimeIntegration();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/execution-runtime.ts#CodexExecutionRuntime.dispose",
    "src/features/chat/host/view.obsidian.ts#CodexChatView.detachRuntime",
    "src/shared/obsidian/runtime-item-view.obsidian.ts#RuntimeItemView.detachRuntime",
    "src/plugin-runtime.ts#CodexPanelRuntime.applySettings",
    "src/features/chat/host/session/session.ts#ChatPanelSession.cancelForkDraft",
    "src/workspace/panel-coordinator.ts#WorkspacePanelCoordinator.returnFromForkDraftScoped",
    "src/workspace/panel-coordinator.ts#WorkspacePanelCoordinator.openThreadAtLeaf",
    "src/features/chat/host/composer/confirm-fork-discard.obsidian.ts",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.queueSettingsUpdate",
  ],
  async driver(history, observe) {
    const navigated: string[] = [];
    connectServer.mockImplementation(() =>
      connectedClient({
        "thread/list": vi.fn(async () => ({ data: [threadListRecord({ id: "same", name: "Archived thread" })], nextCursor: null })),
        "thread/resume": vi.fn(async (params: unknown) => {
          const id = resumeThreadId(params);
          navigated.push(id);
          return resumedThread(id);
        }),
      }),
    );
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const panel = attachTestPanel(plugin, target);
    const tab = new CodexPanelSettingTab(plugin.app, plugin, plugin.runtime.settingTabHost());
    const original = currentChatHost(plugin).workspace;
    const originalOpen = Modal.prototype.open;
    const mount = vi.spyOn(Modal.prototype, "open").mockImplementation(function (this: Modal) {
      document.body.append(this.contentEl);
      originalOpen.call(this);
    });
    const originalClose = Modal.prototype.close;
    const unmount = vi.spyOn(Modal.prototype, "close").mockImplementation(function (this: Modal) {
      originalClose.call(this);
      this.contentEl.remove();
    });
    const lastDialog = () => {
      const modal = mount.mock.contexts.at(-1);
      return modal instanceof Modal ? modal : undefined;
    };
    const dialogOpen = () => {
      const modal = lastDialog();
      return (
        !!modal?.contentEl.isConnected &&
        Array.from(modal.contentEl.querySelectorAll("button")).some(
          (button) => button.textContent === "Discard and return" && !button.disabled,
        )
      );
    };
    const dialogButton = (label: string) =>
      Array.from(lastDialog()?.contentEl.querySelectorAll("button") ?? []).find((button) => button.textContent === label);
    const confirming = () => !!tab.containerEl.querySelector(".codex-panel-settings__archived-delete-confirm");
    try {
      await panel.onOpen();
      tab.display();
      await flushPromises();
      tab.containerEl.querySelector<HTMLElement>('[aria-label="Delete thread"]')?.click();
      const askToReturn = async () => {
        panel.containerEl.querySelector<HTMLButtonElement>(".codex-panel__cancel-fork")?.click();
        await flushPromises();
        return dialogButton("Discard and return");
      };
      const openDiscard = async (source: string) => {
        await panel.surface.applyForkDraft(sideChatDraft(source, "Source"));
        panel.surface.setComposerText("unsent note");
        await flushPromises();
        return askToReturn();
      };
      const originalDiscard = await openDiscard("source");
      observe("fork and archive both await confirmation", { forkDialogOpen: dialogOpen(), archiveConfirming: confirming() });
      const switchEnvironment = history === "switch environment";
      if (switchEnvironment) {
        vi.spyOn(plugin, "loadData").mockResolvedValue({ ...plugin.preferences.peek(), codexPath: "codex-next" });
        await tab.reloadSettings();
      } else if (history !== "close panel") {
        vi.spyOn(plugin, "loadData").mockResolvedValue({
          ...plugin.preferences.peek(),
          showToolbar: !plugin.preferences.peek().showToolbar,
        });
        await tab.reloadSettings();
      } else {
        await panel.onClose();
      }
      await flushPromises();
      observe("pending actions after the transition", {
        forkDialogOpen: dialogOpen(),
        archiveConfirming: confirming(),
        returnedToSource: navigated.includes("source"),
      });
      if (history === "keep editing" || history === "dismiss the dialog") {
        if (history === "keep editing") dialogButton("Keep editing")?.click();
        else lastDialog()?.close();
        await flushPromises();
        const input = composerElement(panel);
        observe("decline discard", {
          dialogOpen: dialogOpen(),
          draft: input.value,
          editable: !input.readOnly && !input.disabled,
          returns: [...navigated],
        });
        changeInputValue(input, "revised note");
        const retry = await askToReturn();
        const offeredAgain = dialogOpen();
        retry?.click();
        await flushPromises();
        observe("edit and explicitly discard later", { offeredAgain, returns: [...navigated] });
      } else {
        originalDiscard?.click();
        await flushPromises();
        observe("act on original fork confirmation", navigated.includes("source"));
      }
      if (switchEnvironment) {
        const currentDiscard = await openDiscard("replacement-source");
        currentDiscard?.click();
        await flushPromises();
        observe("confirm a new draft in the replacement", panel.surface.openPanelSnapshot().threadId);
        const viewId = panel.surface.openPanelSnapshot().viewId;
        await original.openThreadFromPanel("retired", viewId, true);
        await currentChatHost(plugin).workspace.openThreadFromPanel("fresh", viewId, true);
        observe("navigation from both environments", {
          retiredNavigationSent: navigated.includes("retired"),
          currentPanelThread: panel.surface.openPanelSnapshot().threadId,
        });
      }
    } finally {
      const modal = lastDialog();
      modal?.close();
      modal?.contentEl.remove();
      mount.mockRestore();
      unmount.mockRestore();
      tab.hide();
    }
  },
});
