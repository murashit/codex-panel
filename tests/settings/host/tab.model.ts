export function expectedHistory(removed: boolean) {
  const first = [{ name: "TOKEN", secretId: "first" }];
  return [
    { checkpoint: "reset control", value: "Reset mappings" },
    { checkpoint: "reset", value: [] },
    { checkpoint: "first save", value: [removed ? [] : first, removed] },
    { checkpoint: "saved", value: removed ? [{ name: "TOKEN", secretId: "second" }] : first },
  ];
}
