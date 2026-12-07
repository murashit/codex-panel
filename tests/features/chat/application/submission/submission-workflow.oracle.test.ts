import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { submitText } from "../../../../../src/features/chat/application/submission/submission-workflow";
import { deferred } from "../../../../support/async";
import { completed, notStarted, sendWeb, setup } from "./submission-workflow.fixture";
import { definition } from "./submission-workflow.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/submission/submission-workflow.ts"],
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
      const sent = deferred<void>();
      const acknowledgement = deferred<{ turnId: string }>();
      test.startTurn.mockImplementationOnce(() => {
        sent.resolve();
        return acknowledgement.promise.then(completed);
      });
      const sending = submitText(test.host, "edited prompt");
      await sent.promise;
      observe("awaiting acceptance", test.archiveSource.mock.calls.length);
      acknowledgement.resolve({ turnId: "first" });
      const accepted = await sending;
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
});
