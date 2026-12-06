import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { submitText } from "../../../../../src/features/chat/application/submission/submission-workflow";
import { notStarted, sendWeb, setup } from "./submission-workflow.fixture";
import { expectedHistory } from "./submission-workflow.model";

oracleProperty({
  id: "submission.fork-retry",
  owns: ["src/features/chat/application/submission/submission-workflow.ts"],
  law: {
    statement:
      "A rejected first turn retains the created fork. Retrying publishes only one fork and archives its source exactly once after acceptance.",
    authority: "README — deferred fork and archive",
    limits: "One to five failed direct or web submissions, then acceptance.",
  },
  histories: {
    arbitrary: fc.array(fc.record({ rejected: fc.boolean(), web: fc.boolean() }), { minLength: 1, maxLength: 5 }),
    runs: 100,
    fixedSeeds: [910],
    fixed: [
      {
        name: "rejected web then direct retry",
        history: [
          { web: true, rejected: true },
          { web: false, rejected: false },
        ],
      },
    ],
  },
  model: expectedHistory,
  async driver(failures, observe) {
    const test = setup();
    const begin = vi.spyOn(test.host.forkReplacement, "beginPublication");
    try {
      for (const { rejected, web } of failures) {
        if (rejected) test.startTurn.mockRejectedValueOnce(new Error("turn rejected"));
        else test.startTurn.mockResolvedValueOnce(notStarted());
        if (web) await sendWeb(test.host).sending;
        else await submitText(test.host, "edited prompt");

        observe("retry", [
          activeThreadId(test.sessionActor.getSnapshot()),
          test.sessionActor.getSnapshot().context.pendingSubmission,
          test.archiveSource.mock.calls,
          test.publication.finish.mock.calls.at(-1),
        ]);
      }
      const accepted = await submitText(test.host, "edited prompt");
      observe("accepted", [
        accepted,
        test.forkThread.mock.calls.length,
        test.startTurn.mock.calls.map(([params]) => params.threadId),
        begin.mock.calls,
        test.archiveSource.mock.calls,
      ]);
    } finally {
      test.sessionActor.stop();
    }
  },
  check: (_, trace, expected) => differs("fork", "retry", trace, expected) ?? pass,
  calibrations: [
    {
      name: "rejected turn archives the source",
      law: "retry",
      history: { fixed: "rejected web then direct retry" },
      corrupt: (t) => [{ checkpoint: "retry", value: ["forked", null, [["source", false]], [false]] }, ...t.slice(1)],
    },
  ],
});
