export function expectedHistory({ notification }: { notification: string; staleRead: string }) {
  const value =
    notification === "updated"
      ? { threadId: "thread", objective: "Current notification", status: "active", tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 }
      : null;
  return [{ checkpoint: "settled", value: [value, [value, null]] }];
}
