export function expectedHistory(action: string) {
  return [{ checkpoint: "closed", value: [action === "discard", 0] }];
}
