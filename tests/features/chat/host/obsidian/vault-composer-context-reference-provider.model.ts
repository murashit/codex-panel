// Each panel remembers its own selection. Switch the foreground panel before closing one to reveal who
// should paint or release the highlight.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement: "Only the foreground panel paints its retained editor selection. Closing a panel releases its own highlight.",
  authority: "Panel ownership and Obsidian editor selection contract",
  limits: "Two retained selections, foreground switches and both owner lifetimes.",
};

export function expectedHistory(refocus: boolean) {
  return [
    { checkpoint: "captured", value: [true, true] },
    { checkpoint: "first", value: ["alpha"] },
    { checkpoint: "second", value: ["beta"] },
    { checkpoint: "first again", value: ["alpha"] },
    { checkpoint: "disposed", value: [] },
    ...(refocus ? [{ checkpoint: "surviving", value: ["beta"] }] : []),
    { checkpoint: "closed", value: [] },
  ];
}

export const definition = {
  id: "selection.editor-ownership",
  law,
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "selection.editor-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "first owner disposal removes both highlights",
      law: "selection.editor-ownership",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "surviving" ? { ...v, value: [] } : v)),
    },
  ],
} satisfies OracleDefinition<boolean>;
