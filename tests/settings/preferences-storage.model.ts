import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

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

export const definition = {
  id: "settings.storage",
  law: {
    statement: "Save only supported preference fields and skip rewriting only an exact canonical record.",
    authority: "Existing settings preferences round-trip contract.",
    limits: "One fully customized configuration and three persisted forms.",
  },
  histories: ["legacy", "changed", "canonical"] as const,
  model: expectedSettings,
  check: (_, trace, expected) => differs("save", "storage", trace, [{ checkpoint: "save", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "legacy fields accepted",
      law: "storage",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "save", value: [customized, true] }],
    },
  ],
} satisfies OracleDefinition<string>;
