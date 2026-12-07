// @vitest-environment jsdom

import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import type { CodexPanelSettings } from "../../src/settings/preferences";
import { installObsidianDomShims } from "../support/dom";
import { pluginWithLeaves } from "../support/plugin-fixtures";
import { definition, type Key } from "./external-reload.model";

installObsidianDomShims();

oracleProperty({
  ...definition,
  owns: ["src/settings/host/tab.obsidian.tsx", "src/main.ts#onExternalSettingsChange"],
  async driver({ keys, before }, observe) {
    const plugin = await pluginWithLeaves([]);
    let stored = { ...plugin.preferences.peek(), showToolbar: true, newConversationsEphemeral: false };
    const register = vi.spyOn(plugin, "addSettingTab");
    vi.spyOn(plugin, "loadData").mockImplementation(async () => ({ ...stored }));
    vi.spyOn(plugin, "saveData").mockImplementation(async (settings: CodexPanelSettings) => {
      stored = { ...settings };
    });
    await plugin.onload();
    try {
      const tab = register.mock.calls[0]?.[0];
      if (!(tab instanceof CodexPanelSettingTab)) throw new Error("Panel settings were not registered");
      const values = { showToolbar: false, newConversationsEphemeral: true };
      const edit = (key: Key) => tab.setControlValue(key, values[key]);
      await Promise.all(keys.slice(0, before).map(edit));

      stored = { ...stored, codexPath: "external-codex" };
      const reload = plugin.onExternalSettingsChange();
      await Promise.all([reload, ...keys.slice(before).map(edit)]);

      const fields = ({ codexPath, showToolbar, newConversationsEphemeral }: CodexPanelSettings) => ({
        codexPath,
        showToolbar,
        newConversationsEphemeral,
      });
      observe("completed", [fields(stored), fields(plugin.preferences.peek())]);
    } finally {
      plugin.onunload();
    }
  },
});
