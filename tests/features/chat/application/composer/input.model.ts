import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(outcome: "accepted" | "failed") {
  return [
    { checkpoint: "claim", value: ["first message", ""] },
    { checkpoint: "next", value: "next message" },
    { checkpoint: "owner", value: [true, true, ""] },
    { checkpoint: "settled", value: outcome === "accepted" ? "later message" : "next message\n\nlater message" },
  ];
}

export const definition = {
  id: "composer.draft-claim",
  law: {
    statement: "Only the current claim may restore text. Failed current submissions restore the claimed text ahead of subsequent typing.",
    authority: "Composer draft ownership and recovery contract",
    limits: "Two claims and a stale settle between them.",
  },
  histories: ["accepted", "failed"] as const,
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "composer.draft-claim", trace, expected) ?? pass,
  calibrations: [
    {
      name: "old claim clears newer draft",
      law: "composer.draft-claim",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, -1), { checkpoint: "settled", value: "first message" }],
    },
    {
      name: "old claim restores text while the newer claim still owns the draft",
      law: "composer.draft-claim",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "owner" ? { ...entry, value: [true, true, "first message"] } : entry)),
    },
  ],
} satisfies OracleDefinition<"accepted" | "failed">;
