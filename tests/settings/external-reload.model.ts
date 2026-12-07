import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../support/oracle-definition";

export type Key = "showToolbar" | "newConversationsEphemeral";
const completed = { codexPath: "external-codex", showToolbar: false, newConversationsEphemeral: true };
export function expectedPreferences() {
  return [completed, completed];
}

const orders: Key[][] = [
  ["showToolbar", "newConversationsEphemeral"],
  ["newConversationsEphemeral", "showToolbar"],
];

export const definition = {
  id: "settings.concurrent-edits",
  law: {
    statement: "Concurrent external reload and local edits to distinct preferences preserve every confirmed field in memory and storage.",
    authority: "af7a667e, external settings update contract",
    limits: "Two disjoint UI edits and one external read in all six orders.",
  },
  histories: orders.flatMap((keys) => [0, 1, 2].map((before) => ({ keys, before }))),
  model: expectedPreferences,
  check: (_, trace, expected) => differs("completed", "merged", trace, [{ checkpoint: "completed", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "stale storage overwrites UI edit",
      law: "merged",
      history: { enumerated: 0 },
      corrupt: () => [
        {
          checkpoint: "completed",
          value: [
            { codexPath: "external-codex", newConversationsEphemeral: true, showToolbar: true },
            { codexPath: "external-codex", newConversationsEphemeral: true, showToolbar: false },
          ],
        },
      ],
    },
  ],
} satisfies OracleDefinition<{ keys: Key[]; before: number }>;
