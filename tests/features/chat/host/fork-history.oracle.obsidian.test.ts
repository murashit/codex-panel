// @vitest-environment jsdom
/**
 * An unsent fork can page through source history up to the chosen turn without creating a conversation.
 *
 * ```ts
 * session.applyForkDraft(preparation) // → later source turns stay outside the draft
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { appServerAgentMessageFixture, appServerCompletedTurnFixture } from "../../../support/app-server-records";
import { definition } from "./fork-history.model";
import {
  chatHost,
  connectedClient,
  openedChatView,
  requiredButton,
  resumedThread,
  setupViewConnectionHarness,
} from "./view-connection-harness";

setupViewConnectionHarness();
const turn = (id: string, text: string) => appServerCompletedTurnFixture([appServerAgentMessageFixture(id, text)], { id });

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/host/thread-stream/context.obsidian.ts#createChatThreadStreamDependencies",
    "src/features/chat/host/thread-stream/view-projection.ts#selectChatPanelThreadStream",
    "src/features/chat/host/thread-stream/view-projection.ts#projectThreadStreamBlocks",
    "src/features/chat/ui/thread-stream/blocks.ts#historyViewBlocks",
    "src/features/chat/ui/thread-stream/text.dom.tsx#TextHeader",
    "src/features/chat/application/threads/history-controller.ts#HistoryController.loadOlder",
  ],
  async driver(depth, observe) {
    const reads: string[][] = [];
    const older = vi.fn(async (raw: unknown) => {
      const { threadId, cursor } = raw as { threadId: string; cursor: string };
      reads.push([threadId, cursor]);
      if (threadId !== "source") return { data: [], nextCursor: null };
      if (cursor === "before-choice") return { data: [turn("earlier", "Earlier note")], nextCursor: depth === 2 ? "before-earlier" : null };
      if (cursor === "before-earlier") return { data: [turn("opening", "Opening note")], nextCursor: null };
      return { data: [], nextCursor: null };
    });
    const client = connectedClient({
      "thread/resume": vi.fn().mockResolvedValue({
        ...resumedThread("source"),
        initialTurnsPage: {
          data: [turn("later", "Later decision"), turn("chosen", "Chosen response")],
          nextCursor: depth ? "before-choice" : null,
          backwardsCursor: null,
        },
      }),
      "thread/turns/list": older,
    });
    const host = chatHost();
    const source = await openedChatView(client, { host });
    const draft = await openedChatView(client);
    await draft.surface.connect();
    await source.surface.activateThread("source");
    vi.mocked(host.workspace.openForkDraft).mockImplementation(async (preparation) => {
      await draft.surface.applyForkDraft(preparation);
    });
    const chosen = source.containerEl.querySelector<HTMLElement>('[data-codex-panel-block-key="item:chosen"]');
    if (!chosen) throw new Error("Source fixture never displayed the chosen turn");
    requiredButton(chosen, '[aria-label="Fork from here"]').click();
    await nextTask();
    requiredButton(chosen, '[aria-label="Fork"]').click();
    await nextTask();
    const more = () => [...draft.containerEl.querySelectorAll("button")].find((b) => b.textContent === "Load older" && !b.disabled);
    const snapshot = () => ({
      visible: draft.containerEl.textContent.match(/Opening note|Earlier note|Chosen response|Later decision/g) ?? [],
      more: !!more(),
      reads: reads.map((r) => [...r]),
      forkCreations: client.request.mock.calls.filter(([method]) => method === "thread/fork").length,
    });
    observe("fork draft", snapshot());
    for (let i = 0; i < depth; i++) {
      more()?.click();
      await nextTask();
      observe("older page", snapshot());
    }
  },
});
