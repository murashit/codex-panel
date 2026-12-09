// A sender name or matching prose is not an identity. Predict note ownership from the submission that supplied each receipt.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

type Send = { readonly text: string; readonly web: boolean; readonly receipt: "own" | "other" | "none" };
type SourcePage = { readonly confirmedSource: "note" | "web page" } | { readonly pendingWeb: true };
type History =
  | SourcePage
  | { readonly sends: Send[] }
  | { readonly completion: "empty" | "answer"; readonly steer: "own" | "other" | "refused" };

const repeats: Send[] = [
  { text: "Repeat", web: false, receipt: "own" },
  { text: "Repeat", web: true, receipt: "other" },
  { text: "Repeat", web: false, receipt: "none" },
];
const send = fc.record({ text: fc.constantFrom("Repeat", "Next"), web: fc.boolean(), receipt: fc.constantFrom("own", "other", "none") });
const histories = fc.oneof(
  fc.record({ pendingWeb: fc.constant(true as const) }),
  fc.record({ confirmedSource: fc.constantFrom("note", "web page") }),
  fc.record({ sends: fc.array(send, { maxLength: 20 }) }),
  fc.record({ completion: fc.constantFrom("empty", "answer"), steer: fc.constantFrom("own", "other", "refused") }),
);
export function expectedHistory(history: History) {
  if ("pendingWeb" in history)
    return [
      { checkpoint: "unrelated prompt", value: [["other", []]] },
      {
        checkpoint: "web follow-up confirmed",
        value: [
          ["other", []],
          ["saved", ["https://example.org/article"]],
        ],
      },
    ];
  if ("confirmedSource" in history) {
    const source = history.confirmedSource === "note" ? "Design.md" : "https://example.org/article";
    return [
      { checkpoint: "confirmed source", value: [["saved", [source]]] },
      { checkpoint: "different prompt on the latest page", value: [["other", []]] },
      {
        checkpoint: "source on the older page",
        value: [
          ["saved", [source]],
          ["other", []],
        ],
      },
    ];
  }
  if ("completion" in history) {
    return [
      {
        checkpoint: "after the completion summary",
        value: [
          ["prompt", "Prompt.md"],
          ...(history.steer === "own" ? [["follow-up", "Follow-up.md"]] : [["foreign", null]]),
          ...(history.completion === "answer" ? [["answer", null]] : []),
        ],
      },
    ];
  }
  const expected = history.sends.flatMap(({ web, receipt }, i) => [
    [receipt === "own" ? `server-${i}` : `${web ? "web" : "local-user"}-${i}`, `${i}.md`],
    ...(receipt === "other" ? [[`server-${i}`, null]] : []),
  ]);
  const identities = expected.sort(([a], [b]) => String(a).localeCompare(String(b)));
  const ownOrder = history.sends.map((_, i) => `${i}.md`);
  return ["first", "replay", "after live receipts"].flatMap((step) => [
    { checkpoint: `${step}: notes by message`, value: identities },
    { checkpoint: `${step}: local send order`, value: ownOrder },
    { checkpoint: `${step}: reply`, value: [step === "after live receipts" ? "Newer answer" : "Answer"] },
  ]);
}

export const definition = {
  id: "stream.snapshot-identity",
  law: {
    statement:
      "A recorded message replaces a Panel send and carries its notes only when their identities match, never just because their text or order matches. Replaying history or receiving a partial completion preserves already observed messages and their sources. When paging, a previously confirmed source follows its recorded message ID; an unconfirmed source follows its own submission receipt.",
    authority:
      "README conversation stream; Panel sends and steers supply clientUserMessageId, and Codex permits independent untagged input.",
    limits:
      "Up to twenty same-turn submissions, including web inputs, foreign untagged messages, repeated text, and empty or last-answer-only completion summaries. History may page out and later restore a confirmed note or web source, or first contain an unrelated prompt before the matching web follow-up arrives.",
  },
  histories: {
    arbitrary: histories,
    states: ["same words from different senders"],
    constructed: [
      {
        name: "same words from different senders",
        enters: ["same words from different senders"],
        build: (h) => ({ sends: [...repeats, ...("sends" in h ? h.sends.slice(0, 17) : [])] }),
      },
    ],
    fixed: [
      { name: "confirmed note returns on an older page", history: { confirmedSource: "note" } },
      { name: "confirmed web source returns on an older page", history: { confirmedSource: "web page" } },
      { name: "unconfirmed web follow-up receives its own receipt", history: { pendingWeb: true } },
      { name: "same words do not transfer an unrelated note", history: { sends: repeats } },
      {
        name: "untagged follow-up survives an answer-only summary without inheriting the pending note",
        history: { completion: "answer", steer: "other" },
      },
      { name: "an empty completion retains two submitted rows", history: { completion: "empty", steer: "own" } },
    ],
    fixedSeeds: [312],
    runs: 100,
  },
  reached: (h) =>
    "sends" in h && h.sends.some((s) => s.receipt === "other" && h.sends.some((a) => a.receipt === "own" && a.text === s.text))
      ? ["same words from different senders"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("rows", "identity", trace, expected) ?? pass,
  calibrations: [
    {
      name: "the restored message loses its page source when its client ID is absent",
      law: "identity",
      history: { fixed: "confirmed web source returns on an older page" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "source on the older page"
            ? {
                ...entry,
                value: [
                  ["saved", []],
                  ["other", []],
                ],
              }
            : entry,
        ),
    },

    {
      name: "two senders’ rows coalesced",
      law: "identity",
      history: { fixed: "same words do not transfer an unrelated note" },
      corrupt: (t) => t.map((e) => ({ ...e, value: (e.value as unknown[]).slice(1) })),
    },
  ],
} satisfies OracleDefinition<History>;
