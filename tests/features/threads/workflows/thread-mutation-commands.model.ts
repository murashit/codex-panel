import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

export function expectedHistory(saveAgain: boolean) {
  return [
    { checkpoint: "archive failed after export", value: ["failed", true, false] },
    { checkpoint: "retry", value: ["archived", true, true, saveAgain ? 2 : 1, true] },
  ];
}

export const definition = {
  id: "archive.export-retry",
  law: {
    statement:
      "After export succeeds and archive fails, the reported note contains the conversation. Retrying preserves the user's edits. Saving again exports another copy; archive alone creates no note.",
    authority: "Threads view save-and-archive and archive-without-saving actions",
    limits: "One failed archive, one user edit to the exported note, then either retry action.",
  },
  histories: [true, false],
  model: expectedHistory,
  check: (_, trace, expected) => differs("attempt", "export", trace, expected) ?? pass,
  calibrations: [
    {
      name: "reported export lacks the conversation",
      law: "export",
      history: { enumerated: 0 },
      corrupt: (trace) => [{ checkpoint: "archive failed after export", value: ["failed", false, false] }, ...trace.slice(1)],
    },
    {
      name: "retry overwrites the user's note",
      law: "export",
      history: { enumerated: 0 },
      corrupt: (trace) => [...trace.slice(0, 1), { checkpoint: "retry", value: ["archived", true, false, 2, true] }],
    },
  ],
} satisfies OracleDefinition<boolean>;
