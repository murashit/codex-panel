import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../support/oracle-definition";

export type Event = "activate" | "dispose";
export function expectedSignals(events: readonly Event[]) {
  const aborted = [false];
  return ["initial", ...events].map((event) => {
    if (event === "dispose") aborted[aborted.length - 1] = true;
    if (event === "activate" && aborted.at(-1)) aborted.push(false);
    return { checkpoint: event, value: [aborted.length - 1, [...aborted]] };
  });
}

const histories: Event[][] = [[]];

for (let i = 0; i < 5; i++)
  for (const prefix of histories.filter((s) => s.length === i)) histories.push([...prefix, "activate"], [...prefix, "dispose"]);

export const definition = {
  id: "lifetime.retirement",
  law: {
    statement: "Disposal permanently aborts the current signal. Only reactivation after disposal creates a new signal.",
    authority: "OwnerLifetime contract; docs/design.md — Which state wins.",
    limits: "One lifetime, all sequences up to five events.",
  },
  histories,
  label: (events: Event[]) => events.join("/") || "initial",
  model: expectedSignals,
  check: (_, trace, expected) => differs("owned signals", "lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired signal reactivated",
      law: "lifetime",
      history: { enumerated: "dispose/activate" },
      corrupt: (trace) => [...trace.slice(0, -1), { checkpoint: "activate", value: [0, [false]] }],
    },
  ],
} satisfies OracleDefinition<Event[]>;
