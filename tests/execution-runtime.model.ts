export function expectedHistory(count: number) {
  const indices = Array.from({ length: count }, (_, i) => i);
  return [...indices.map((i) => ({ checkpoint: "open", value: [i + 1, indices.slice(0, i)] })), { checkpoint: "disposed", value: indices }];
}
