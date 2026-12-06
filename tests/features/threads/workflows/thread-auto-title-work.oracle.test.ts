import { setImmediate as nextTurn } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { deferred } from "../../../support/async";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";
import { expectedHistory } from "./thread-auto-title-work.model";

oracleProperty({
  id: "title.generation-ownership",
  owns: ["src/features/threads/workflows/thread-auto-title-work.ts"],
  law: {
    statement: "A manual rename or archival supersedes generated title work for that thread; unrelated threads keep their work.",
    authority: "docs/design.md — Which state wins",
    limits: "Two threads and one in-flight generation.",
  },
  histories: ["thread", "other"].flatMap((id) => ["rename", "archive"].map((event) => ({ id, event }))),
  model: expectedHistory,
  async driver({ id, event }, observe) {
    const generation = deferred<string | null>();
    const fixture = workFixture(() => generation.promise);
    try {
      fixture.work.submit("thread", titleContext());
      await nextTurn();
      fixture.work.applyThreadFact(
        event === "rename" ? { type: "thread-renamed", threadId: id, name: "Manual title" } : { type: "thread-archived", threadId: id },
      );
      generation.resolve("Generated title");
      await nextTurn();
      observe(
        "writes",
        fixture.renameThread.mock.calls.map(([target, title]) => [target, title]),
      );
    } finally {
      fixture.work.dispose();
    }
  },
  check: (_, trace, expected) => differs("writes", "ownership", trace, [{ checkpoint: "writes", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "generated title overwrites a manual rename",
      law: "ownership",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "writes", value: [["thread", "Generated title"]] }],
    },
  ],
});
