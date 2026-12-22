/**
 * Attachment saves belong to the draft that started them. Only that draft waits for the save and receives
 * its result.
 *
 * ```ts
 * input.transferAttachments(files) // → later typing survives, even if the save fails
 * ```
 */
import { setImmediate as settle } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type {
  ComposerAttachmentHandler,
  ComposerAttachmentSaveResult,
} from "../../../../../src/features/chat/application/composer/attachments";
import { composerPrimaryAction } from "../../../../../src/features/chat/application/composer/primary-action";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { deferred } from "../../../../support/async";
import { attachmentFixture, attachmentSaveResult, createInput, resumeComposerThread } from "../../support/composer-input-fixture";
import { sessionFixture } from "../../support/state";
import { definition } from "./input-attachments.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/composer/attachment-transfers.ts",
    "src/features/chat/application/composer/primary-action.ts#composerPrimaryAction",
  ],
  driver: async ({ threadId, outcome, current: currentOutcome, edit: selectionEdit }, observe) => {
    const earlier = deferred<ComposerAttachmentSaveResult>();
    const current = deferred<ComposerAttachmentSaveResult>();
    const onAttachmentError = vi.fn();
    const { input, sessionActor, select, edit, view } = createInput({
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
    const editSeparator = selectionEdit === "before" || selectionEdit === "after";
    const multiline = selectionEdit === "line";
    input.setDraft(editSeparator ? "Current draft continued" : multiline ? "First line\nselected\nLast line" : "Current draft");
    if (multiline) select(11, 19);
    else if (selectionEdit) select(8, 13);
    const currentFiles = [new File(["current image"], "current.png")];
    if (currentOutcome === "partial") currentFiles.push(new File(["another image"], "broken.png"));
    input.transferAttachments(currentFiles);
    if (selectionEdit) {
      if (editSeparator) {
        const index = selectionEdit === "before" ? input.draft.indexOf("\n") : input.draft.lastIndexOf("\n");
        edit(`${input.draft.slice(0, index)}~${input.draft.slice(index + 1)}`);
      }
      edit(`${input.draft} follow-up`);
      select(input.draft.length - 2, input.draft.length);
    }
    const pendingDraft = input.draft;
    if (outcome === "resolved") {
      earlier.resolve({ attachments: [attachmentFixture("earlier")], failures: [{ name: "broken.txt", message: "Write failed" }] });
    } else earlier.reject(new Error("Could not create attachment folder"));
    await earlier.promise.catch(() => undefined);

    await settle();
    observe("old transfer", [onAttachmentError.mock.calls, composerPrimaryAction(sessionActor.getSnapshot()).actionDisabled]);
    observe("draft before current save", [input.draft === pendingDraft, input.captureInputSnapshot().attachments]);
    if (currentOutcome === "rejected") current.reject(new Error("Current save failed"));
    else if (currentOutcome === "partial")
      current.resolve({ attachments: [attachmentFixture("current")], failures: [{ name: "broken.png", message: "Write failed" }] });
    else current.resolve(attachmentSaveResult([attachmentFixture("current")]));
    await settle();
    observe("current transfer", [
      input.captureInputSnapshot().attachments,
      input.draft,
      composerPrimaryAction(sessionActor.getSnapshot()).actionDisabled,
      onAttachmentError.mock.calls.map(
        ([message]) => typeof message === "string" && message.includes(currentOutcome === "partial" ? "broken.png" : "Current save failed"),
      ),
    ]);
    if (selectionEdit) {
      const selection = view.selection();
      edit(`${input.draft.slice(0, selection.start)}on${input.draft.slice(selection.end)}`);
      observe("edit the selected suffix", input.draft.endsWith("follow-on"));
    }
  },
});
