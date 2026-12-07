import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../../../support/oracle-definition";

export function expectedHistory(specs: { text: string; observed: boolean; pending: boolean }[]) {
  const users = specs.map(({ text, observed, pending }, i) => {
    const clientId = `local-user-${i}`;
    return {
      id: observed ? `server-${i}` : (pending ? "local-web-" : "local-user-") + i,
      text,
      kind: "dialogue",
      role: "user",
      dialogueKind: "user",
      copyText: text,
      turnId: "turn",
      clientId,
      contextAttachments: [{ label: `Context ${i}`, detail: text }],
      referencedFiles: [{ name: `Note ${i}`, path: `${i}.md` }],
      ...(observed ? {} : { provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: clientId } }),
    };
  });
  const rows = [
    ...users,
    {
      id: "assistant",
      text: "done",
      kind: "dialogue",
      role: "assistant",
      dialogueKind: "assistantResponse",
      dialogueState: "completed",
      turnId: "turn",
    },
  ];
  return ["first", "replayed"].map((checkpoint) => ({ checkpoint, value: rows }));
}

export const definition = {
  id: "stream.snapshot-identity",
  law: {
    statement:
      "Canonical echoes replace their own optimistic send, retain its context, and applying the same snapshot twice preserves all rows.",
    authority: "README conversation stream, clientId reconciliation",
    limits: "Up to twenty sends including repeated text and pending web inputs.",
  },
  histories: {
    arbitrary: fc.array(fc.record({ text: fc.string(), observed: fc.boolean(), pending: fc.boolean() }), { maxLength: 20 }),
    runs: 100,
    fixedSeeds: [312],
    fixed: [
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
