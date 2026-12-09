// Each panel remembers its own selection. Switch the foreground panel before closing one to reveal who
// should paint or release the highlight.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Only the foreground panel paints its retained editor selection. Hiding, releasing, or closing one panel’s selection never clears the foreground selection of another.",
  authority: "Panel ownership and Obsidian editor selection contract",
  limits: "Two retained selections in one editor, foreground switches, enabling and releasing a retention, and closing either panel first.",
};

type History = "refocus survivor" | "close both" | "release background" | "close background";

export function expectedHistory(history: History) {
  return [
    { checkpoint: "captured", value: [true, true] },
    { checkpoint: "first", value: ["alpha"] },
    { checkpoint: "second", value: ["beta"] },
    { checkpoint: "first again", value: ["alpha"] },
    ...(history === "close background" || history === "release background"
      ? [
          { checkpoint: "background hidden", value: ["alpha"] },
          { checkpoint: "background enabled", value: ["alpha"] },
          { checkpoint: "background gone", value: ["alpha"] },
          { checkpoint: "foreground hidden", value: [] },
          { checkpoint: "foreground enabled", value: ["alpha"] },
        ]
      : [{ checkpoint: "disposed", value: [] }, ...(history === "refocus survivor" ? [{ checkpoint: "surviving", value: ["beta"] }] : [])]),
    { checkpoint: "closed", value: [] },
  ];
}

export const definition = {
  id: "selection.editor-ownership",
  law,
  histories: ["refocus survivor", "close both", "release background", "close background"] as const,
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "selection.editor-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "first owner disposal removes both highlights",
      law: "selection.editor-ownership",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "surviving" ? { ...v, value: [] } : v)),
    },
    {
      name: "closing the background panel removes the foreground decoration",
      law: "selection.editor-ownership",
      history: { enumerated: 3 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "background gone" ? { ...entry, value: [] } : entry)),
    },
  ],
} satisfies OracleDefinition<History>;
