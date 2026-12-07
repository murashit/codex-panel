import { oracleProperty } from "@tanstack/oracles";
import { normalizeSettings, settingsMatchStoredSettings } from "../../src/settings/preferences";
import { customized, definition } from "./preferences-storage.model";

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
  ...definition,
  owns: ["src/settings/preferences.ts#settingsMatchStoredSettings", "src/settings/preferences.ts#normalizeSettings"],
  driver: (form, observe) => {
    const normalized = normalizeSettings(legacy);
    const stored = form === "legacy" ? legacy : form === "changed" ? { ...customized, codexPath: " codex " } : { ...normalized };
    observe("save", [normalized, settingsMatchStoredSettings(stored, normalized)]);
  },
});
