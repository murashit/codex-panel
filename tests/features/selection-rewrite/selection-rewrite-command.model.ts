// A proposal belongs to the selection it was prepared for. Restore or reselect text after invalidation to
// distinguish a fresh target from the retired one.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Rewrite is available for a nonblank selection in an open Markdown note. Changing or replacing the selected file or editing the target retires the proposal permanently. Surrounding edits preserve the chosen occurrence. Reopening Rewrite targets the new selection even if the previous request finishes later.",
  authority: "README selection rewrite and editor invalidation contract",
  limits: "Changes inside or at either edge of the selection, restored text, and replaced or renamed files.",
};

export function expectedHistory(change: string) {
  if (change === "command availability")
    return ["no selection", "whitespace selected", "note text selected", "non-Markdown view", "note closed"].map((checkpoint) => ({
      checkpoint,
      value: { available: checkpoint === "note text selected", dialogOpen: false },
    }));
  if (change === "preferences during rewrite")
    return [
      { checkpoint: "invoke palette command", value: ["rewrite-selection", "Rewrite selection", true] },
      { checkpoint: "plain Enter", value: 0 },
      { checkpoint: "configured shortcut", value: ["updated-model", true] },
      { checkpoint: "unload", value: [false, true] },
    ];
  if (change === "shift repeated occurrence")
    return [
      { checkpoint: "open on chosen occurrence", value: "same" },
      { checkpoint: "mapped selection", value: "same" },
      { checkpoint: "apply to chosen occurrence", value: "same\nsame\n😀REWRITTEN tail" },
    ];
  if (change === "replace Codex environment")
    return [
      { checkpoint: "close the old proposal", value: [false, true] },
      { checkpoint: "new proposal", value: true },
    ];
  if (change === "window unavailable") return [{ checkpoint: "invoke without a window", value: [false, false] }];
  if (change === "long note") return [{ checkpoint: "selected passage and local context", value: [true, true, false] }];
  if (change === "detached editor") return [{ checkpoint: "invoke on detached editor", value: [false, false] }];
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
    "renamed-file",
    "before",
    "after",
    "command availability",
    "supersede success",
    "supersede failure",
    "shift repeated occurrence",
    "detached editor",
    "replace Codex environment",
    "window unavailable",
    "long note",
    "preferences during rewrite",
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
