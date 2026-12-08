import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { deferred } from "../../../support/async";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";
import { definition } from "./thread-auto-title-work.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/threads/workflows/thread-auto-title-work.ts"],
  async driver({ id, event }, observe) {
    const generation = deferred<string | null>();
    let attempt = 0;
    const fixture = workFixture((context) => {
      if (context?.userRequest !== titleContext().userRequest || context.assistantResponse !== titleContext().assistantResponse)
        return Promise.resolve("Title from another conversation");
      return ++attempt === 1 ? generation.promise : Promise.resolve("Retried title");
    });
    try {
      if (event === "name cleared" || event === "unarchived") {
        fixture.work.applyThreadFact(
          event === "name cleared"
            ? { type: "thread-renamed", threadId: id, name: "Chosen title" }
            : { type: "thread-archived", threadId: id },
        );
        fixture.work.submit(id, titleContext());
        await nextTurn();
        observe("generation while named or archived", fixture.generateTitle.mock.calls.length > 0);
        fixture.work.applyThreadFact(
          event === "name cleared" ? { type: "thread-renamed", threadId: id, name: null } : { type: "thread-unarchived", threadId: id },
        );
      }
      fixture.work.submit("thread", titleContext());
      await nextTurn();
      // Another completion may request a title before the first suggestion is ready.
      fixture.work.submit("thread", titleContext());
      if (event === "empty then retry" || event === "failure then retry") {
        if (event === "empty then retry") generation.resolve(null);
        else generation.reject(new Error("Title service unavailable"));
        await nextTurn();
        fixture.work.submit("thread", titleContext());
      } else if (event === "name cleared" || event === "unarchived") {
        generation.resolve("Generated title");
      } else if (event === "dispose") {
        fixture.work.dispose();
        fixture.work.submit("thread", titleContext());
        generation.resolve("Generated title");
      } else {
        fixture.work.applyThreadFact(
          event === "rename" ? { type: "thread-renamed", threadId: id, name: "Manual title" } : { type: "thread-archived", threadId: id },
        );
        generation.resolve("Generated title");
      }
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
