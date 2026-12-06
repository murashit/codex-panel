import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { normalizeSettings, settingsMatchStoredSettings } from "../../src/settings/preferences";
import { customized, expectedSettings } from "./preferences-storage.model";

const legacy = {
  ...customized,
  clipFolder: "Codex Clippings",
  clipFilenameTemplate: "{{title}}.md",
  clipTags: "web, clipping",
  model: "gpt-5.5",
  sandboxMode: "workspace-write",
  hooks: [{ event: "postToolUse" }],
  extraPanelState: { threadId: "thread-1" },
};

oracleProperty({
  id: "settings.storage",
  owns: ["src/settings/preferences.ts#settingsMatchStoredSettings", "src/settings/preferences.ts#normalizeSettings"],
  law: {
    statement: "Save only supported preference fields and skip rewriting only an exact canonical record.",
    authority: "Existing settings preferences round-trip contract.",
    limits: "One fully customized configuration and three persisted forms.",
  },
  histories: ["legacy", "changed", "canonical"] as const,
  model: expectedSettings,
  driver: (form, observe) => {
    const normalized = normalizeSettings(legacy);
    const stored = form === "legacy" ? legacy : form === "changed" ? { ...customized, codexPath: " codex " } : { ...normalized };
    observe("save", [normalized, settingsMatchStoredSettings(stored, normalized)]);
  },
  check: (_, trace, expected) => differs("save", "storage", trace, [{ checkpoint: "save", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "legacy fields accepted",
      law: "storage",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "save", value: [customized, true] }],
    },
  ],
});
