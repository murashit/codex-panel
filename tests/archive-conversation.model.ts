import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "conversation.archive-and-resume",
  law: {
    statement:
      "Saving and archiving a conversation keeps its transcript in the vault and moves it to the archived list. A failed restore can be retried there. After restoration the same conversation opens with its history and accepts the next message without altering the saved note.",
    authority:
      "[Saving conversations](design.md#saving-conversations). Restore an archived thread and continue it. The next send goes to the restored ID and leaves the saved note unchanged.",
    limits:
      "One question and answer, each a plain paragraph. One named conversation, one unrelated conversation, and either an immediate successful restore or one failed restore followed by a retry.",
  },
  histories: ["restore immediately", "retry restore"],
  model: (history: string) => [
    {
      checkpoint: "saved and archived",
      value: { active: ["Unrelated"], archived: ["Research"], noteCount: 1, messages: ["Which notebook?", "The blue notebook."] },
    },
    ...(history === "retry restore"
      ? [{ checkpoint: "restore refused", value: { active: ["Unrelated"], archived: ["Research"], retryAvailable: true } }]
      : []),
    { checkpoint: "restored", value: { active: ["Research", "Unrelated"], archived: [] } },
    {
      checkpoint: "continue research",
      value: { thread: "research", previousAnswer: true, nextSend: [["research", "Continue research"]], savedNotePreserved: true },
    },
  ],
  check: (_, trace, expected) => differs("conversation", "restore", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the note repeats the exchange",
      law: "restore",
      history: { enumerated: 1 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "saved and archived"
            ? {
                ...entry,
                value: {
                  ...(entry.value as object),
                  messages: ["Which notebook?", "The blue notebook.", "Which notebook?", "The blue notebook."],
                },
              }
            : entry,
        ),
    },
    {
      name: "restoring opens a different conversation",
      law: "restore",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "continue research" ? { ...entry, value: { ...(entry.value as object), thread: "other" } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<string>;
