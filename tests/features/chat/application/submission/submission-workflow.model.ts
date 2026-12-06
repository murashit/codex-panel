export function expectedHistory(failures: { web: boolean; rejected: boolean }[]) {
  const attempts = failures.length + 1;
  return [
    ...failures.map(() => ({ checkpoint: "retry", value: ["forked", null, [], [false]] })),
    {
      checkpoint: "accepted",
      value: [
        true,
        1,
        Array.from({ length: attempts }, () => "forked"),
        [["source", "create"], ...failures.map(() => ["source", "retry"])],
        [["source", false]],
      ],
    },
  ];
}
