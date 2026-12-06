import { isDeepStrictEqual } from "node:util";
import * as fc from "fast-check";
import { eventOrders } from "../../support/event-orders";

const thread = fc.constantFrom("a", "b");
export const events = fc.array(
  fc.oneof(
    fc.record({
      kind: fc.constant("interest"),
      panel: fc.integer({ min: 0, max: 1 }),
      thread,
      mode: fc.constantFrom("none", "upstream", "resume"),
    }),
    fc.record({ kind: fc.constant("complete"), slot: fc.nat(9), success: fc.boolean() }),
    fc.record({ kind: fc.constant("activate"), thread: fc.option(thread, { nil: null }) }),
    fc.record({ kind: fc.constant("finish"), slot: fc.nat(9) }),
    fc.record({ kind: fc.constant("record"), thread, retired: fc.boolean() }),
    fc.record({ kind: fc.constant("reset") }),
    fc.record({ kind: fc.constant("reconcile") }),
  ),
  { maxLength: 60, size: "max" },
);

export type Event = (typeof events extends fc.Arbitrary<infer Sequence> ? Sequence : never)[number];

type Handoff = "release-first" | "claim-second" | "resume-reply";
export type History = Event[];

export const handoffs = eventOrders("release-first", "claim-second", "resume-reply").map(({ order }) => {
  const steps: Record<Handoff, Event> = {
    "release-first": { kind: "interest", panel: 0, thread: "a", mode: "none" },
    "claim-second": { kind: "interest", panel: 1, thread: "a", mode: "resume" },
    "resume-reply": { kind: "complete", slot: 0, success: true },
  };
  return {
    name: order.join(" / "),
    order,
    history: [{ kind: "interest", panel: 0, thread: "a", mode: "resume" }, ...order.map((event) => steps[event])] satisfies History,
  };
});

export function owedSubscriptions(events: History) {
  const handoff = handoffs.find((plan) => isDeepStrictEqual(plan.history, events))?.order;
  const interest = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "reset") interest.clear();
    if (event.kind === "interest") interest.set(`${event.panel}/${event.thread}`, event.mode);
  }
  const required = ["a", "b"].map((thread) => {
    const modes = [0, 1].map((panel) => interest.get(`${panel}/${thread}`) ?? "none");
    return modes.includes("resume") ? true : modes.every((mode) => mode === "none") ? false : null;
  });
  // With only positive demand and reconciliations each thread needs exactly
  // its first resume, regardless of how many panels repeat the request.
  const resumeOnly = events.every((event) => event.kind === "reconcile" || (event.kind === "interest" && event.mode === "resume"));
  const threads = new Set(events.flatMap((event) => (event.kind === "interest" ? [event.thread] : [])));
  const methods = resumeOnly
    ? Array.from(threads, () => "thread/resume")
    : handoff
      ? handoff.at(-1) === "claim-second"
        ? ["thread/resume", "thread/unsubscribe", "thread/resume"]
        : ["thread/resume"]
      : null;
  return { required, methods };
}
