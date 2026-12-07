import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../../support/oracle-definition";

export function expectedHistory(first: boolean) {
  const calls: [string, string, boolean][] = [];
  const row = (checkpoint: string, open: boolean) => ({ checkpoint, value: [open, [...calls]] });
  return [
    row("open", true),
    row("dismissed", false),
    ...[first, !first].map((archive, index) => {
      calls.push(["thread", `turn-${index + 1}`, archive]);
      return row("chosen", false);
    }),
  ];
}

export const definition = {
  id: "stream.fork-menu",
  law: {
    statement:
      "An outside click dismisses the fork menu without forking. Choosing a fork sends the selected turn and archive choice exactly once.",
    authority: "Thread stream fork actions",
    limits: "Two completed turns. Open, dismiss and choose a fork from each answer, with both archive choices in both orders.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "stream.fork-menu", trace, expected) ?? pass,
  calibrations: [
    {
      name: "dismissal dispatches a fork",
      law: "stream.fork-menu",
      history: { enumerated: 0 },
      corrupt: (t) =>
        t.map((entry) => (entry.checkpoint === "dismissed" ? { ...entry, value: [false, [["thread", "turn-1", false]]] } : entry)),
    },
  ],
} satisfies OracleDefinition<boolean>;
