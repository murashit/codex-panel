export function expectedHistory({ reopened, replaced }: { reopened: boolean; replaced: boolean }) {
  return [
    { checkpoint: "pending", value: replaced ? "idle" : "loading" },
    { checkpoint: "settled", value: [reopened && !replaced ? [["Could not trust hook: write failed"]] : [], "idle"] },
  ];
}
