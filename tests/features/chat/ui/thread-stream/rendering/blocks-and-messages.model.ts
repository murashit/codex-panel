import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../../support/oracle-definition";

export function expectedHistory(first: boolean) {
  const calls: [string, string, boolean][] = [];
  const row = (checkpoint: string, open: boolean) => ({ checkpoint, value: [!open, open, [...calls]] });
  return [
    row("initial", false),
    row("open", true),
    row("dismissed", false),
    ...[first, !first].map((archive) => {
      calls.push(["thread", "turn-1", archive]);
      return row("chosen", false);
    }),
  ];
}

export const definition = {
  id: "stream.fork-menu",
  law: {
    statement:
      "An open fork menu replaces copy. Outside dismissal sends nothing; each committed choice forks the selected turn exactly once.",
    authority: "Thread stream fork actions",
    limits: "Open, dismiss and reopen with both fork choices in both orders.",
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
        t.map((entry) => (entry.checkpoint === "dismissed" ? { ...entry, value: [true, false, [["thread", "turn-1", false]]] } : entry)),
    },
  ],
} satisfies OracleDefinition<boolean>;
