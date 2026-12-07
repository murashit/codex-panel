import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export function expectedHistory(count: number) {
  const indices = Array.from({ length: count }, (_, i) => i);
  return [...indices.map((i) => ({ checkpoint: "open", value: [i + 1, indices.slice(0, i)] })), { checkpoint: "disposed", value: indices }];
}

export const definition = {
  id: "runtime.picker-lifetime",
  law: {
    statement: "Opening a native picker replaces the previous instance. Runtime disposal closes exactly the current picker.",
    authority: "Execution runtime ownership",
    limits: "One to three consecutive opens followed by disposal.",
  },
  histories: [1, 2, 3],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "runtime.picker-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "disposal leaves current picker open",
      law: "runtime.picker-lifetime",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, -1), { checkpoint: "disposed", value: [] }],
    },
  ],
} satisfies OracleDefinition<number>;
