export function expectedHistory() {
  return [
    { checkpoint: "editing", value: [" draft ", []] },
    { checkpoint: "commit", value: ["draft", ["draft"]] },
    { checkpoint: "retired", value: ["draft"] },
  ];
}
