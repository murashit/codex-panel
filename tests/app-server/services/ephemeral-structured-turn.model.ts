export function expectedOutcome({ order }: { order: readonly string[] }) {
  return {
    outcome: order.at(-1) === "abort" ? ["fulfilled", '{"ok":true}'] : ["rejected", "Ephemeral structured turn cancelled."],
    progress: [],
    disconnects: 1,
  };
}
