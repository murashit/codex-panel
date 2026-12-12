import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Rewrite is available for a nonblank selection in an open Markdown note. Changing or replacing the selected file or editing the target retires the proposal permanently. Surrounding edits preserve the chosen occurrence. Reopening Rewrite targets the new selection even if the previous request finishes later.",
  authority:
    "While previewing a [rewrite](../README.md#connect-your-notes-and-codex), editing the preceding paragraph moves the target but leaves the proposal applicable. Editing the selected words invalidates the proposal even after undo.",
  limits:
    "Changes inside or at either edge of the selection, restored text, replaced or renamed files, and closing a proposal on environment replacement or plugin unload.",
};

export function expectedHistory(change: string) {
  if (change === "command availability")
    return ["no selection", "whitespace selected", "note text selected", "non-Markdown view", "note closed"].map((checkpoint) => ({
      checkpoint,
      value: { available: checkpoint === "note text selected", dialogOpen: false },
    }));
  if (change === "shift repeated occurrence")
    return [
      { checkpoint: "open on chosen occurrence", value: "same" },
      { checkpoint: "mapped selection", value: "same" },
      { checkpoint: "apply to chosen occurrence", value: "same\nsame\n😀REWRITTEN tail" },
    ];
  if (change === "plugin unload") return [{ checkpoint: "unload", value: [false, false, true] }];
  if (change === "replace Codex environment")
    return [
      { checkpoint: "close the old proposal", value: [false, true] },
      { checkpoint: "new proposal", value: true },
    ];
  if (change === "window unavailable") return [{ checkpoint: "invoke without a window", value: [false, false] }];
  if (change === "detached editor" || change === "editor association missing") return [{ checkpoint: change, value: [false, false] }];
  if (change.startsWith("supersede "))
    return [
      { checkpoint: "reopen on another selection", value: [true, 1] },
      { checkpoint: "apply after stale generation settles", value: ["First. Fresh rewrite.", false] },
    ];
  const opened = { checkpoint: "invoke Rewrite", value: true };
  if (change === "before" || change === "after")
    return [
      opened,
      {
        checkpoint: "apply to shifted target",
        value: change === "before" ? "Keep this. Rewritten sentence." : "Rewritten sentence. Keep this.",
      },
    ];
  return [
    opened,
    { checkpoint: "invalid", value: [change === "changed" ? "Edited this sentence." : "Revise this sentence.", true, 1, true, true] },
    { checkpoint: "new selection", value: [2, true] },
    { checkpoint: "apply", value: ["Recovered rewrite.", false] },
  ];
}

export const definition = {
  id: "rewrite.editor-target",
  law,
  histories: [
    "changed",
    "restored",
    "replaced-file",
    "returned-to-file",
    "renamed-file",
    "before",
    "after",
    "command availability",
    "supersede success",
    "supersede failure",
    "shift repeated occurrence",
    "detached editor",
    "editor association missing",
    "replace Codex environment",
    "window unavailable",
    "plugin unload",
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "rewrite.editor-target", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale proposal edits a restored selection",
      law: "rewrite.editor-target",
      history: { enumerated: 1 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "invalid", value: ["Rewritten sentence.", true, 1, true, true] }, ...t.slice(2)],
    },
  ],
} satisfies OracleDefinition<string>;
