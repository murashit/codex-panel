import { expect, it } from "vitest";
import { normalizeSettings, settingsMatchStoredSettings } from "../../src/settings/preferences";

const customized = {
  codexPath: "/usr/local/bin/codex",
  threadNamingModel: "naming-model",
  threadNamingEffort: "low",
  rewriteSelectionModel: "rewrite-model",
  rewriteSelectionEffort: "minimal",
  desktopNotifications: true,
  showToolbar: false,
  newConversationsEphemeral: true,
  sendShortcut: "mod-enter",
  scrollThreadFromComposerEdges: true,
  referenceActiveNoteOnSend: true,
  attachmentFolder: "Codex Uploads",
  archiveExportEnabled: true,
  archiveExportFolderTemplate: "Codex Archives/{{date}}",
  archiveExportFilenameTemplate: "{{title}} {{shortId}}.md",
  archiveExportTags: "codex, archive",
};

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

it("preserves supported preferences when migrating a legacy record", () => {
  const normalized = normalizeSettings(legacy);
  expect(normalized).toEqual(customized);
  expect(settingsMatchStoredSettings(legacy, normalized)).toBe(false);
  expect(settingsMatchStoredSettings({ ...normalized, codexPath: " codex " }, normalized)).toBe(false);
  expect(settingsMatchStoredSettings({ ...normalized }, normalized)).toBe(true);
  expect(normalizeSettings(normalized)).toEqual(customized);
});
