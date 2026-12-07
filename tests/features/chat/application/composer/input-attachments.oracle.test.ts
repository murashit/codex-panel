import { setImmediate as settle } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type {
  ComposerAttachmentHandler,
  ComposerAttachmentSaveResult,
} from "../../../../../src/features/chat/application/composer/attachments";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { attachmentFixture, attachmentSaveResult, createInput, resumeComposerThread } from "../../support/composer-input-fixture";
import { sessionFixture } from "../../support/state";
import { definition } from "./input-attachments.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/composer/attachment-transfers.ts"],
  driver: async ({ threadId, outcome }, observe) => {
    const earlier = deferred<ComposerAttachmentSaveResult>();
    const current = deferred<ComposerAttachmentSaveResult>();
    const onAttachmentError = vi.fn();
    const { input, sessionActor } = createInput({
      sessionActor: createChatSessionActor(sessionFixture({ activeThread: { id: "original-thread" } })),
      attachmentHandler: {
        saveFiles: vi
          .fn<ComposerAttachmentHandler["saveFiles"]>()
          .mockReturnValueOnce(earlier.promise)
          .mockReturnValueOnce(current.promise),
      },
      onAttachmentError,
    });
    input.setDraft("Original draft");
    input.transferAttachments([new File(["old image"], "earlier.png")]);
    resumeComposerThread(sessionActor, "another-thread");
    if (threadId === "original-thread") resumeComposerThread(sessionActor, threadId);
    input.setDraft("Current draft");
    input.transferAttachments([new File(["current image"], "current.png")]);
    const pendingDraft = input.draft;
    if (outcome === "resolved") {
      earlier.resolve({ attachments: [attachmentFixture("earlier")], failures: [{ name: "broken.txt", message: "Write failed" }] });
    } else earlier.reject(new Error("Could not create attachment folder"));
    await earlier.promise.catch(() => undefined);

    await settle();
    observe("old transfer", [onAttachmentError.mock.calls, sessionActor.getSnapshot().context.composer.attachmentSavePending]);
    observe("draft before current save", [input.draft === pendingDraft, input.captureInputSnapshot().attachments]);
    current.resolve(attachmentSaveResult([attachmentFixture("current")]));
    await settle();
    observe("current transfer", [
      input.captureInputSnapshot().attachments,
      input.draft,
      sessionActor.getSnapshot().context.composer.attachmentSavePending,
      onAttachmentError.mock.calls,
    ]);
  },
});
