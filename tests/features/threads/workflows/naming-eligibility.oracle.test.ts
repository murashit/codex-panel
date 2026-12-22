/**
 * Automatic naming requires an available unnamed thread. Restoring availability alone cannot clear a
 * confirmed name.
 *
 * ```ts
 * work.applyThreadFact(restored) // → an already named conversation stays ineligible
 * ```
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { panelThreadFixture } from "../../../support/panel-thread";
import { definition } from "./naming-eligibility.model";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";
import { operationsFixture } from "./thread-mutation-commands.fixture";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/threads/workflows/thread-auto-title-work.ts",
    "src/features/threads/app-server/workflow-adapters.ts#createThreadMutationAdapter",
  ],
  async driver(steps, observe) {
    const { client, mutations } = operationsFixture();
    const { work, generateTitle, renameThread } = workFixture(async () => "Generated");
    renameThread.mockImplementation(mutations.renameThread);
    const id = "thread";
    const unnamed = { type: "thread-upserted" as const, thread: panelThreadFixture({ id, name: null }) };
    try {
      for (const step of steps) {
        switch (step) {
          case "name":
          case "clear":
          case "blank name":
            work.applyThreadFact({
              type: "thread-renamed",
              threadId: id,
              name: step === "name" ? "Manual" : step === "blank name" ? " " : null,
            });
            break;
          case "listed with name":
            work.applyThreadFact({ type: "thread-upserted", thread: panelThreadFixture({ id, name: "Manual" }) });
            break;
          case "listed without name":
            work.applyThreadFact(unnamed);
            break;
          case "archive":
          case "restore":
            work.applyThreadFact({ type: step === "archive" ? "thread-archived" : "thread-unarchived", threadId: id });
            break;
          case "request":
          case "upsert during request":
            work.submit(id, titleContext());
            if (step === "upsert during request") work.applyThreadFact(unnamed);
            await nextTurn();
            observe("after request", {
              generations: generateTitle.mock.calls.length,
              writes: client.request.mock.calls
                .filter(([method]) => method === "thread/name/set")
                .map(([, params]) => [params.threadId, params.name]),
            });
            break;
        }
      }
    } finally {
      work.dispose();
    }
  },
});
