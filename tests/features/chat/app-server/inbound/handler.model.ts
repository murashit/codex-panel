export function expectedHistory() {
  return [
    { checkpoint: "waiting", value: ["turn-active-prompt", "turn-active-answer", "approvalResult"] },
    {
      checkpoint: "settled",
      value: [[[81, { decision: "accept" }]], 0, "turn-active", "allowed", "command", "next-turn", "next-turn-prompt", true, false],
    },
  ];
}
