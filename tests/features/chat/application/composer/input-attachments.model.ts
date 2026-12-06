export function expectedTransfers() {
  const file = { kind: "image", name: "current", path: "Codex Attachments/current.png", marker: "![[Codex Attachments/current.png]]" };
  return [
    { checkpoint: "old transfer", value: [[], true] },
    { checkpoint: "current transfer", value: [[file], `Current draft\n${file.marker}`, false, []] },
  ];
}
