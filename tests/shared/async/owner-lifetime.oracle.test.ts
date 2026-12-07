import { oracleProperty } from "@tanstack/oracles";
import { OwnerLifetime } from "../../../src/shared/async/owner-lifetime";
import { definition } from "./owner-lifetime.model";

oracleProperty({
  ...definition,
  owns: ["src/shared/async/owner-lifetime.ts"],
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
});
