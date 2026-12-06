export function expectedHistory(first: boolean) {
  const calls: [string, string, boolean][] = [];
  const row = (checkpoint: string, open: boolean) => ({ checkpoint, value: [!open, open, [...calls]] });
  return [
    row("initial", false),
    row("open", true),
    row("dismissed", false),
    ...[first, !first].map((archive) => {
      calls.push(["thread", "turn-1", archive]);
      return row("chosen", false);
    }),
  ];
}
