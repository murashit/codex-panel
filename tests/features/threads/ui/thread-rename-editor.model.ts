import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../support/oracle-definition";

const law = {
  statement:
    "Opening the rename editor leaves history unread until a suggestion is requested. A title suggestion requires an existing exchange, uses the selected conversation and stays in that row’s draft until saved. Archiving retires only that row; its late result cannot replace another editor.",
  authority:
    "[On-demand title suggestions](https://github.com/murashit/codex-panel/pull/459). A generated suggestion is a draft for the original row. A different row must not inherit it when the original is archived.",
  limits:
    "An empty conversation and two rows with different completed exchanges, one after an unanswered request on an earlier page. Late success or rejection, and manual save after a history lookup or generation failure. No particular wording or model output is promised.",
};

type History =
  | boolean
  | "current generation fails"
  | "suggest for orchard"
  | "suggest for harbor"
  | "new conversation"
  | "history lookup fails";
export function expectedHistory(history: History) {
  if (history === "suggest for orchard" || history === "suggest for harbor") {
    const [id, suggested] = history === "suggest for orchard" ? ["orchard", "Pruning apple trees"] : ["harbor", "Sunset ferry"];
    return [
      { checkpoint: "suggestion shown", value: { selected: suggested, other: "My draft", writes: [] } },
      { checkpoint: "suggestion saved", value: [[id, suggested]] },
    ];
  }
  if (history === "new conversation")
    return [
      { checkpoint: "before request", value: [] },
      { checkpoint: "empty conversation", value: { reads: ["new"], generated: false, reported: true, draft: "My title", editing: true } },
    ];
  if (history === "history lookup fails")
    return [
      { checkpoint: "suggestion unavailable", value: { draft: "My title", reported: true, generated: false } },
      { checkpoint: "manual save", value: { renamed: [["other", "My title"]], closed: true } },
    ];
  if (history === "current generation fails")
    return [
      { checkpoint: "generation failure", value: { draft: "Manual title", editing: true, failures: ["Title unavailable"] } },
      { checkpoint: "manual save", value: { renamed: [["other", "Manual title"]], closed: true } },
    ];
  return [
    { checkpoint: "retired", value: true },
    { checkpoint: "editors", value: [false, "editing", "My unsaved title"] },
  ];
}

export const definition = {
  id: "title.editor-generation",
  law,
  histories: [
    true,
    false,
    "current generation fails",
    "suggest for orchard",
    "suggest for harbor",
    "new conversation",
    "history lookup fails",
  ] as History[],
  model: expectedHistory,
  check: (_, trace, expected) => differs("trace", "title.editor-generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "title suggested from the other conversation",
      law: "title.editor-generation",
      history: { enumerated: 3 },
      corrupt: (trace) => [
        { checkpoint: "suggestion shown", value: { selected: "Sunset ferry", other: "My draft", writes: [] } },
        ...trace.slice(1),
      ],
    },
    {
      name: "archived editor resurrected",
      law: "title.editor-generation",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "editors", value: [true, "editing", "My unsaved title"] }],
    },
  ],
} satisfies OracleDefinition<History>;
