// Interrupting one turn releases the same conversation for a new message. A delayed event for
// the interrupted turn cannot finish the new answer or insert the old reply into its transcript.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "./support/oracle-definition";

export const definition = {
  id: "conversation.continue-after-interrupt",
  law: {
    statement:
      "A follow-up during a response steers the active turn. Interrupting it lets the same conversation accept a new message after its completion. A late completion for the old turn cannot interrupt or replace the new answer. A refused interrupt is reported without releasing the active turn.",
    authority: "Maintainer-approved conversation workflow and README chat controls.",
    limits:
      "One open conversation, two turns and one additional completion for the interrupted turn delivered before or after the new answer; optionally an interrupt refusal before a successful retry.",
  },
  histories: [
    { web: false, lateFirst: true },
    { web: false, lateFirst: false },
    { web: true, lateFirst: true },
    { web: true, lateFirst: false },
    { web: false, lateFirst: false, refusal: true },
    { web: true, lateFirst: true, refusal: true },
  ],
  model: (history: { web: boolean; lateFirst: boolean; refusal?: boolean }) => [
    { checkpoint: "follow-up in the conversation", value: { shown: true, updateFailed: false } },
    ...(history.refusal ? [{ checkpoint: "interrupt refused", value: { busy: true, retryable: true, explained: true } }] : []),
    {
      checkpoint: "interrupt requested",
      value: {
        commands: [
          ["send", "research", "First question", false],
          ["steer", "research", "turn-1", { hasDetail: true, hasArticle: history.web }],
          ...(history.refusal ? [["interrupt", "research", "turn-1"]] : []),
          ["interrupt", "research", "turn-1"],
        ],
        busy: true,
      },
    },
    { checkpoint: "interrupted", value: false },
    {
      checkpoint: "new message",
      value: {
        destination: ["send", "research", history.web ? "https://example.com/ Next question" : "Next question", history.web],
        canInterrupt: true,
      },
    },
    { checkpoint: "streaming new response", value: { currentPreview: true, obsoletePreview: false, busy: true } },
    {
      checkpoint: "first delivery",
      value: {
        busy: history.lateFirst,
        currentResponse: !history.lateFirst,
        obsoleteResponse: false,
      },
    },
    { checkpoint: "both delivered", value: { busy: false, currentResponse: true, obsoleteResponse: false } },
  ],
  check: (_, trace, expected) => differs("conversation", "continue after interrupt", trace, expected) ?? pass,
  calibrations: [
    {
      name: "a refused interrupt gives no explanation",
      law: "continue after interrupt",
      history: { enumerated: 4 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "interrupt refused" ? { ...entry, value: { busy: true, retryable: true, explained: false } } : entry,
        ),
    },
    {
      name: "the interrupted turn finishes the next response",
      law: "continue after interrupt",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "first delivery" ? { ...entry, value: { ...(entry.value as object), busy: false } } : entry,
        ),
    },
  ],
} satisfies OracleDefinition<{ web: boolean; lateFirst: boolean; refusal?: boolean }>;
