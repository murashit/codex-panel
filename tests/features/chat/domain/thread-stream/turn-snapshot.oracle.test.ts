import { oracleProperty } from "@tanstack/oracles";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { reconcileTurnSnapshot } from "../../../../../src/features/chat/domain/thread-stream/turn-snapshot";
import { assistantDialogueFixture } from "../../support/dialogue";
import { userDialogue } from "./turn-snapshot.fixture";
import { definition } from "./turn-snapshot.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/domain/thread-stream/turn-snapshot.ts"],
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
});
