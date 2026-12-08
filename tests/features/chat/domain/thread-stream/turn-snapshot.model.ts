// Identical text can belong to separate sends. Match each echo to its own send and compare the rows after replay.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const law = {
  statement:
    "Canonical echoes replace their own optimistic send, retain its context, and applying the same snapshot twice preserves all rows. When repeated text leaves the match uncertain, notes stay on the original sends.",
  authority: "README conversation stream, clientId reconciliation",
  limits: "Up to twenty sends including repeated text and pending web inputs.",
};

type Send = { text: string; observed: boolean; pending: boolean; anonymous?: boolean };
type Arrival = { kind: "send" | "echo"; text: string; turn?: string };
// Enumerate the possible explanations of a small transcript independently of the production matcher.
function notesForArrivals(arrivals: readonly Arrival[]) {
  const tagged = arrivals.map((event, index) => ({ ...event, index }));
  const sends = tagged.filter((event) => event.kind === "send");
  const echoes = tagged.filter((event) => event.kind === "echo");
  const alignments: number[][] = [];
  function explain(echo: number, nextSend: number, pairs: number[]) {
    const event = echoes[echo];
    if (!event) {
      alignments.push(pairs);
      return;
    }
    explain(echo + 1, nextSend, [...pairs, -1]);
    for (const [i, send] of sends.entries()) {
      if (i >= nextSend && send.index < event.index && send.text === event.text && (!send.turn || !event.turn || send.turn === event.turn))
        explain(echo + 1, i + 1, [...pairs, send.index]);
    }
  }
  explain(0, 0, []);
  const matched = (pairs: number[]) => pairs.filter((i) => i >= 0).length;
  const longest = Math.max(...alignments.map(matched));
  const possible = alignments.filter((pairs) => matched(pairs) === longest);
  const confirmed = new Map<number, number>();
  for (const [i, echo] of echoes.entries()) {
    const id = possible[0]?.[i];
    if (id !== undefined && id >= 0 && possible.every((pairs) => pairs[i] === id)) confirmed.set(id, echo.index);
  }
  const notes = new Map(echoes.map((echo) => [`echo-${echo.index}`, null as string | null]));
  for (const send of sends) {
    const index = confirmed.get(send.index);
    notes.set(index === undefined ? `local-user-${send.index}` : `echo-${index}`, `Note ${send.index}.md`);
  }
  return [...notes].sort();
}
type History =
  | {
      steer: "echo" | "earlier echo only" | "removed" | "late refusal" | "identified";
      same: boolean;
      terminalItems: boolean | "prompt only" | "steer only" | "steer arrives at completion";
    }
  | { arrivals: Arrival[] }
  | Send[]
  | "old echo after identical send"
  | "ambiguous echo beside identified send"
  | "partial identical echo"
  | "two anonymous echoes for one send";
export function expectedHistory(specs: History) {
  if (typeof specs === "string") {
    const notes =
      specs === "old echo after identical send"
        ? [
            ["local-user-new", "New.md"],
            ["old", null],
          ]
        : specs === "partial identical echo"
          ? [
              ["local-user-first", "First.md"],
              ["local-user-second", "Second.md"],
              ["unknown", null],
            ]
          : specs === "two anonymous echoes for one send"
            ? [
                ["explicit", "Identified.md"],
                ["local-user-first", "First.md"],
                ["other", null],
                ["unknown", null],
              ]
            : [
                ["explicit", "Identified.md"],
                ["local-user-first", "First.md"],
                ["local-user-second", "Second.md"],
                ["unknown", null],
              ];
    return [
      { checkpoint: "notes after the first delivery", value: notes },
      ...(specs === "partial identical echo"
        ? [
            { checkpoint: "known send order after first delivery", value: ["First.md", "Second.md"] },
            { checkpoint: "known send order after replay", value: ["First.md", "Second.md"] },
          ]
        : []),
      { checkpoint: "notes after replay", value: notes },
      ...(specs === "old echo after identical send"
        ? [
            {
              checkpoint: "complete history",
              value: [
                ["new", "New.md"],
                ["old", null],
              ],
            },
          ]
        : []),
    ];
  }
  if (!Array.isArray(specs) && "steer" in specs) {
    const rejected = specs.steer === "removed" || specs.steer === "late refusal";
    const ambiguous = rejected && specs.same;
    return [
      {
        checkpoint: "completed conversation",
        value: [
          ...(ambiguous ? [["local-user-first", "A.md"]] : []),
          ["x", ambiguous ? null : "A.md"],
          ...(specs.steer === "earlier echo only" ? [] : [["y", rejected ? null : "B.md"]]),
        ],
      },
    ];
  }
  if (!Array.isArray(specs)) return [{ checkpoint: "notes in completed turn", value: notesForArrivals(specs.arrivals) }];
  const users = specs.map(({ text, observed, pending }, i) => ({
    id: observed ? `server-${i}` : (pending ? "local-web-" : "local-user-") + i,
    role: "user",
    text,
    copyText: text,
    contextAttachments: [{ label: `Context ${i}`, detail: text }],
    referencedFiles: [{ name: `Note ${i}`, path: `${i}.md` }],
  }));
  const rows = [...users, { role: "assistant", text: "done" }];
  return [
    ...["first", "replayed", "live echo before completion", "echo between sends"].map((checkpoint) => ({ checkpoint, value: rows })),
    { checkpoint: "snapshot returns after more text streams", value: [...users, { role: "assistant", text: "done with details" }] },
  ];
}

