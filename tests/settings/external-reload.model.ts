// An external reload and a local edit affect distinct fields. Track confirmed values per field and compare
// the visible settings and persisted record.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

const law = {
  statement: "Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage.",
  authority: "af7a667e, external settings update contract",
  limits: "An external reload alone, or interleaved with pairs of disjoint UI edits before or after the reload.",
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

export const definition = {
  id: "settings.concurrent-edits",
  law,
  histories: [...orders.flatMap((keys) => [0, 1, 2].map((before) => ({ keys, before }))), { keys: [], before: 0 }],
  model: expectedPreferences,
  check: (_, trace, expected) => differs("completed", "merged", trace, [{ checkpoint: "completed", value: expected }]) ?? pass,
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
} satisfies OracleDefinition<{ keys: Key[]; before: number }>;
