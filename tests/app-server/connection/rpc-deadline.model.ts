import { differs, pass } from "@tanstack/oracles";
import { eventOrders } from "../../support/event-orders";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "The first reply, deadline, or disconnect settles the caller. A server error preserves the method, code and details. On success the response is adopted before subsequent notifications. The first late reply to a recent timeout is ignored; another reply to a settled request on a live transport is diagnosed. After repeated deadlines the connection can still settle a new request.",
  authority:
    "After a [request deadline](https://github.com/murashit/codex-panel/commit/71ccc64b00402f061ed5a77f714cd880cff903c7), the test expects the caller to ignore its late reply and a new request on the same transport to succeed.",
  limits:
    "One request with a 10 ms deadline, a repeated reply, and an unrelated request pending until disconnect. Events begin at 9 ms and cover all six orderings. A separate history expires a batch of outstanding requests before a new read.",
};

type History =
  | "recover after repeated deadlines"
  | {
      order: readonly string[];
      serverError: boolean | "malformed" | "null" | "invalid-message" | "adoption-fails";
    };

export function expectedRpc(history: History) {
  if (history === "recover after repeated deadlines") return [{ checkpoint: "new read after deadlines", value: "recovered" }];
  const { order, serverError } = history;
  const first = order[0];
  const outcome =
    first === "reply"
      ? serverError === "adoption-fails"
        ? ["rejected", "adoption failed"]
        : typeof serverError === "string"
          ? ["rejected", "invalid fs/readFile response"]
          : serverError
            ? ["rejected", { method: "fs/readFile", code: -32001, message: "Cannot read note", data: { path: "missing.md" } }]
            : ["fulfilled", { dataBase64: "ZmlsZQ==" }]
      : ["rejected", first === "deadline" ? "timeout" : "disconnected"];
  const repeatedReplies = order.indexOf("reply") < order.indexOf("disconnect") ? ["orphan"] : [];
  if (first === "reply" && order[1] === "deadline") repeatedReplies.push("orphan");
  return [
    { checkpoint: "before disconnect", value: true },
    {
      checkpoint: "adopted responses at notification",
      value: order.indexOf("reply") < order.indexOf("disconnect") ? [first === "reply" && !serverError ? ["ZmlsZQ=="] : []] : [],
    },
    { checkpoint: "settled", value: [outcome, repeatedReplies, "disconnected"] },
  ];
}

export const definition = {
  id: "rpc.request-settlement",
  law,
  histories: [
    ...([false, true, "malformed", "null", "invalid-message", "adoption-fails"] as const).flatMap((serverError) =>
      eventOrders("reply", "deadline", "disconnect").map((history) => ({ ...history, serverError })),
    ),
    "recover after repeated deadlines" as const,
  ],
  model: expectedRpc,
  check: (_, trace, expected) => differs("settled", "rpc", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a reply before its deadline is rejected as timed out",
      law: "rpc",
      history: { enumerated: 0 },
      corrupt: (trace) => [...trace.slice(0, 2), { checkpoint: "settled", value: [["rejected", "timeout"], ["orphan"], "disconnected"] }],
    },
    {
      name: "a late reply overrides the timeout",
      law: "rpc",
      history: { enumerated: 2 },
      corrupt: (trace) => [
        ...trace.slice(0, 2),
        { checkpoint: "settled", value: [["fulfilled", { dataBase64: "ZmlsZQ==" }], ["orphan"], "disconnected"] },
      ],
    },
    {
      name: "replayed response settles the unrelated caller before disconnect",
      law: "rpc",
      history: { enumerated: 0 },
      corrupt: (trace) => [{ checkpoint: "before disconnect", value: false }, ...trace.slice(1)],
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedRpc>[0]>;
