import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { expect, vi } from "vitest";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import type { ThreadResumeEffects } from "../../../../../src/features/chat/application/threads/activation";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { resumeSnapshot as activation, createThreadActivationFixture } from "../../support/activation";
import { historyPage } from "../../support/thread-stream";
import { expectedActivation } from "./activation.model";

// Alternating ID suffixes start a new activation on every selection.
const selections = fc.oneof(
  ...Array.from({ length: 7 }, (_, i) => {
    const indices = Array.from({ length: i + 2 }, (_, index) => index);
    return fc.record({
      choices: fc.tuple(
        ...indices.map((index) =>
          fc.record({
            thread: fc.constantFrom(`a-${index % 2}`, `b-${index % 2}`),
            fail: fc.boolean(),
          }),
        ),
      ),
      order: fc.shuffledSubarray(indices, { minLength: indices.length, maxLength: indices.length }),
    });
  }),
);

const returning = {
  choices: [
    { thread: "a-0", fail: false },
    { thread: "b-1", fail: true },
    { thread: "a-0", fail: false },
  ],
  order: [2, 1, 0],
};
oracleProperty({
  id: "conversation.activation",
  owns: ["src/features/chat/application/threads/activation.ts"],
  law: {
    statement:
      "Only the latest successful open adopts a conversation and its history; every successful resume records its shared thread fact.",
    authority: "docs/design.md — Which state wins",
    limits: "Two to eight overlapping selections with reordered successes and failures.",
  },
  histories: {
    arbitrary: selections,
    runs: 200,
    fixedSeeds: [20261206],
    fixed: [{ name: "return to A with an earlier A outstanding", history: returning }],
  },
  model: expectedActivation,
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
  check: (_, trace, expected) => differs("selection", "adoption", trace, expected) ?? pass,
  calibrations: [
    {
      name: "older selection overwrites the newer history",
      law: "adoption",
      history: { fixed: "return to A with an earlier A outstanding" },
      corrupt: (t) => t.map((entry, index) => (index === 2 ? { ...entry, value: [true, "a-0", ["reply-0"]] } : entry)),
    },
  ],
});
