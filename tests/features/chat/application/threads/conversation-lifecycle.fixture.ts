import { vi } from "vitest";
import type { ClientRequestParams } from "../../../../../src/app-server/connection/rpc-messages";
import { flushPromises } from "../../../../settings/test-support";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../../support/app-server-records";
import { markdownFileFixture } from "../../../../support/vault-file";
import {
  connectedClient,
  connectionMockState,
  openedChatView,
  resumedThread,
  submitComposerByEnter,
} from "../../host/view-connection-harness";
import type { ReferenceReplay } from "./conversation-lifecycle.model";

export async function replayReferencedSubmissions(visible: ReferenceReplay) {
  const prompt = "Inspect [[Target]]";
  const start = vi.fn(async (_raw: unknown) => ({ turn: { id: "turn" } }));
  const steer = vi.fn(async (_raw: unknown) => ({ turnId: "turn" }));
  const list = vi.fn().mockResolvedValue({ data: [], nextCursor: null });
  const client = connectedClient({
    "thread/resume": vi.fn(async (raw: unknown) => resumedThread((raw as ClientRequestParams<"thread/resume">).threadId)),
    "thread/turns/list": list,
    "turn/start": start,
    "turn/steer": steer,
  });
  const view = await openedChatView(client);
  const first = markdownFileFixture("First/Target.md");
  const second = markdownFileFixture("Second/Target.md");
  const resolve = vi.mocked(view.app.metadataCache.getFirstLinkpathDest);
  const send = async (text: string) => {
    view.surface.setComposerText(text);
    await submitComposerByEnter(view);
    await flushPromises();
  };
  const rows = () =>
    [...view.containerEl.querySelectorAll(".codex-panel__stream-item--user")].map((row) => {
      const details = row.querySelector(".codex-panel__context-items")?.textContent ?? "";
      return [first, second].filter((note) => details.includes(note.path)).map((note) => note.path);
    });
  await view.surface.activateThread("research");
  resolve.mockReturnValue(first);
  await send(prompt);
  // The same wiki link now resolves to a different note in the vault.
  resolve.mockReturnValue(second);
  await send(prompt);
  const echo = (id: string, raw: unknown) =>
    appServerUserMessageFixture(id, prompt, {
      clientId: (raw as ClientRequestParams<"turn/start"> | ClientRequestParams<"turn/steer"> | undefined)?.clientUserMessageId ?? null,
    });
  const turn = appServerCompletedTurnFixture([echo("first", start.mock.calls[0]?.[0]), echo("second", steer.mock.calls[0]?.[0])], {
    id: "turn",
  });
  const partial = {
    ...turn,
    items: visible === "only the follow-up is confirmed before disconnect" ? turn.items.slice(1) : turn.items.slice(0, 1),
  };
  const notify = connectionMockState().onNotification;
  const summary = { ...turn, items: [], itemsView: "notLoaded" as const };
  if (visible !== "disconnect before completion" && !visible.startsWith("live ")) {
    for (const item of visible === "both confirmed before partial history" ? turn.items : partial.items) {
      notify?.({ method: "item/completed", params: { threadId: "research", turnId: "turn", completedAtMs: 2, item } });
    }
    notify?.({ method: "turn/completed", params: { threadId: "research", turn: summary } });
  }
  await flushPromises();
  const beforeReconnect = rows();
  list.mockResolvedValue({ data: [partial], nextCursor: null });
  await send("/reconnect");
  const partialHistory = rows();
  let liveRows: ReturnType<typeof rows> | undefined;
  if (visible.startsWith("live ")) {
    notify?.({ method: "turn/started", params: { threadId: "research", turn: { ...summary, status: "inProgress" } } });
    const item = echo("second", steer.mock.calls[0]?.[0]);
    if (visible === "live item start confirms the follow-up") {
      notify?.({ method: "item/started", params: { threadId: "research", turnId: "turn", startedAtMs: 1, item } });
    } else {
      notify?.({ method: "item/completed", params: { threadId: "research", turnId: "turn", completedAtMs: 2, item } });
    }
    await flushPromises();
    liveRows = rows();
    notify?.({ method: "turn/completed", params: { threadId: "research", turn: summary } });
    await flushPromises();
  }
  list.mockResolvedValue({ data: [turn], nextCursor: null });
  await send("/reconnect");
  const reconnected = rows();
  await view.surface.activateThread("another-conversation");
  await flushPromises();
  const otherConversation = rows();
  let replayedSteering: string[] | undefined;
  if (
    visible === "only the initial prompt is confirmed before disconnect" ||
    visible === "only the follow-up is confirmed before disconnect"
  ) {
    await view.onClose();
    // A newly opened panel has no memory of which request was sent while the turn was already running.
    // Only the server's receipt for one of the two equal-text submissions survives in this history.
    list.mockResolvedValue({
      data: [{ ...partial, items: [...partial.items, appServerAgentMessageFixture("answer", "Reviewed")] }],
      nextCursor: null,
    });
    const reopened = await openedChatView(client);
    try {
      await reopened.surface.activateThread("research");
      await flushPromises();
      const details = reopened.containerEl.querySelector<HTMLDetailsElement>(".codex-panel__activity-group");
      details?.querySelector("summary")?.click();
      replayedSteering = Array.from(reopened.containerEl.querySelectorAll("details[open] .codex-panel__detail-item"))
        .filter((item) => item.querySelector(".codex-panel__detail-label")?.textContent === "steering")
        .map((item) => item.querySelector(".codex-panel__stream-summary")?.textContent ?? "");
    } finally {
      await reopened.onClose();
    }
  }
  return { beforeReconnect, partialHistory, liveRows, reconnected, otherConversation, replayedSteering };
}
