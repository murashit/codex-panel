// Opening a list with no reply yet and opening an empty catalog give the user different information.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

export const definition = {
  id: "threads.initial-list",
  law: {
    statement: "The open threads view shows loading until the first catalog reply, then shows the returned rows or the empty state.",
    authority: "Thread list display on opening the view",
    limits: "A successful first read while the same view stays open.",
  },
  histories: [[], ["First thread"]],
  model: (titles: string[]) => [
    { checkpoint: "pending", value: { loading: true, empty: false, titles: [] } },
    { checkpoint: "resolved", value: { loading: false, empty: titles.length === 0, titles } },
  ],
  check: (_, trace, expected) => differs("trace", "threads.initial-list", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a populated reply renders as empty",
      law: "threads.initial-list",
      history: { enumerated: 1 },
      corrupt: (trace) => [...trace.slice(0, 1), { checkpoint: "resolved", value: { loading: false, empty: true, titles: [] } }],
    },
  ],
} satisfies OracleDefinition<string[]>;
