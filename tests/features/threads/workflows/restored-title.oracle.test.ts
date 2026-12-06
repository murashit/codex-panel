import { setImmediate as nextTurn } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { panelThreadFixture } from "../../../support/panel-thread";
import { expectedRenames, type TitleHistory } from "./restored-title.model";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";

oracleProperty({
  id: "title.restored-eligibility",
  owns: ["src/features/threads/workflows/thread-auto-title-work.ts"],
  law: {
    statement: "Restoring a thread permits automatic naming only when it has no confirmed title.",
    authority: "Manual titles survive archival and restoration.",
    limits: "One thread, a confirmed name or cleared name, with naming requested before and after restoration.",
  },
  histories: ["keep manual", "clear by rename", "clear by upsert"] satisfies TitleHistory[],
  model: expectedRenames,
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
  check: (_, trace, expected) => differs("writes", "eligibility", trace, expected) ?? pass,
  calibrations: [
    {
      name: "restoration overwrites a manual title",
      history: { enumerated: 0 },
      law: "eligibility",
      corrupt: (trace) => [...trace.slice(0, -1), { checkpoint: "restored", value: { generations: 1, writes: [["thread", "Generated"]] } }],
    },
  ],
});
