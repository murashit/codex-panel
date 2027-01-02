import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "After export succeeds and archive fails, the caller can report the cause and the saved note containing the conversation. The server accepts the archive on retry. Retrying preserves the user's edits. Saving again exports another copy; archive alone creates no note.",
  authority:
    "After a user [saves a conversation](../README.md#manage-conversations) and archiving fails, they may edit the note. To preserve those edits, the test expects another save to create a second note and archive alone to leave just the first.",
  limits:
    "Two turns with a repeated question and one plain paragraph per message. Legacy and paginated histories, a page failure, a turn starting before or during export, and both retry actions after a user edit.",
};

type History =
  | { mode: "legacy" | "paginated"; retry: "save again" | "archive only" }
  | "busy before export"
  | "busy after export"
  | "busy during connection"
  | "incomplete pages";
const messages = ["Which note needs revision?", "Revise the meeting minutes.", "Which note needs revision?", "Now revise the agenda."];
export function expectedHistory(history: History) {
  if (typeof history === "string")
    return [
      {
        checkpoint: "incomplete archive",
        value: {
          connected: history !== "busy before export",
          result: history === "incomplete pages" ? "rejected" : "blocked",
          messages: history === "busy after export" ? messages : [],
          noteCount: history === "busy after export" ? 1 : 0,
          archived: false,
        },
      },
    ];
  return [
    {
      checkpoint: "archive failed after export",
      value: { result: "failed", reportsCause: true, messages, savedInChosenFolder: true, serverAccepted: false, archiveConfirmed: false },
    },
    {
      checkpoint: "retry",
      value: {
        result: "archived",
        reportedExportMatchesChoice: true,
        messages: history.retry === "save again" ? messages : [],
        editPreserved: true,
        noteCount: history.retry === "save again" ? 2 : 1,
        serverAccepted: true,
        archiveConfirmed: true,
      },
    },
  ];
}

export const definition = {
  id: "archive.export-retry",
  law,
  histories: [
    { mode: "paginated", retry: "save again" },
    { mode: "paginated", retry: "archive only" },
    { mode: "legacy", retry: "save again" },
    { mode: "legacy", retry: "archive only" },
    "busy before export",
    "busy after export",
    "busy during connection",
    "incomplete pages",
  ] satisfies History[],
  model: expectedHistory,
  check: (_, trace, expected) => differs("attempt", "export", trace, expected) ?? pass,
  calibrations: [
    {
      name: "archive-only retry reports success without server acceptance",
      law: "export",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "retry" ? { ...entry, value: { ...(entry.value as object), serverAccepted: false } } : entry,
        ),
    },
    {
      name: "archive alone writes a second transcript",
      law: "export",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "retry" ? { ...entry, value: { ...(entry.value as object), noteCount: 2 } } : entry)),
    },
    {
      name: "reported export lacks the conversation",
      law: "export",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "archive failed after export" ? { ...entry, value: { ...(entry.value as object), messages: [] } } : entry,
        ),
    },
    {
      name: "retry overwrites the user's note",
      law: "export",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "retry" ? { ...entry, value: { ...(entry.value as object), editPreserved: false } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<History>;
