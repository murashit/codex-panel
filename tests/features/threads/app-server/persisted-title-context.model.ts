import type { Observation } from "@tanstack/oracles";
export const maxPages = 5;
export function expectedPages(answers: boolean[]) {
  const eligible = answers.slice(0, maxPages);
  const first = eligible.indexOf(true);
  const count = first < 0 ? eligible.length : first + 1;
  const trace: Observation[] = Array.from({ length: count }, (_, index) => ({
    checkpoint: "read",
    value: ["thread/turns/list", "thread", "asc", "full", index === 0 ? null : `cursor-${index}`],
  }));
  trace.push({
    checkpoint: "title context",
    value: first < 0 ? null : { userRequest: `Request ${first}`, assistantResponse: `Answer ${first}` },
  });
  return trace;
}
