import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const histories = [false, true].flatMap((enabled) =>
  [false, true].flatMap((focused) => [false, true].map((returned) => ({ enabled, focused, returned }))),
);
type History = (typeof histories)[number];
const id = "chat.desktop-notifications";
export const definition = {
  id: "chat.desktop-notifications",
  law: {
    statement:
      "Each new approval and completed turn produces one desktop notification when enabled and Obsidian is unfocused. A focused note suppresses notifications just like a focused chat.",
    authority:
      "Decision by murashit (GitHub murashit), 2026-12-23. One switch controls desktop notifications. Working in another note keeps Obsidian in the foreground.",
    limits:
      "One chat with notification permission granted. Counts notification attempts at delivery. The operating system controls banner display.",
  },
  histories,
  model: ({ enabled, focused, returned }: History) => {
    const first = Number(enabled && !focused);
    const second = Number(enabled && !returned);
    return [
      { checkpoint: "first approval", value: first },
      { checkpoint: "second approval", value: first + second },
      { checkpoint: "completion", value: first + second * 2 },
    ];
  },
  check: (_, trace, expected) => differs("trace", id, trace, expected) ?? pass,
  calibrations: [
    {
      name: "another note receives a banner",
      law: id,
      history: { enumerated: 7 },
      corrupt: () => [
        { checkpoint: "first approval", value: 1 },
        { checkpoint: "second approval", value: 1 },
        { checkpoint: "completion", value: 1 },
      ],
    },
  ],
} satisfies OracleDefinition<History>;
