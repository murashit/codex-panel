import { describe, expect, it } from "vitest";

import { normalizeSettings } from "../../src/settings/preferences";

describe("settings preferences", () => {
  it.each([null, {}, { showToolbar: "no", newConversationsEphemeral: "true", sendShortcut: "invalid" }])(
    "loads safe defaults for missing or malformed controls",
    (stored) => {
      expect(normalizeSettings(stored)).toMatchObject({ showToolbar: true, newConversationsEphemeral: false, sendShortcut: "enter" });
    },
  );

  it.each([
    ["threadNamingModel", "threadNamingEffort"],
    ["rewriteSelectionModel", "rewriteSelectionEffort"],
  ] as const)("trims %s and preserves custom %s names", (model, effort) => {
    expect(normalizeSettings({ [model]: " gpt-5.4-mini ", [effort]: "custom" })).toMatchObject({
      [model]: "gpt-5.4-mini",
      [effort]: "custom",
    });
    expect(normalizeSettings({ [model]: 1 })[model]).toBeNull();
  });

  it("trims stored paths, templates and tags", () => {
    const expected = {
      codexPath: "/opt/codex",
      attachmentFolder: "Files/Codex",
      archiveExportFolderTemplate: "Exports",
      archiveExportFilenameTemplate: "{{title}}.md",
      archiveExportTags: '#codex, "archive"',
    };
    const padded = Object.fromEntries(Object.entries(expected).map(([key, value]) => [key, ` ${value} `]));
    expect(normalizeSettings(padded)).toMatchObject(expected);
  });

  it.each(["   ", 1])("recovers empty or malformed export and path settings", (invalid) => {
    const expected = {
      codexPath: "codex",
      attachmentFolder: "Codex Attachments",
      archiveExportEnabled: false,
      archiveExportFolderTemplate: "Codex Archives",
      archiveExportFilenameTemplate: "{{date}} {{time}} {{title}} {{shortId}}.md",
      archiveExportTags: "",
    };
    const malformed = Object.fromEntries(Object.keys(expected).map((key) => [key, invalid]));
    expect(normalizeSettings({ ...malformed, archiveExportEnabled: "yes" })).toMatchObject(expected);
  });
});
