import { oracleProperty } from "@tanstack/oracles";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import { submitText } from "../../../../../src/features/chat/application/submission/submission-workflow";
import type { UserInput } from "../../../../../src/generated/app-server/v2/UserInput";
import { deferred } from "../../../../support/async";
import { threadCatalogFixture, threadListRecord } from "../../../../support/thread-catalog";
import { sessionStreamItems } from "../../support/thread-stream";
import { completed, notStarted, sendWeb, setup } from "./submission-workflow.fixture";
import { definition } from "./submission-workflow.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/submission/submission-workflow.ts"],
  async driver(failures, observe) {
    const test = setup();
    const { catalog, scope } = threadCatalogFixture(async (archived) => (archived ? [] : [threadListRecord({ id: "source" })]));
    await catalog.fetchActiveThreads();
    test.host.forkReplacement.beginPublication = (source, mode) => catalog.beginReplacement(source, mode);
    const visible = () =>
      catalog
        .activeThreadsSnapshot()
        ?.map((thread) => thread.id)
        .sort();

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
          visible(),
        ]);
      }
      const sent = deferred<void>();
      const acknowledgement = deferred<{ turnId: string }>();
      test.startTurn.mockImplementationOnce(() => {
        sent.resolve();
        return acknowledgement.promise.then(completed);
      });
      const sending = submitText(test.host, "revised prompt");
      await sent.promise;
      observe("awaiting acceptance", {
        archived: test.archiveSource.mock.calls.length,
        visiblePrompt: sessionStreamItems(test.sessionActor.getSnapshot()).some(
          (item) => item.kind === "dialogue" && item.role === "user" && item.text === "revised prompt",
        ),
      });
      acknowledgement.resolve({ turnId: "first" });
      const accepted = await sending;
      const acceptedInput: readonly UserInput[] = test.startTurn.mock.calls.at(-1)?.[0]?.input ?? [];
      observe("accepted", [
        accepted,
        test.forkThread.mock.calls.length,
        test.startTurn.mock.calls.map(([params]) => params.threadId),
        acceptedInput.filter((item) => item.type === "text").map((item) => item.text),
        visible(),
        test.archiveSource.mock.calls,
      ]);
    } finally {
      scope.dispose();
      test.sessionActor.stop();
    }
  },
});
