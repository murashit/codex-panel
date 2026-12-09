import { vi } from "vitest";
import { WEB_CONTEXT_KEY } from "../../../../../src/domain/input/input";
import { localUserDialogueItemFromInput } from "../../../../../src/features/chat/application/submission/local-user-dialogue";
import type { ThreadHistoryPage } from "../../../../../src/features/chat/domain/thread-stream/history";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { historyFixture } from "../../application/threads/history-controller.fixture";
import { userDialogueFixture } from "../../support/dialogue";
import { historyPage, sessionStreamItems } from "../../support/thread-stream";

export function userDialogue(
  id: string,
  text: string,
  turnId: string,
  clientId?: string,
): Extract<ThreadStreamItem, { dialogueKind: "user" }> {
  return userDialogueFixture(id, text, { copyText: text, turnId, ...(clientId ? { clientId } : {}) });
}

export async function replayConfirmedSource(source: "note" | "web page") {
  const prompt = "Review this source";
  const server = userDialogueFixture("saved", prompt, { turnId: "first" });
  const neighbor = userDialogueFixture("other", prompt, { turnId: "second" });
  const read = vi
    .fn<() => Promise<ThreadHistoryPage>>()
    .mockResolvedValueOnce(historyPage({ second: [neighbor] }, "older"))
    .mockResolvedValueOnce(historyPage({ first: [server] }));
  const { loader, sessionActor } = historyFixture(read);
  const sources = () =>
    sessionStreamItems(sessionActor.getSnapshot()).flatMap((item) =>
      item.kind === "dialogue" && item.role === "user"
        ? [
            [
              item.id,
              [
                ...(item.referencedFiles ?? []).map((file) => file.path),
                ...(item.contextAttachments ?? []).map((attachment) => attachment.detail),
              ],
            ],
          ]
        : [],
    );
  try {
    const target = { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
    const item = localUserDialogueItemFromInput({
      id: "local-user-1",
      clientId: "submitted",
      text: prompt,
      codexInput: [
        source === "note"
          ? { type: "fileReference", name: "Design", path: "Design.md" }
          : { type: "additionalContext", kind: "untrusted", key: WEB_CONTEXT_KEY, value: "Source: https://example.org/article\n\nArticle" },
      ],
    });
    sessionActor.send({ type: "turn.optimistic-started", target, item });
    sessionActor.send({ type: "turn.start-acknowledged", target, turnId: "first", anchorItemId: item.id });
    const receipt = { ...server, clientId: "submitted" };
    sessionActor.send({ type: "thread-stream.user-message-observed", item: receipt });
    sessionActor.send({ type: "turn.completed", turnId: "first", outcome: "completed", turnItems: [] });
    const confirmed = sources();
    await loader.loadLatest("thread", "refresh");
    const latest = sources();
    await loader.loadOlder();
    return { confirmed, latest, older: sources() };
  } finally {
    sessionActor.stop();
  }
}

export async function replayPendingWebSource() {
  const prompt = "Review this source";
  const read = vi
    .fn<() => Promise<ThreadHistoryPage>>()
    .mockResolvedValueOnce(historyPage({ first: [userDialogueFixture("other", prompt, { turnId: "first" })] }))
    .mockResolvedValueOnce(
      historyPage({
        first: [
          userDialogueFixture("other", prompt, { turnId: "first" }),
          userDialogueFixture("saved", prompt, { turnId: "first", clientId: "local-steer-1" }),
        ],
      }),
    );
  const { loader, sessionActor } = historyFixture(read);
  try {
    sessionActor.send({ type: "turn.started", threadId: "thread", turnId: "first" });
    // Web import has its own local row identity. Codex echoes the steer request's client ID, never the import ID.
    sessionActor.send({
      type: "thread-stream.pending-steer-added",
      item: localUserDialogueItemFromInput({
        id: "web-import-1",
        clientId: "local-steer-1",
        interaction: "steer",
        turnId: "first",
        text: prompt,
        codexInput: [
          { type: "additionalContext", kind: "untrusted", key: WEB_CONTEXT_KEY, value: "Source: https://example.org/article\n\nArticle" },
        ],
      }),
    });
    await loader.loadLatest("thread", "refresh");
    const displayed = () =>
      sessionStreamItems(sessionActor.getSnapshot()).flatMap((item) =>
        item.kind === "dialogue" && item.role === "user"
          ? [[item.id, (item.contextAttachments ?? []).map((attachment) => attachment.detail)]]
          : [],
      );
    const before = displayed();
    await loader.loadLatest("thread", "refresh");
    return { before, after: displayed() };
  } finally {
    sessionActor.stop();
  }
}
