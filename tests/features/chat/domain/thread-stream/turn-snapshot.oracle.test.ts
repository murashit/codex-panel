import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { reconcileTurnSnapshot } from "../../../../../src/features/chat/domain/thread-stream/turn-snapshot";
import { assistantDialogueFixture } from "../../support/dialogue";
import { userDialogue } from "./turn-snapshot.fixture";
import { expectedHistory } from "./turn-snapshot.model";

oracleProperty({
  id: "stream.snapshot-identity",
  owns: ["src/features/chat/domain/thread-stream/turn-snapshot.ts"],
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
  driver(specs, observe) {
    const locals = specs.map(({ text, pending }, index) =>
      Object.freeze({
        ...userDialogue(`${pending ? "local-web" : "local-user"}-${index}`, text, "turn", `local-user-${index}`),
        contextAttachments: [{ label: `Context ${index}`, detail: text }],
        referencedFiles: [{ name: `Note ${index}`, path: `${index}.md` }],
        provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: `local-user-${index}` },
      } satisfies ThreadStreamItem),
    );
    const serverItems = specs.flatMap(({ text, observed }, index) =>
      observed ? [Object.freeze(userDialogue(`server-${index}`, text, "turn", `local-user-${index}`))] : [],
    );
    const assistant = Object.freeze(assistantDialogueFixture("assistant", "done", { turnId: "turn" }) satisfies ThreadStreamItem);
    const turnItems = Object.freeze([...serverItems, assistant]);
    const next = reconcileTurnSnapshot(turnItems, Object.freeze(locals));

    observe("first", next);
    observe(
      "replayed",
      reconcileTurnSnapshot(turnItems, next).map((row) =>
        Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)),
      ),
    );
  },
  check: (_, trace, expected) => differs("rows", "identity", trace, expected) ?? pass,
  calibrations: [
    {
      name: "identical sends coalesced",
      law: "identity",
      history: { fixed: "three identical texts" },
      corrupt: (t) => t.map((e) => ({ ...e, value: (e.value as unknown[]).slice(1) })),
    },
  ],
});
