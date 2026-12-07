import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory() {
  return [{ checkpoint: "retired", value: [0, 0] }];
}

export const definition = {
  id: "goal.widget-lifetime",
  law: {
    statement: "Removing the host retires pointer actions before the next Preact effect flush.",
    authority: "Goal editing and expansion widget lifetime",
    limits: "Both editing and expanded read-only presentations.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "goal.widget-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired callback dismissed draft",
      law: "goal.widget-lifetime",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "retired", value: [1, 0] }],
    },
  ],
} satisfies OracleDefinition;
