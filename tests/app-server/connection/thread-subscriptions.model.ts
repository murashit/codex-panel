import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Serialize subscription updates across activation and reset. Successful replies converge to current panel demand without extra RPCs.",
  authority:
    "[Subscription handoffs](design.md#subscription-handoffs). A resume reply between owners requires release and a new resume. If the next panel already claimed the thread, the same reply serves that panel. A reset requires fresh confirmation.",
  limits:
    "Two panels and two threads, up to 60 events. Upstream-only interest permits either attachment state. The driver finishes activations, reconciles after failures and delivers successful replies before checking convergence. Exact RPC sequences cover simple handoffs and the four wire scenarios. For all generated interleavings, each request must still have a reason when issued.",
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

function redundantRequest(timeline: string[]) {
  let attached: boolean | undefined = false;
  for (const event of timeline) {
    if (event === "reset" || event === "released") attached = false;
    if (event === "confirmed") attached = true;
    if (event === "upstream" && !attached) attached = undefined;
    if (event === "thread/resume" && attached) return event;
    if (event === "thread/unsubscribe" && attached === false) return event;
  }
  return null;
}

export interface SubscriptionObservation {
  timelines: string[][];
  attached: boolean[];
  violations: string[];
}

export const definition = {
  id: "subscriptions.convergence",
  law,
  histories: {
    arbitrary: fc.oneof({ weight: 8, arbitrary: events }, { weight: 1, arbitrary: fc.constantFrom(...wireHistories) }),
    states: ["owner released before pending resume settles", "resume succeeds after reset"],
    constructed: [
      {
        name: "resume succeeds after reset",
        enters: ["resume succeeds after reset"],
        build: (history) => [
          { kind: "reset" },
          { kind: "interest", panel: 0, thread: "b", mode: "resume" },
          { kind: "complete", slot: 0, success: true },
          ...(Array.isArray(history) ? history.slice(0, 57) : []),
        ],
      },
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
      {
        name: "a new connection needs its own resume",
        history: [
          { kind: "interest", panel: 0, thread: "b", mode: "resume" },
          { kind: "complete", slot: 0, success: true },
          { kind: "reset" },
          { kind: "interest", panel: 0, thread: "b", mode: "resume" },
        ],
      },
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
  reached: (history, trace) => {
    if (!Array.isArray(history)) return [];
    const result = trace[0]?.value as SubscriptionObservation | undefined;
    if (history[0]?.kind === "reset" && result?.timelines[1]?.slice(0, 3).join() === "reset,thread/resume,confirmed")
      return ["resume succeeds after reset"];
    return history[0]?.kind === "interest" &&
      history[0].mode === "resume" &&
      history[1]?.kind === "interest" &&
      history[1].panel === history[0].panel &&
      history[1].thread === history[0].thread &&
      history[1].mode === "none" &&
      history[2]?.kind === "complete" &&
      history[2].success
      ? ["owner released before pending resume settles"]
      : [];
  },
  model: owedSubscriptions,
  check: (history, trace, expected) => {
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
      (Array.isArray(history) ? differs("redundant RPC", "necessity", result?.timelines.map(redundantRequest), [null, null]) : null) ??
      (expected.methods &&
        differs(
          "handoff",
          "handoff",
          result?.timelines.map((events) => events.filter((event) => event.startsWith("thread/"))),
          expected.methods,
        )) ??
      pass
    );
  },
  calibrations: [
    {
      name: "a successful resume is repeated in the replacement connection",
      law: "necessity",
      history: { fixed: "a new connection needs its own resume" },
      corrupt: () => [
        {
          checkpoint: "transport",
          value: {
            violations: [],
            attached: [false, true],
            timelines: [[], ["thread/resume", "confirmed", "reset", "thread/resume", "confirmed", "thread/resume"]],
          },
        },
      ],
    },
    {
      name: "one owner causes two sequential resume requests",
      law: "handoff",
      history: { fixed: "single resumable owner" },
      corrupt: () => [
        {
          checkpoint: "transport",
          value: { violations: [], attached: [false, true], timelines: [[], ["thread/resume", "thread/resume"]] },
        },
      ],
    },
    {
      name: "resumable owner lost its subscription",
      law: "demand",
      history: { fixed: "release-first / claim-second / resume-reply" },
      corrupt: () => [{ checkpoint: "transport", value: { violations: [], attached: [false, false], timelines: [] } }],
    },
    {
      name: "handoff lost the release between panel owners",
      law: "handoff",
      history: { fixed: "release-first / resume-reply / claim-second with reconciliation" },
      corrupt: () => [{ checkpoint: "transport", value: { violations: [], attached: [true, false], timelines: [["thread/resume"], []] } }],
    },
  ],
} satisfies OracleDefinition<History, ReturnType<typeof owedSubscriptions>>;
