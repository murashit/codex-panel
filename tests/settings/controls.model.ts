import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

const law = {
  statement:
    "Leaving a preference untouched preserves an external update. A focused preference field preserves its edited draft across external changes. Committing saves the chosen field, and reopening shows the saved value. A closed field ignores later edits.",
  authority:
    "A [settings reload](https://github.com/murashit/codex-panel/commit/c72d5b309f8251bea8a3d2ee846f27aa18daee3f) updates an untouched field. If the user has already typed, preserve the draft.",
  limits: "Both blur and Enter commit; IME composition and stale events after unmount.",
};

export const textPreferences = [
  { label: "Codex executable", key: "codexPath", value: "/custom/codex" },
  { label: "Attachment folder", key: "attachmentFolder", value: "Attachments/Chat" },
  { label: "Saved note tags", key: "archiveExportTags", value: "notes, exports" },
  { label: "Saved note filename", key: "archiveExportFilenameTemplate", value: "{{id}}-export.md" },
  { label: "Saved note folder", key: "archiveExportFolderTemplate", value: "Archive/Notes" },
] as const;

export function expectedHistory(history: string) {
  if (history === "leave after reload" || history === "leave untouched during reload" || history === "accept external value with Enter")
    return [{ checkpoint: "after external reload", value: ["external", "external"] }];
  if (history === "choose original while save is queued")
    return [
      { checkpoint: "while saving", value: "next" },
      { checkpoint: "after external reload", value: ["original", "original"] },
    ];
  const preference = textPreferences.find(({ label }) => label === history);
  if (preference)
    return [
      { checkpoint: "focused draft", value: `  ${preference.value}  ` },
      { checkpoint: "saved field", value: [preference.value, true] },
      { checkpoint: "reopened field", value: preference.value },
    ];
  return [
    { checkpoint: "editing", value: [" draft ", []] },
    { checkpoint: "commit", value: ["draft", ["draft"]] },
    ...(history === "blur" ? [{ checkpoint: "unfocused input", value: "external after commit" }] : []),
    { checkpoint: "retired", value: ["draft"] },
  ];
}

export const definition = {
  id: "settings.focused-input",
  law,
  histories: [
    "blur",
    "enter",
    "leave untouched during reload",
    "leave after reload",
    "accept external value with Enter",
    "choose original while save is queued",
    ...textPreferences.map(({ label }) => label),
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "settings.focused-input", trace, expected) ?? pass,
  calibrations: [
    {
      name: "external update replaces focused draft",
      law: "settings.focused-input",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "editing" ? { ...v, value: ["external", []] } : v)),
    },
  ],
} satisfies OracleDefinition<string>;
