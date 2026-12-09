// Navigation ends the old transfer’s claim on the composer. Complete it while the current save is pending
// to expose a stale notification or cleared pending flag.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "An attachment save belongs to the draft that started it. An old completion never changes a new draft or reports an error there. The current draft cannot be sent until its own save settles; it keeps later edits on either success or failure.",
  authority: "docs/design.md — composer ownership",
  limits: "One transfer either side of navigation, including return to the same thread.",
};

interface TransferHistory {
  threadId: string;
  edit?: "word" | "line" | "before" | "after";
  outcome: string;
  current: "saved" | "partial" | "rejected";
}

export function expectedTransfers({ current, edit }: TransferHistory) {
  const file = { kind: "image", name: "current", path: "Codex Attachments/current.png", marker: "![[Codex Attachments/current.png]]" };
  const restored = {
    append: "Current draft",
    word: "Current draft follow-up",
    line: "First line\nselected\nLast line follow-up",
    before: "Current ~draft continued follow-up",
    after: "Current draft~ continued follow-up",
  };
  const inserted = {
    append: `Current draft\n${file.marker}`,
    word: `Current \n${file.marker} follow-up`,
    line: `First line\n${file.marker}\nLast line follow-up`,
    before: `Current ~${file.marker}\n continued follow-up`,
    after: `Current \n${file.marker}~ continued follow-up`,
  };
  return [
    { checkpoint: "old transfer", value: [[], true] },
    { checkpoint: "draft before current save", value: [true, []] },
    {
      checkpoint: "current transfer",
      value:
        current === "rejected"
          ? [[], restored[edit ?? "append"], false, [true]]
          : [[file], inserted[edit ?? "append"], false, current === "partial" ? [true] : []],
    },
    ...(edit ? [{ checkpoint: "edit the selected suffix", value: true }] : []),
  ];
}

export const definition = {
  id: "composer.attachment-ownership",
  law,
  histories: [
    ...[
      { threadId: "another-thread", outcome: "resolved" },
      { threadId: "original-thread", outcome: "resolved" },
      { threadId: "another-thread", outcome: "rejected" },
      { threadId: "original-thread", outcome: "rejected" },
    ].flatMap((history) => (["saved", "partial", "rejected"] as const).map((current) => ({ ...history, current }))),
    { threadId: "original-thread", outcome: "resolved", current: "saved", edit: "word" },
    { threadId: "another-thread", outcome: "rejected", current: "rejected", edit: "word" },
    ...(["saved", "rejected"] as const).map((current) => ({
      threadId: "original-thread",
      outcome: "resolved",
      current,
      edit: "line" as const,
    })),
    ...(["before", "after"] as const).flatMap((edit) =>
      (["rejected", "saved"] as const).map((current) => ({
        threadId: "original-thread",
        outcome: "resolved",
        current,
        edit,
      })),
    ),
  ] satisfies TransferHistory[],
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
      name: "late transfer enables sending while the current attachment is still saving",
      law: "ownership",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "old transfer", value: [[], false] }, ...t.slice(1)],
    },
  ],
} satisfies OracleDefinition<TransferHistory>;
