// A failed archive can already have written a note. The reported file must be usable
// then, and both retry choices must leave the user’s subsequent edit intact.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "After export succeeds and archive fails, the caller can report the cause and the saved note containing the conversation. Retrying preserves the user's edits. Saving again exports another copy; archive alone creates no note.",
  authority: "Threads view save-and-archive and archive-without-saving actions",
  limits:
    "Legacy and paginated histories, a page failure, a turn starting before or during export, and both retry actions after a user edit.",
};

type History = boolean | "busy before export" | "busy after export" | "busy during connection" | "incomplete pages";
export function expectedHistory(saveAgain: History) {
  if (typeof saveAgain === "string")
    return [
      {
        checkpoint: "incomplete archive",
        value: {
          connected: saveAgain !== "busy before export",
          result: saveAgain === "incomplete pages" ? "rejected" : "blocked",
          savedConversation: saveAgain === "busy after export",
          noteCount: saveAgain === "busy after export" ? 1 : 0,
          archived: false,
        },
      },
    ];
  return [
    {
      checkpoint: "archive failed after export",
      value: { result: "failed", reportsCause: true, containsConversation: true, savedInChosenFolder: true, archiveConfirmed: false },
    },
    {
      checkpoint: "retry",
      value: {
        result: "archived",
        reportedExportMatchesChoice: true,
        editPreserved: true,
        noteCount: saveAgain ? 2 : 1,
        archiveConfirmed: true,
      },
    },
  ];
}

export const definition = {
  id: "archive.export-retry",
  law,
  histories: [true, false, "busy before export", "busy after export", "busy during connection", "incomplete pages"] as History[],
  model: expectedHistory,
  check: (_, trace, expected) => differs("attempt", "export", trace, expected) ?? pass,
  calibrations: [
    {
      name: "reported export lacks the conversation",
      law: "export",
      history: { enumerated: 0 },
      corrupt: (trace) => [
        {
          checkpoint: "archive failed after export",
          value: { result: "failed", reportsCause: true, containsConversation: false, savedInChosenFolder: true, archiveConfirmed: false },
        },
        ...trace.slice(1),
      ],
    },
    {
      name: "retry overwrites the user's note",
      law: "export",
      history: { enumerated: 0 },
      corrupt: (trace) => [
        ...trace.slice(0, 1),
        {
          checkpoint: "retry",
          value: { result: "archived", reportedExportMatchesChoice: true, editPreserved: false, noteCount: 2, archiveConfirmed: true },
        },
      ],
    },
  ],
} satisfies OracleDefinition<History>;
