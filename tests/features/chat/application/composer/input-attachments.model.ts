import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedTransfers() {
  const file = { kind: "image", name: "current", path: "Codex Attachments/current.png", marker: "![[Codex Attachments/current.png]]" };
  return [
    { checkpoint: "old transfer", value: [[], true] },
    { checkpoint: "draft before current save", value: [true, []] },
    { checkpoint: "current transfer", value: [[file], `Current draft\n${file.marker}`, false, []] },
  ];
}

export const definition = {
  id: "composer.attachment-ownership",
  law: {
    statement: "After navigation only the current draft's attachment may populate the draft, settle its pending flag or notify an error.",
    authority: "docs/design.md — composer ownership",
    limits: "One transfer either side of navigation, including return to the same thread.",
  },
  histories: [
    { threadId: "another-thread", outcome: "resolved" },
    { threadId: "original-thread", outcome: "resolved" },
    { threadId: "another-thread", outcome: "rejected" },
    { threadId: "original-thread", outcome: "rejected" },
  ],
  model: expectedTransfers,
  check: (_, trace, expected) => differs("draft", "ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "old save changes the pending draft text",
      law: "ownership",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "draft before current save" ? { ...entry, value: [false, []] } : entry)),
    },
    {
      name: "late transfer clears pending",
      law: "ownership",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "old transfer", value: [[], false] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<{ threadId: string; outcome: string }>;
