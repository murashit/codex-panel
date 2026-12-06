// @vitest-environment jsdom
import { vi } from "vitest";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import { deferred } from "../support/async";
import { installObsidianDomShims } from "../support/dom";
import { pluginWithLeaves } from "../support/plugin-fixtures";

installObsidianDomShims();

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { expectedPreferences, type Key } from "./external-reload.model";

const orders: Key[][] = [
  ["showToolbar", "newConversationsEphemeral"],
  ["newConversationsEphemeral", "showToolbar"],
];
oracleProperty({
  id: "settings.concurrent-edits",
  owns: ["src/settings/host/tab.obsidian.tsx", "src/main.ts#onExternalSettingsChange"],
  law: {
    statement: "Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage.",
    authority: "af7a667e, external settings update contract",
    limits: "Two disjoint UI edits and one external read in all six orders.",
  },
  histories: orders.flatMap((keys) => [0, 1, 2].map((before) => ({ keys, before }))),
  model: expectedPreferences,
  async driver({ keys, before }, observe) {
    const plugin = await pluginWithLeaves([]);
    const initial = { ...plugin.preferences.peek(), showToolbar: true, newConversationsEphemeral: false };
    const register = vi.spyOn(plugin, "addSettingTab");
    const read = vi.spyOn(plugin, "loadData").mockResolvedValue(initial);
    await plugin.onload();
    try {
      const tab = register.mock.calls[0]?.[0];
      if (!(tab instanceof CodexPanelSettingTab)) throw new Error("Panel settings were not registered");
      const write = vi.spyOn(plugin, "saveData");
      const external = deferred<unknown>();
      read.mockReturnValueOnce(external.promise);
      const reload = plugin.onExternalSettingsChange?.();
      const expected = { ...initial, codexPath: "external-codex", showToolbar: false, newConversationsEphemeral: true };
      const pending: Promise<void>[] = [];
      for (let index = 0; index <= keys.length; index++) {
        if (index === before) {
          external.resolve({ ...initial, codexPath: expected.codexPath });
          await reload;
        }
        const key = keys[index];
        if (key) pending.push(tab.setControlValue(key, expected[key]));
      }
      await Promise.all(pending);

      function fields(value: unknown) {
        if (!value || typeof value !== "object") return null;
        return Object.fromEntries(
          ["codexPath", "showToolbar", "newConversationsEphemeral"].map((k) => [k, (value as Record<string, unknown>)[k]]),
        );
      }
      observe("completed", [fields(write.mock.calls.at(-1)?.[0]), fields(plugin.preferences.peek())]);
    } finally {
      plugin.onunload();
    }
  },
  check: (_, trace, expected) => differs("completed", "merged", trace, [{ checkpoint: "completed", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "stale storage overwrites UI edit",
      law: "merged",
      history: { enumerated: 0 },
      corrupt: () => [
        {
          checkpoint: "completed",
          value: [
            { codexPath: "external-codex", newConversationsEphemeral: true, showToolbar: true },
            { codexPath: "external-codex", newConversationsEphemeral: true, showToolbar: false },
          ],
        },
      ],
    },
  ],
});
