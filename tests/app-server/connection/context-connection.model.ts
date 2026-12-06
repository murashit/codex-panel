export function expectedHistory({ reverse, lastFirst }: { reverse: boolean; lastFirst: boolean }) {
  const first = reverse ? "b" : "a",
    second = reverse ? "a" : "b";
  return [first, lastFirst ? first : second, null].map((name) => ({
    checkpoint: "response",
    value: [name ? { answers: { note: { answers: [name] } } } : { code: -32601, unclaimed: true }],
  }));
}
