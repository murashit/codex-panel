import type { ComposerActionState } from "../../domain/composer/action";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionSnapshot } from "../state/model";

export function composerPrimaryAction(
  state: ChatSessionSnapshot,
  draft = state.context.composer.draft,
  ownsSubmittedDraft = false,
): ComposerActionState & { blockedMessage: string | null } {
  const pending = state.context.pendingSubmission;
  if (pending?.matches("cancellable")) {
    return { action: "cancel-web", actionDisabled: false, inputReadOnly: true, blockedMessage: null };
  }

  const permission = activePanelOperationDecision(state, "submit");
  const inputReadOnly = pending !== null || permission.kind === "blocked";
  const running = state.matches({ active: "running" });
  const busy = pending !== null || (!ownsSubmittedDraft && state.context.inputClaim !== null);
  if (running && (permission.kind === "blocked" || !draft.trim())) {
    return { action: "interrupt", actionDisabled: busy, inputReadOnly, blockedMessage: null };
  }

  // After a claim, pending attachment saves belong to the next draft.
  const waiting = busy || (!ownsSubmittedDraft && state.context.composer.attachmentSavePending) || (!running && state.hasTag("turn-busy"));
  const blockedMessage = !waiting && permission.kind === "blocked" ? permission.message : null;
  return { action: running ? "steer" : "send", actionDisabled: waiting || inputReadOnly, inputReadOnly, blockedMessage };
}
