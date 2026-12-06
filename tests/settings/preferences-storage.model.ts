export const customized = {
  codexPath: "/usr/local/bin/codex",
  threadNamingModel: "naming-model",
  threadNamingEffort: "low",
  rewriteSelectionModel: "rewrite-model",
  rewriteSelectionEffort: "minimal",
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

export function expectedSettings(form: string) {
  return [customized, form === "canonical"];
}
