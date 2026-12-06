export function expectedHistory(change: string) {
  return [
    { checkpoint: "invalid", value: [change === "changed" ? "Edited this sentence." : "Revise this sentence.", true, 1, true, true] },
    { checkpoint: "new selection", value: [2, true] },
    { checkpoint: "apply", value: ["Recovered rewrite.", false] },
  ];
}
