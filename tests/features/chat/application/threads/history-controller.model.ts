import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../../../support/event-orders";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory({ order }: { order: readonly ("first" | "latest" | "live")[] }) {
  let published = false;
  return [
    ...order.map((checkpoint) => {
      published ||= checkpoint === "latest";
      return { checkpoint, value: [published ? "latest" : null, !published] };
    }),
    {
      checkpoint: "rows",
      value: [
        ["page", "latest"],
        ["answer", "Hello"],
      ],
    },
  ];
}

export const definition = {
  id: "history.refresh",
  law: {
    statement: "A stale history page cannot publish its cursor or displace a live completion.",
    authority: "Conversation history and refresh contract",
    limits: "All orders of two replies and one live completion.",
  },
  histories: eventOrders("first", "latest", "live"),
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "history.refresh", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale refresh publishes an old cursor",
      law: "history.refresh",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((e) => (e.checkpoint === "first" ? { ...e, value: ["first", false] } : e)),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
