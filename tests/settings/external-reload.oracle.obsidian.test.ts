// @vitest-environment jsdom
/**
 * Local saves and external reloads preserve independent edits. A rejected save rolls back only the
 * affected field.
 *
 * ```ts
 * tab.setControlValue(key, value) // → a failure leaves another confirmed preference intact
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import type { CodexPanelSettings } from "../../src/settings/preferences";
import { installObsidianDomShims } from "../support/dom";
import { pluginWithLeaves } from "../support/plugin-fixtures";
import { retryFailedEdit } from "./external-reload.fixture";
import { definition, edits, type Key, starting } from "./external-reload.model";
import { declarativeDefinitionByName } from "./host/tab.fixture";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.getSettingDefinitions",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.getControlValue",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.setControlValue",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.reloadSettings",
    "src/main.ts#CodexPanelPlugin.onExternalSettingsChange",
  ],
  async driver(history, observe) {
    if ("rejected" in history) return retryFailedEdit(observe);
    const { keys, before } = history;
    const plugin = await pluginWithLeaves([]);
    let stored: CodexPanelSettings = { ...plugin.preferences.peek(), ...starting };
    const register = vi.spyOn(plugin, "addSettingTab");
    vi.spyOn(plugin, "loadData").mockImplementation(async () => ({ ...stored }));
    vi.spyOn(plugin, "saveData").mockImplementation(async (settings: CodexPanelSettings) => {
      stored = { ...settings };
    });
    await plugin.onload();
    try {
      const tab = register.mock.calls[0]?.[0];
      if (!(tab instanceof CodexPanelSettingTab)) throw new Error("Panel settings were not registered");
      const labels = {
        showToolbar: "Show chat toolbar",
        newConversationsEphemeral: "Temporary by default",
        sendShortcut: "Send shortcut",
        scrollThreadFromComposerEdges: "Scroll conversation from composer line edges",
        referenceActiveNoteOnSend: "Reference active file on send",
        archiveExportEnabled: "Save note by default",
      };
      const controls = tab.getSettingDefinitions();
      const edit = async (key: Key) => {
        const control = declarativeDefinitionByName(controls, labels[key])?.control;
        const requested = edits[key];
        if (typeof requested === "boolean" && control?.type === "toggle") await tab.setControlValue(control.key, requested);
        if (typeof requested === "string" && control?.type === "dropdown" && control.options && requested in control.options)
          await tab.setControlValue(control.key, requested);
      };
      await Promise.all(keys.slice(0, before).map(edit));

      stored = { ...stored, codexPath: "external-codex" };
      const reload = plugin.onExternalSettingsChange();
      await Promise.all([reload, ...keys.slice(before).map(edit)]);

      const keysShown = [...Object.keys(starting), "codexPath"] as (Key | "codexPath")[];
      const fields = (settings: CodexPanelSettings) => Object.fromEntries(keysShown.map((key) => [key, settings[key]]));
      observe("completed", [
        fields(stored),
        fields(plugin.preferences.peek()),
        Object.fromEntries(keysShown.map((key) => [key, tab.getControlValue(key)])),
      ]);
    } finally {
      plugin.onunload();
    }
  },
});
