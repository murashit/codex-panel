import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { panelThreadFixture } from "../../../support/panel-thread";
import { definition } from "./restored-title.model";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/threads/workflows/thread-auto-title-work.ts"],
  async driver(history, observe) {
    const { work, generateTitle, renameThread } = workFixture(async () => "Generated");
    const thread = panelThreadFixture({ id: "thread", name: "Manual" });
    const unnamed = { type: "thread-upserted" as const, thread: { ...thread, name: null } };
    const snapshot = (phase: string) =>
      observe(phase, {
        generations: generateTitle.mock.calls.length,
        writes: renameThread.mock.calls.map(([id, title]) => [id, title]),
      });
    try {
      work.applyThreadFact(
        history === "keep manual" ? { type: "thread-renamed", threadId: thread.id, name: "Manual" } : { type: "thread-upserted", thread },
      );
      work.submit(thread.id, titleContext());
      await nextTurn();
      snapshot("named");

      if (history === "clear by rename") work.applyThreadFact({ type: "thread-renamed", threadId: thread.id, name: " " });
      work.applyThreadFact({ type: "thread-archived", threadId: thread.id });
      work.submit(thread.id, titleContext());
      await nextTurn();
      snapshot("archived");

      work.applyThreadFact(history === "clear by upsert" ? unnamed : { type: "thread-unarchived", threadId: thread.id });
      work.submit(thread.id, titleContext());
      if (history !== "keep manual") work.applyThreadFact(unnamed);
      await nextTurn();
      snapshot("restored");
    } finally {
      work.dispose();
    }
  },
});
