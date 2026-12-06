import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { OwnerLifetime } from "../../../src/shared/async/owner-lifetime";
import { type Event, expectedSignals } from "./owner-lifetime.model";

const histories: Event[][] = [[]];
for (let i = 0; i < 5; i++)
  for (const prefix of histories.filter((s) => s.length === i)) histories.push([...prefix, "activate"], [...prefix, "dispose"]);
oracleProperty({
  id: "lifetime.retirement",
  owns: ["src/shared/async/owner-lifetime.ts"],
  law: {
    statement: "Disposal permanently aborts the current signal. Only reactivation after disposal creates a new signal.",
    authority: "OwnerLifetime contract; docs/design.md — Which state wins.",
    limits: "One lifetime, all sequences up to five events.",
  },
  histories,
  label: (events: Event[]) => events.join("/") || "initial",
  model: expectedSignals,
  driver(events, observe) {
    const owner = new OwnerLifetime();
    const seen: AbortSignal[] = [];
    const record = (checkpoint: string) => {
      if (!seen.includes(owner.signal)) seen.push(owner.signal);
      observe(checkpoint, [seen.indexOf(owner.signal), seen.map((signal) => signal.aborted)]);
    };
    record("initial");
    for (const event of events) {
      owner[event]();
      record(event);
    }
  },
  check: (_, trace, expected) => differs("owned signals", "lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired signal reactivated",
      law: "lifetime",
      history: { enumerated: "dispose/activate" },
      corrupt: (trace) => [...trace.slice(0, -1), { checkpoint: "activate", value: [0, [false]] }],
    },
  ],
});
