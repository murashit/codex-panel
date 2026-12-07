import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import type { ThreadResumeEffects } from "../../../../../src/features/chat/application/threads/activation";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { resumeSnapshot as activation, createThreadActivationFixture } from "../../support/activation";
import { historyPage } from "../../support/thread-stream";
import { definition } from "./activation.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/threads/activation.ts"],
  async driver({ choices, order }, observe) {
    const replies: ReturnType<typeof deferred<void>>[] = [];
    const resumeThread = vi.fn<ThreadResumeEffects["resumeThread"]>(async (threadId, adopt) => {
      const index = replies.length;
      const reply = deferred<void>();
      replies.push(reply);
      await reply.promise;
      adopt(
        activation(threadId, {
          initialHistoryPage: historyPage({
            turn: [
              {
                id: `reply-${index}`,
                text: `Response ${index}`,
                kind: "dialogue",
                role: "assistant",
                dialogueKind: "assistantResponse",
                dialogueState: "completed",
                turnId: "turn",
              },
            ],
          }),
        }),
      );
    });
    const { commands, sessionActor, host, recordResumedThread, readHistoryPage } = createThreadActivationFixture({
      effects: { resumeThread },
    });
    const openings: Promise<boolean>[] = [];
    try {
      for (const choice of choices) {
        openings.push(commands.activate(choice.thread));
        await waitForAsyncWork(() => expect(replies).toHaveLength(openings.length));
      }
      for (const index of order) {
        const choice = choices[index];
        const reply = replies[index];
        if (!choice || !reply) throw new Error("Missing generated resume");
        if (choice.fail) reply.reject(new Error("Generated resume failure"));
        else reply.resolve();

        const adopted = await openings[index];
        observe("reply", [
          adopted,
          activeThreadId(sessionActor.getSnapshot()),
          sessionActor
            .getSnapshot()
            .context.threadStream.history.items.filter((item) => item.kind === "dialogue")
            .map((item) => item.id),
        ]);
      }
      observe("side effects", [
        recordResumedThread.mock.calls.map(([thread]) => thread.id),
        vi.mocked(host.notifyActiveThreadIdentityChanged).mock.calls.length,
        vi.mocked(host.addSystemMessage).mock.calls.length,
        readHistoryPage.mock.calls.length,
      ]);
    } finally {
      sessionActor.send({ type: "panel.disposed" });
      for (const reply of replies) reply.resolve();
      await Promise.all(openings);
    }
  },
});
