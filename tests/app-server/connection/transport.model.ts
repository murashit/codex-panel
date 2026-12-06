export function expectedHistory() {
  return [
    { checkpoint: "running", value: [true, [["日本語"]]] },
    { checkpoint: "stopped", value: [false, [["日本語"], ["partial"]], 1] },
  ];
}
