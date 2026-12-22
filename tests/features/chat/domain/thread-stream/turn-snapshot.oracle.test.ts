/**
 * Recorded IDs and submission receipts tie messages to their notes. Repeated wording cannot transfer a
 * source between messages.
 *
 * ```ts
 * readHistoryWithContext(current, page, atStart, mode, offPage) // → equal text alone cannot replace a pending message
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { reconcileTurnSnapshot } from "../../../../../src/features/chat/domain/thread-stream/turn-snapshot";
import { historyFixture } from "../../application/threads/history-controller.fixture";
import { assistantDialogueFixture } from "../../support/dialogue";
import { sessionStreamItems } from "../../support/thread-stream";
import { replayConfirmedSource, replayPendingWebSource, userDialogue } from "./turn-snapshot.fixture";
import { definition } from "./turn-snapshot.model";

function notes(rows: readonly ThreadStreamItem[]) {
  return rows.map((row) => [row.id, row.kind === "dialogue" && row.role === "user" ? (row.referencedFiles?.[0]?.path ?? null) : null]);
}
function files(path: string) {
  return { referencedFiles: [{ name: path, path }] };
}

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/domain/thread-stream/turn-snapshot.ts",
    "src/features/chat/domain/thread-stream/history.ts#readHistoryWithContext",
    "src/features/chat/domain/thread-stream/history.ts#pendingPromptReferences",
    "src/features/chat/application/state/thread-stream.ts#mergeHistoryPage",
    "src/features/chat/application/state/transitions.ts#reduceTurnCompletedTransition",
    "src/features/chat/application/state/thread-stream.ts#reduceThreadStreamSlice",
  ],
  async driver(h, observe) {
    if ("pendingWeb" in h) {
      const { before, after } = await replayPendingWebSource();
      observe("unrelated prompt", before);
      observe("web follow-up confirmed", after);
      return;
    }
    if ("confirmedSource" in h) {
      const { confirmed, latest, older } = await replayConfirmedSource(h.confirmedSource);
      observe("confirmed source", confirmed);
      observe("different prompt on the latest page", latest);
      observe("source on the older page", older);
      return;
    }
    if ("completion" in h) {
      const { sessionActor: session } = historyFixture();
      try {
        const target = { threadId: "thread", revision: session.getSnapshot().context.panelTargetRevision };
        const local = { ...userDialogue("local-user-1", "Repeat", "t", "local-user-1"), ...files("Prompt.md") };
        const steer = { ...userDialogue("local-steer-2", "Repeat", "t", "local-steer-2"), ...files("Follow-up.md") };
        session.send({ type: "turn.optimistic-started", target, item: local });
        session.send({ type: "turn.start-acknowledged", target, anchorItemId: local.id, turnId: "t" });
        session.send({ type: "thread-stream.user-message-observed", item: userDialogue("prompt", "Repeat", "t", local.id) });
        session.send({ type: "turn.steer-pending", target, item: steer });
        if (h.steer === "refused") session.send({ type: "thread-stream.pending-steer-removed", clientId: steer.id });
        session.send({
          type: "thread-stream.user-message-observed",
          item: h.steer === "own" ? userDialogue("follow-up", "Repeat", "t", steer.id) : userDialogue("foreign", "Repeat", "t"),
        });
        session.send({
          type: "turn.completed",
          turnId: "t",
          outcome: "completed",
          turnItems: h.completion === "answer" ? [assistantDialogueFixture("answer", "Answer", { turnId: "t" })] : [],
        });
        observe("after the completion summary", notes(sessionStreamItems(session.getSnapshot())));
      } finally {
        session.stop();
      }
      return;
    }
    const locals = h.sends.map(
      ({ text, web }, i) =>
        ({
          ...userDialogue(`${web ? "web" : "local-user"}-${i}`, text, "t", `local-user-${i}`),
          ...files(`${i}.md`),
          provenance: { source: "localUser", channel: "optimistic", interaction: "prompt", sourceId: `local-user-${i}` },
        }) satisfies ThreadStreamItem,
    );
    const receipts = h.sends.flatMap(({ text, receipt }, i) =>
      receipt === "none" ? [] : [userDialogue(`server-${i}`, text, "t", receipt === "own" ? `local-user-${i}` : undefined)],
    );
    const answer = assistantDialogueFixture("answer", "Answer", { turnId: "t" });
    const snapshot = [...receipts, answer];
    const first = reconcileTurnSnapshot(snapshot, locals);
    const observeHistory = (step: string, rows: readonly ThreadStreamItem[]) => {
      const users = rows.filter((row) => row.kind === "dialogue" && row.role === "user");
      observe(
        `${step}: notes by message`,
        notes(users).sort(([a], [b]) => String(a).localeCompare(String(b))),
      );
      observe(
        `${step}: local send order`,
        users.flatMap((row) => row.referencedFiles?.map((file) => file.path) ?? []),
      );
      observe(
        `${step}: reply`,
        rows.flatMap((row) => (row.kind === "dialogue" && row.role === "assistant" ? [row.text] : [])),
      );
    };
    observeHistory("first", first);
    observeHistory("replay", reconcileTurnSnapshot(snapshot, first));
    observeHistory("after live receipts", reconcileTurnSnapshot(snapshot, locals, [...receipts, { ...answer, text: "Newer answer" }]));
  },
});
