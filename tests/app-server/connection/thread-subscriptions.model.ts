// Panel demand can change while a resume or unsubscribe awaits its reply. Once outstanding calls settle,
// compare attachment with the owners still interested.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Serialize subscription updates across activation and reset. Successful replies converge to current panel demand without extra RPCs.",
  authority: "Thread subscription interleavings and six two-panel handoffs in the merged subscription contract.",
  limits: "Two panels, two thread IDs, at most 60 generated events, upstream-only interest permits either attachment state.",
};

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
export const wireHistories = ["created without a panel", "spawn already attached", "child interaction", "completed child item"] as const;
type WireHistory = (typeof wireHistories)[number];
export type History = Event[] | WireHistory;

export const handoffs = eventOrders("release-first", "claim-second", "resume-reply").map(({ order }) => {
  const steps: Record<Handoff, Event> = {
    "release-first": { kind: "interest", panel: 0, thread: "a", mode: "none" },
    "claim-second": { kind: "interest", panel: 1, thread: "a", mode: "resume" },
    "resume-reply": { kind: "complete", slot: 0, success: true },
  };
  return {
    name: order.join(" / "),
    history: [{ kind: "interest", panel: 0, thread: "a", mode: "resume" }, ...order.map((event) => steps[event])] satisfies History,
  };
});

export function owedSubscriptions(events: History) {
  if (typeof events === "string") {
    const resumes = events === "child interaction" || events === "completed child item";
    return { required: [false, false], methods: [[...(resumes ? ["thread/resume"] : []), "thread/unsubscribe"], []] };
  }
  const interest = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "reset") interest.clear();
    if (event.kind === "interest") interest.set(`${event.panel}/${event.thread}`, event.mode);
  }
  const required = ["a", "b"].map((thread) => {
    const modes = [0, 1].map((panel) => interest.get(`${panel}/${thread}`) ?? "none");
    return modes.includes("resume") ? true : modes.every((mode) => mode === "none") ? false : null;
  });
  return { required, methods: expectedMethods(events) };
}

// A completed slot addresses the shared pending queue. Only prescribe an exact
// per-thread trace when that choice is independent of cross-thread scheduling.
function expectedMethods(events: Event[]) {
  const threads = new Set(events.flatMap((event) => (event.kind === "interest" ? [event.thread] : [])));
  if (
    events.some(
      (event) =>
        event.kind !== "reconcile" &&
        !(event.kind === "interest" && event.mode !== "upstream") &&
        !(event.kind === "complete" && event.success && threads.size <= 1),
    )
  )
    return null;
  return ["a", "b"].map((thread) => {
    const owners = new Set<number>();
    const methods: string[] = [];
    let attached = false;
    let pending = false;
    function reconcile() {
      const wanted = owners.size > 0;
      if (pending || attached === wanted) return;
      methods.push(wanted ? "thread/resume" : "thread/unsubscribe");
      pending = true;
    }
    for (const event of events) {
      if (event.kind === "interest" && event.thread === thread) {
        if (event.mode === "none") owners.delete(event.panel);
        else owners.add(event.panel);
      }
      if (event.kind === "complete" && pending) {
        attached = !attached;
        pending = false;
      }
      reconcile();
    }
    if (pending) {
      attached = !attached;
      pending = false;
      reconcile();
    }
    return methods;
  });
}

export interface SubscriptionObservation {
  methods: string[][];
  attached: boolean[];
  violations: string[];
}

