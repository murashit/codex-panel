export type Step = [string, number];
export function expectedDeadline(steps: Step[]) {
  let now = 0,
    expires = 120000;
  const trace: { checkpoint: string; value: unknown }[] = [];
  for (const [operation, elapsed] of steps) {
    now += elapsed;
    if (operation === "edit") expires = now + 120000;
    trace.push({ checkpoint: "deadline", value: expires });
  }
  const retired = steps.filter(([operation]) => operation === "replay").map(() => []);
  return [
    ...trace,
    { checkpoint: "before timeout", value: [...retired, []] },
    { checkpoint: "expired", value: [[...retired, [[{ answers: {} }]]], 0] },
    { checkpoint: "late draft", value: null },
  ];
}