export const definition = {
  id: "stream.snapshot-identity",
  law,
  histories: {
    arbitrary: fc.oneof(
      fc.record({
        steer: fc.constant("echo" as const),
        same: fc.boolean(),
        terminalItems: fc.constantFrom("steer arrives at completion" as const, "steer only" as const),
      }),
      fc.record({
        steer: fc.constantFrom(
          "echo" as const,
          "earlier echo only" as const,
          "removed" as const,
          "late refusal" as const,
          "identified" as const,
        ),
        same: fc.boolean(),
        terminalItems: fc.oneof(fc.boolean(), fc.constant("prompt only" as const)),
      }),
      fc.record({
        arrivals: fc.array(
          fc.record(
            {
              kind: fc.constantFrom("send" as const, "echo" as const),
              text: fc.constantFrom("Repeat", "Other"),
              turn: fc.constantFrom("current", "previous", ""),
            },
            { requiredKeys: ["kind", "text"] },
          ),
          { maxLength: 8 },
        ),
      }),
      fc.constantFrom(
        "old echo after identical send" as const,
        "ambiguous echo beside identified send" as const,
        "partial identical echo" as const,
        "two anonymous echoes for one send" as const,
      ),
      fc.array(fc.record({ text: fc.string(), observed: fc.boolean(), pending: fc.boolean() }), { maxLength: 20 }),
      fc
        .array(fc.record({ text: fc.string(), observed: fc.boolean(), pending: fc.boolean(), anonymous: fc.boolean() }), { maxLength: 20 })
        .filter((sends) => new Set(sends.map((send) => send.text)).size === sends.length),
      // Balanced ordered groups can be matched even without client IDs.
      fc
        .array(fc.record({ text: fc.string(), observed: fc.boolean(), pending: fc.boolean(), anonymous: fc.boolean() }), {
          maxLength: 20,
        })
        .filter((sends) => sends.every((send) => !send.observed || !sends.some((other) => !other.observed && other.text === send.text))),
    ),
    states: ["identical text with distinct observed and pending sends"],
    constructed: [
      {
        name: "identical text with distinct observed and pending sends",
        enters: ["identical text with distinct observed and pending sends"],
        build: (history) => [
          { text: "same", observed: true, pending: false },
          { text: "same", observed: false, pending: true },
          ...(Array.isArray(history) ? history : []).slice(0, 18).map(({ text, observed, pending }) => ({ text, observed, pending })),
        ],
      },
    ],
    runs: 100,
    fixedSeeds: [312],
    fixed: [
      {
        name: "a partial completion preserves the order of earlier live echoes",
        history: { steer: "echo", same: true, terminalItems: "prompt only" },
      },
      {
        name: "completion repeats only the second of two earlier anonymous echoes",
        history: { steer: "echo", same: true, terminalItems: "steer only" },
      },
      {
        name: "completion introduces the steer after a live prompt",
        history: { steer: "echo", same: true, terminalItems: "steer arrives at completion" },
      },
      { name: "anonymous steer keeps its own note after a live prompt echo", history: { steer: "echo", same: true, terminalItems: true } },
      {
        name: "completion without replayed items keeps an observed follow-up",
        history: { steer: "echo", same: false, terminalItems: false },
      },
      {
        name: "earlier anonymous prompt does not acknowledge a later steer",
        history: { steer: "earlier echo only", same: true, terminalItems: true },
      },
      { name: "anonymous same-text notice before a refused steer", history: { steer: "late refusal", same: true, terminalItems: true } },
      { name: "failed steer contributes no note to a later echo", history: { steer: "removed", same: true, terminalItems: true } },
      {
        name: "one echo precedes an ambiguous pair of sends",
        history: {
          arrivals: [
            { kind: "send", text: "Repeat" },
            { kind: "echo", text: "Repeat" },
            { kind: "send", text: "Repeat" },
            { kind: "send", text: "Repeat" },
            { kind: "echo", text: "Repeat" },
          ],
        },
      },
      { name: "already visible before the new send", history: "old echo after identical send" },
      { name: "ambiguous anonymous echo leaves notes on the original sends", history: "ambiguous echo beside identified send" },
      {
        name: "distinct mixed-ID echoes each keep their own note",
        history: [
          { text: "Question", observed: true, pending: false, anonymous: true },
          { text: "Correction", observed: true, pending: false, anonymous: false },
        ],
      },
      {
        name: "one anonymous echo of two identical sends",
        history: "partial identical echo",
      },
      { name: "one local send could belong to either of two anonymous echoes", history: "two anonymous echoes for one send" },
      {
        name: "identical echoes without client IDs keep each send’s own note",
        history: [
          { text: "Continue", observed: true, pending: false, anonymous: true },
          { text: "Continue", observed: true, pending: false, anonymous: true },
        ],
      },
      {
        name: "two ordered anonymous rows beside an identified send with the same text",
        history: [
          { text: "Repeat", observed: true, pending: false, anonymous: true },
          { text: "Repeat", observed: true, pending: false, anonymous: true },
          { text: "Repeat", observed: true, pending: false, anonymous: false },
        ],
      },
      {
        name: "three identical texts",
        history: [
          { text: "same", observed: true, pending: false },
          { text: "same", observed: true, pending: true },
          { text: "same", observed: false, pending: false },
        ],
      },
    ],
  },
  reached: (history) =>
    Array.isArray(history) && history.some((a) => a.observed && history.some((b) => !b.observed && b.pending && b.text === a.text))
      ? ["identical text with distinct observed and pending sends"]
      : [],
  model: expectedHistory,
  check: (_, trace, expected) => differs("rows", "identity", trace, expected) ?? pass,
  calibrations: [
    {
      name: "identical sends coalesced",
      law: "identity",
      history: { fixed: "three identical texts" },
      corrupt: (t) => t.map((e) => ({ ...e, value: (e.value as unknown[]).slice(1) })),
    },
  ],
} satisfies OracleDefinition<Parameters<typeof expectedHistory>[0]>;
