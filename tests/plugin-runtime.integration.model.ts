export function expectedRename() {
  return [
    { checkpoint: "notification", value: "After" },
    { checkpoint: "settled", value: ["After", "Codex: After"] },
  ];
}
