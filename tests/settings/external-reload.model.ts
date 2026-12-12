import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

const law = {
  statement:
    "Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage. A rejected save reports its failure and rolls back only its own field; the user can retry it.",
  authority:
    "Reload one preference while a local edit to another is queued. Saving the queued edit must preserve the reloaded value. See [the external edit fix](https://github.com/murashit/codex-panel/commit/af7a667e5c9d4f8aa9b5112b355565155fd90845).",
  limits: "External reload and pairs of disjoint UI edits, including one rejected save before a queued edit.",
};

export const edits = {
  showToolbar: false,
  newConversationsEphemeral: true,
  sendShortcut: "mod-enter",
  scrollThreadFromComposerEdges: true,
  referenceActiveNoteOnSend: true,
  archiveExportEnabled: true,
} as const;
export type Key = keyof typeof edits;
export const starting = {
  showToolbar: true,
  newConversationsEphemeral: false,
  sendShortcut: "enter",
  scrollThreadFromComposerEdges: false,
  referenceActiveNoteOnSend: false,
  archiveExportEnabled: false,
} as const;
export function expectedPreferences({ keys }: { keys: Key[]; before: number }) {
  const completed = { ...starting, ...Object.fromEntries(keys.map((key) => [key, edits[key]])), codexPath: "external-codex" };
  return [completed, completed, completed];
}
const orders: Key[][] = [
  ["showToolbar", "newConversationsEphemeral"],
  ["newConversationsEphemeral", "showToolbar"],
  ["sendShortcut", "referenceActiveNoteOnSend"],
  ["scrollThreadFromComposerEdges", "archiveExportEnabled"],
];

type History = { keys: Key[]; before: number } | { rejected: true };

export const definition = {
  id: "settings.concurrent-edits",
  law,
  histories: [...orders.flatMap((keys) => [0, 1, 2].map((before) => ({ keys, before }))), { keys: [], before: 0 }, { rejected: true }],
  model: (history: History) =>
    "rejected" in history
      ? [
          { checkpoint: "failed edit and queued neighbor", value: { fields: [true, true, true, true, "external"], reported: true } },
          { checkpoint: "successful retry", value: [false, true, false, true, "external"] },
        ]
      : [{ checkpoint: "completed", value: expectedPreferences(history) }],
  check: (_, trace, expected) => differs("completed", "merged", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale storage overwrites UI edit",
      law: "merged",
      history: { enumerated: 0 },
      corrupt: (trace) => [
        {
          checkpoint: "completed",
          value: [
            ...(Array.isArray(trace[0]?.value) ? trace[0].value.slice(0, 1) : []),
            { codexPath: "external-codex", newConversationsEphemeral: true, showToolbar: true },
            { codexPath: "external-codex", newConversationsEphemeral: true, showToolbar: false },
          ],
        },
      ],
    },
  ],
} satisfies OracleDefinition<History>;