export const definition = {
  id: "subscriptions.convergence",
  law,
  histories: {
    arbitrary: fc.oneof({ weight: 8, arbitrary: events }, { weight: 1, arbitrary: fc.constantFrom(...wireHistories) }),
    states: ["owner released before pending resume settles"],
    constructed: [
      {
        name: "owner released before pending resume settles",
        enters: ["owner released before pending resume settles"],
        build: (history) => [
          { kind: "interest", panel: 0, thread: "a", mode: "resume" },
          { kind: "interest", panel: 0, thread: "a", mode: "none" },
          { kind: "complete", slot: 0, success: true },
          ...(Array.isArray(history) ? history.slice(0, 57) : []),
        ],
      },
    ],
    runs: 200,
    fixedSeeds: [20261206],
    fixed: [
      ...wireHistories.map((history) => ({ name: history, history })),
      {
        name: "failed resume awaits renewed demand",
        history: [
          { kind: "interest", panel: 0, thread: "a", mode: "resume" },
          { kind: "complete", slot: 0, success: false },
        ],
      },
      {
        name: "a passive observer does not cancel another panel’s pending recovery",
        history: [
          { kind: "interest", panel: 0, thread: "a", mode: "resume" },
          { kind: "complete", slot: 0, success: false },
          { kind: "interest", panel: 1, thread: "a", mode: "upstream" },
          { kind: "complete", slot: 0, success: true },
        ],
      },
      {
        name: "creation finishes after its last panel leaves",
        history: [
          { kind: "activate", thread: null },
          { kind: "interest", panel: 0, thread: "a", mode: "upstream" },
          { kind: "record", thread: "a", retired: false },
          { kind: "interest", panel: 0, thread: "a", mode: "none" },
          { kind: "finish", slot: 0 },
        ],
      },
      {
        name: "last panel leaves a thread attached by the server",
        history: [
          { kind: "interest", panel: 0, thread: "a", mode: "upstream" },
          { kind: "interest", panel: 0, thread: "a", mode: "none" },
        ],
      },
      ...handoffs,
      ...handoffs.map(({ name, history }) => ({
        name: `${name} with reconciliation`,
        history: history.flatMap((event): Event[] => [event, { kind: "reconcile" }]),
      })),
      { name: "single resumable owner", history: [{ kind: "interest", panel: 0, thread: "b", mode: "resume" }] },
    ],
  },
  reached: (history) =>
    Array.isArray(history) &&
    history[0]?.kind === "interest" &&
    history[0].mode === "resume" &&
    history[1]?.kind === "interest" &&
    history[1].panel === history[0].panel &&
    history[1].thread === history[0].thread &&
    history[1].mode === "none" &&
    history[2]?.kind === "complete" &&
    history[2].success
      ? ["owner released before pending resume settles"]
      : [],
  model: owedSubscriptions,
  check: (_history, trace, expected) => {
    const result = trace[0]?.value as SubscriptionObservation | undefined;
    return (
      differs(
        "trace",
        "transport",
        trace.map((entry) => entry.checkpoint),
        ["transport"],
      ) ??
      differs("protocol", "transport", result?.violations, []) ??
      differs(
        "attachment",
        "demand",
        result?.attached.map((actual, index) => (expected.required[index] === null ? null : actual)),
        expected.required,
      ) ??
      (expected.methods && differs("handoff", "handoff", result?.methods, expected.methods)) ??
      pass
    );
  },
  calibrations: [
    {
      name: "one owner causes two sequential resume requests",
      law: "handoff",
      history: { fixed: "single resumable owner" },
      corrupt: () => [
        { checkpoint: "transport", value: { violations: [], attached: [false, true], methods: [[], ["thread/resume", "thread/resume"]] } },
      ],
    },
    {
      name: "resumable owner lost its subscription",
      law: "demand",
      history: { fixed: "release-first / claim-second / resume-reply" },
      corrupt: () => [{ checkpoint: "transport", value: { violations: [], attached: [false, false], methods: [] } }],
    },
    {
      name: "handoff lost the release between panel owners",
      law: "handoff",
      history: { fixed: "release-first / resume-reply / claim-second with reconciliation" },
      corrupt: () => [{ checkpoint: "transport", value: { violations: [], attached: [true, false], methods: [["thread/resume"], []] } }],
    },
  ],
} satisfies OracleDefinition<History, ReturnType<typeof owedSubscriptions>>;
