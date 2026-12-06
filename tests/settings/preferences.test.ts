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
    expect(
      normalizeSettings({
        codexPath: " /opt/codex ",
        attachmentFolder: " Files/Codex ",
        archiveExportFolderTemplate: " Exports ",
        archiveExportFilenameTemplate: " {{title}}.md ",
        archiveExportTags: ' #codex, "archive" ',
      }),
    ).toMatchObject({
      codexPath: "/opt/codex",
      attachmentFolder: "Files/Codex",
      archiveExportFolderTemplate: "Exports",
      archiveExportFilenameTemplate: "{{title}}.md",
      archiveExportTags: '#codex, "archive"',
    });
  });

  it.each(["   ", 1])("recovers empty or malformed export and path settings", (invalid) => {
    expect(
      normalizeSettings({
        codexPath: invalid,
        attachmentFolder: invalid,
        archiveExportEnabled: "yes",
        archiveExportFolderTemplate: invalid,
        archiveExportFilenameTemplate: invalid,
        archiveExportTags: invalid,
      }),
    ).toMatchObject({
      codexPath: "codex",
      attachmentFolder: "Codex Attachments",
      archiveExportEnabled: false,
      archiveExportFolderTemplate: "Codex Archives",
      archiveExportFilenameTemplate: "{{date}} {{time}} {{title}} {{shortId}}.md",
      archiveExportTags: "",
    });
  });
});
