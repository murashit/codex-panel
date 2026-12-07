import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

export function expectedHistory(failures: number) {
  const files: [string, boolean][] = [];
  return Array.from({ length: failures + 1 }, (_, i) => {
    const path = `Archive/Archived Thread abcdef12${i ? ` ${i + 1}` : ""}.md`;
    files.push([path, true]);
    const result =
      i < failures ? { kind: "failed", message: "Archive failed.", exportedPath: path } : { kind: "archived", exportedPath: path };
    return { checkpoint: "attempt", value: [result, [...files], Number(i === failures)] };
  });
}

export const definition = {
  id: "archive.export-retry",
  law: {
    statement:
      "Every successful Markdown write survives an archive failure; a retry chooses a new path. Only a successful archive invokes the completion callback.",
    authority: "README archive workflow, committed vault writes",
    limits: "Up to three failures followed by a successful retry.",
  },
  histories: [0, 1, 2, 3],
  model: expectedHistory,
  check: (_, trace, expected) => differs("attempt", "export", trace, expected) ?? pass,
  calibrations: [
    {
      name: "archive failure rolls back the exported note",
      law: "export",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry, i) =>
          i === 0 && Array.isArray(entry.value) ? { ...entry, value: [entry.value[0], [], entry.value[2]] } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<number>;
