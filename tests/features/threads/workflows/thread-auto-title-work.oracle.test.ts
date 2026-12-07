import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { deferred } from "../../../support/async";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";
import { definition } from "./thread-auto-title-work.model";

oracleProperty({
  ...definition,
  owns: ["src/features/threads/workflows/thread-auto-title-work.ts"],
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
});
