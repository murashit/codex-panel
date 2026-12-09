// A reader forks from the middle of a source page. Only its earlier pages belong before the chosen turn.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

type History = 0 | 1 | 2;

function expectedTrace(depth: History) {
  const pages = [
    ["before-choice", "Earlier note"],
    ["before-earlier", "Opening note"],
  ] as const;
  const visible = ["Chosen response"];
  const reads: string[][] = [];
  const snapshot = () => ({ visible: [...visible], more: reads.length < depth, reads: reads.map((r) => [...r]), forkCreations: 0 });
  const entries = [{ checkpoint: "fork draft", value: snapshot() }];
  for (const [cursor, text] of pages.slice(0, depth)) {
    visible.unshift(text);
    reads.push(["source", cursor]);
    entries.push({ checkpoint: "older page", value: snapshot() });
  }
  return entries;
}

export const definition = {
  id: "history.unsent-fork",
  law: {
    statement:
      "Before sending anything in a fork, the reader can page back through the source conversation from the chosen turn. Later source turns stay out, and reading does not create the fork.",
    authority: "README: Fork from a completed turn; the source-history pagination and first-send creation contracts.",
    limits: "A connected panel forks from a completed turn before the newest source turn; zero, one, or two earlier pages.",
  },
  histories: [0, 1, 2] as History[],
  model: expectedTrace,
  check: (_, trace, expected) => differs("trace", "history.unsent-fork", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the fork hides remaining source pages",
      law: "history.unsent-fork",
      history: { enumerated: 1 },
      corrupt: (t) => t.map((e) => ({ ...e, value: { ...(e.value as object), more: false } })),
    },
    {
      name: "reading a second page takes material after the fork point",
      law: "history.unsent-fork",
      history: { enumerated: 2 },
      corrupt: (t) =>
        t.map((e, i) =>
          i === 2 ? { ...e, value: { ...(e.value as object), visible: ["Later decision", "Earlier note", "Chosen response"] } } : e,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
