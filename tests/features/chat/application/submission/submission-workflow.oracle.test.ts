/**
 * Only the first accepted turn commits a replacement fork. If the source advanced or cannot be checked,
 * both conversations remain available.
 *
 * ```ts
 * submitText(host, "edited prompt") // → a refused first turn leaves the source unarchived
 * ```
 */
import { setImmediate as settle } from "node:timers/promises";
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
  owns: [
    "src/features/chat/application/threads/thread-start-command.ts#createThreadStartCommand",
    "src/features/chat/application/submission/submission-workflow.ts",
    "src/features/chat/application/threads/fork-replacement.ts",
  ],
  async driver({ failures, source }, observe) {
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

        observe("retry", [activeThreadId(test.sessionActor.getSnapshot()), test.archiveSource.mock.calls, visible()]);
      }
      const sent = deferred();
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
      if (source === "advanced") test.latestTurnId.mockResolvedValue("another turn");
      if (source === "unreadable") test.latestTurnId.mockRejectedValue(new Error("source read unavailable"));
      if (source === "archive refused") test.archiveSource.mockResolvedValue(false);
      if (source === "archive error") test.archiveSource.mockRejectedValue(new Error("archive unavailable"));
      acknowledgement.resolve({ turnId: "first" });
      const accepted = await sending;
      const acceptedInput: readonly UserInput[] = test.startTurn.mock.calls.at(-1)?.[0]?.input ?? [];
      await settle();
      const notices = test.notify.mock.calls.map(([message]) => String(message)).join(" ");
      const reason =
        source === "advanced"
          ? /changed|advanced/i
          : source === "unreadable"
            ? /source read unavailable/i
            : source === "archive error"
              ? /archive unavailable/i
              : /archiv/i;
      observe("accepted", {
        turnAccepted: accepted,
        forksCreated: test.forkThread.mock.calls.length,
        submittedTo: test.startTurn.mock.calls.map(([params]) => params.threadId),
        text: acceptedInput.filter((item) => item.type === "text").map((item) => item.text),
        visible: visible(),
        archive: test.archiveSource.mock.calls,
        warningIfNeeded: source === "unchanged" || reason.test(notices),
      });
    } finally {
      scope.dispose();
      test.sessionActor.stop();
    }
  },
});
