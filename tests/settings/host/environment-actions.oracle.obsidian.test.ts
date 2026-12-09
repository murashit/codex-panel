// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { CodexPanelSettingTab } from "../../../src/settings/host/tab.obsidian";
import { changeInputValue, installObsidianDomShims } from "../../support/dom";
import { appServerThread, flushPromises, hook, settingsClient, settingsResources, settingsTabHost } from "../test-support";
import { definition } from "./environment-actions.model";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.archivedThreadsViewModel",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.queueSettingsUpdate",
    "src/settings/ui/archived-threads.tsx#ArchivedThreadRow",
    "src/features/threads/app-server/workflow-adapters.ts#createThreadMutationAdapter",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.codexHooksViewModel",
    "src/settings/host/tab-resources.ts#SettingsTabResources.runOperation",
    "src/settings/host/tab-resources.ts#SettingsTabResources.replaceResources",
  ],
  async driver({ scenario: history, editing }, observe) {
    const hooks = (currentHash: string) => [
      hook({ key: "review", currentHash, trustStatus: "untrusted" }),
      hook({ key: "format", enabled: false }),
    ];
    const oldClient = settingsClient({ hooks: hooks("old-hash"), threads: [appServerThread("shared-id", "Old conversation")] });
    const nextClient = settingsClient({ hooks: hooks("new-hash"), threads: [appServerThread("shared-id", "Different conversation")] });
    const base = settingsTabHost({ client: oldClient });
    const nextResources = settingsResources(nextClient);
    const replace = history !== "same environment";
    const tab = new CodexPanelSettingTab({} as never, {} as never, {
      ...base,
      reloadSettings: async () => {
        base.settings.value = {
          ...base.settings.value,
          ...(replace ? { codexPath: "/other/codex" } : { showToolbar: !base.settings.peek().showToolbar }),
        };
        return replace ? nextResources : null;
      },
    });
    const clicks = () =>
      [oldClient, nextClient].map(
        ({ request }) =>
          request.mock.calls.filter(
            ([method, params]) => method === "thread/delete" && (params as { threadId?: string })?.threadId === "shared-id",
          ).length,
      );
    const confirming = () => !!tab.containerEl.querySelector(".codex-panel-settings__archived-delete-confirm");
    const click = () => tab.containerEl.querySelector<HTMLElement>('[aria-label="Delete thread"]')?.click();
    document.body.append(tab.containerEl);
    const reload = async () => {
      if (editing) {
        const input = tab.containerEl.querySelector<HTMLInputElement>('input[placeholder="codex"]');
        input?.focus();
        if (input) changeInputValue(input, "uncommitted path");
      }
      await tab.reloadSettings();
      await flushPromises();
    };
    try {
      tab.display();
      await flushPromises();
      if (history === "replace hooks") {
        const button = (label: string) =>
          Array.from(tab.containerEl.querySelectorAll<HTMLButtonElement>(".codex-panel-settings__hook-row button")).find(
            (item) => item.textContent === label,
          );
        const oldTrust = button("Trust");
        const oldEnable = button("Enable");
        observe("original hook actions enabled", [oldTrust?.disabled === false, oldEnable?.disabled === false]);
        await reload();
        oldTrust?.click();
        await flushPromises();
        oldEnable?.click();
        await flushPromises();
        const writes = () =>
          [oldClient, nextClient].map(({ requestHandlers }) =>
            requestHandlers["config/batchWrite"].mock.calls.map(([params]) => params.edits.map((edit: { value: unknown }) => edit.value)),
          );
        observe("retired hook controls", writes());
        button("Trust")?.click();
        await flushPromises();
        button("Enable")?.click();
        await flushPromises();
        observe("current hook controls", writes());
        return;
      }
      const retiredRestore = tab.containerEl.querySelector<HTMLElement>('[aria-label="Restore thread"]');
      click();
      await flushPromises();
      const retiredConfirmation = tab.containerEl.querySelector<HTMLElement>('[aria-label="Delete thread"]');
      observe("first click", [
        confirming(),
        !!retiredRestore && retiredRestore.ariaDisabled !== "true",
        !!retiredConfirmation && retiredConfirmation.ariaDisabled !== "true",
        ...clicks(),
      ]);
      await reload();
      observe("after reload", [
        tab.containerEl.textContent?.includes(replace ? "Different conversation" : "Old conversation"),
        confirming(),
      ]);
      if (replace) {
        retiredRestore?.click();
        retiredConfirmation?.click();
        await flushPromises();
        observe(
          "retired row actions",
          [oldClient, nextClient].map(
            ({ request }) => request.mock.calls.filter(([method]) => method === "thread/delete" || method === "thread/unarchive").length,
          ),
        );
      }
      click();
      await flushPromises();
      observe("next click", clicks());
      if (replace) {
        click();
        await flushPromises();
        observe("confirm new conversation", clicks());
      }
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  },
});
