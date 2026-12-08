// A page can return after the live thread advanced. Inspect both the pagination cursor and the visible
// answer when the older result arrives.
import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../../../support/event-orders";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "A stale history page cannot publish its cursor, report an obsolete failure, or displace a live completion. After a refresh fails, the reader can retry the older page without losing their place.",
  authority: "Conversation history and refresh contract",
  limits:
    "All orders of two successful replies and a live completion, plus both orders of an older page failure and a refresh failure before retry.",
};

type History = { order: readonly ("first" | "latest" | "live")[] } | { failures: readonly ("older" | "refresh")[] };
export function expectedHistory(history: History) {
  if ("failures" in history) {
    let reported = false;
    return [
      ...history.failures.map((event) => {
        reported ||= event === "refresh";
        return { checkpoint: event, value: { messages: reported ? ["Refresh failed"] : [], reading: ["Hello"], jumped: false } };
      }),
      { checkpoint: "retried older page", value: { messages: ["Refresh failed"], reading: ["Earlier note", "Hello"], jumped: false } },
    ];
  }
  const { order } = history;
  let published = false;
  let completed = false;
  return order.map((checkpoint) => {
    published ||= checkpoint === "latest";
    completed ||= checkpoint === "live";
    return {
      checkpoint,
      value: {
        latestPageShown: published,
        cursor: published ? "latest" : null,
        loading: !published,
        rows: [...(published ? [["page", "latest"]] : []), ...(completed ? [["answer", "Hello"]] : [])],
      },
    };
  });
}

export const definition = {
  id: "history.refresh",
  law,
  histories: [
    ...eventOrders("first", "latest", "live"),
    { failures: ["older", "refresh"] as const },
    { failures: ["refresh", "older"] as const },
  ],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "history.refresh", trace, expected) ?? pass,
  calibrations: [
    {
      name: "obsolete page temporarily removes the live answer",
      law: "history.refresh",
      history: { enumerated: 4 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "first" ? { ...entry, value: { cursor: null, loading: true, rows: [] } } : entry)),
    },
    {
      name: "stale refresh publishes an old cursor",
      law: "history.refresh",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((e) => (e.checkpoint === "first" ? { ...e, value: { cursor: "first", loading: false, rows: [] } } : e)),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
