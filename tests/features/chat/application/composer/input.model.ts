export function expectedHistory(outcome: "accepted" | "failed") {
  return [
    { checkpoint: "claim", value: ["first message", ""] },
    { checkpoint: "next", value: "next message" },
    { checkpoint: "owner", value: [true, true] },
    { checkpoint: "settled", value: outcome === "accepted" ? "later message" : "next message\n\nlater message" },
  ];
}
