/**
 * The last requested open controls the panel even if it fails. Earlier successful resumes may still update
 * the shared list.
 *
 * ```ts
 * commands.activate(second) // → a later reply for the first request cannot select it
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import type { ThreadResumeEffects } from "../../../../../src/features/chat/application/threads/activation";
import { type Deferred, deferred, waitForAsyncWork } from "../../../../support/async";
import { threadCatalogFixture } from "../../../../support/thread-catalog";
import { resumeSnapshot as activation, createThreadActivationFixture } from "../../support/activation";
import { historyPage } from "../../support/thread-stream";
import { definition } from "./activation.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/state/session-machine.ts", "src/features/chat/application/threads/activation.ts"],
  async driver({ choices, order }, observe) {
    const replies: Deferred<void>[] = [];
    const resumeThread = vi.fn<ThreadResumeEffects["resumeThread"]>(async (threadId, adopt) => {
      const index = replies.length;
      const reply = deferred();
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
    const { catalog } = threadCatalogFixture(async () => []);
    await catalog.fetchActiveThreads();
    const { commands, sessionActor } = createThreadActivationFixture({
      withThreadActivation: (id, operation) => catalog.withResumePublication(id, operation),
      effects: { resumeThread },
    });
    const openings: Promise<boolean>[] = [];
    sessionActor.send({ type: "panel.restored-thread-applied", threadId: "saved", fallbackTitle: null });
    try {
      for (const choice of choices) {
        openings.push(commands.activate(choice.thread));
        await waitForAsyncWork(() => expect(replies).toHaveLength(openings.length));
      }
      const finalChoice = choices.at(-1);
      if (!finalChoice) throw new Error("Missing selection");
      const joined = commands.activate(finalChoice.thread);
      const focused = commands.activate();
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
          catalog
            .activeThreadsSnapshot()
            ?.map((thread) => thread.id)
            .sort(),
        ]);
      }
      observe("join and focus", [await joined, await focused]);
      const active = activeThreadId(sessionActor.getSnapshot());
      if (active) observe("reopen selected thread", await commands.activate(active));
    } finally {
      sessionActor.send({ type: "panel.disposed" });
      for (const reply of replies) reply.resolve();
      await Promise.all(openings);
    }
  },
});
