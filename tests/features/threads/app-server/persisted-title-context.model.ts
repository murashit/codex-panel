import type { Observation } from "@tanstack/oracles";
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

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

const histories: boolean[][] = [];

for (let page = 1; page <= maxPages; page++) {
  const unanswered = Array<boolean>(page).fill(false);
  const answered = [...unanswered.slice(1), true];
  histories.push(unanswered, answered, [...answered, false]);
}

histories.push(Array<boolean>(maxPages + 1).fill(false));

export const definition = {
  id: "title.persisted-context",
  law: {
    statement: "Read full turns oldest first, stopping at the first usable dialogue, the end of history, or the five-page limit.",
    authority: "Title selection and pagination contract established in fd9ffaee7e03 and retained in PR #387.",
    limits: "One completed turn per page, with or without an answer.",
  },
  histories,
  label: (answers) => answers.map((value) => (value ? "Y" : "N")).join(""),
  model: expectedPages,
  check: (_history, trace, expected) => differs("pagination", "bounded search", trace, expected) ?? pass,
  calibrations: [
    {
      name: "read past the first complete dialogue",
      history: { enumerated: "Y" },
      law: "bounded search",
      corrupt: (trace) => [...trace.slice(0, 1), ...trace],
    },
  ],
} satisfies OracleDefinition<boolean[]>;
