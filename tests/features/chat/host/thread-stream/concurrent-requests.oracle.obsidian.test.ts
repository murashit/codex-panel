// @vitest-environment jsdom
/**
 * Answering one card cannot settle another or erase its draft.
 *
 * ```ts
 * requests.resolveUserInput(firstId) // → the second answer remains editable
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { appServerTurnFixture } from "../../../../support/app-server-records";
import { changeInputValue } from "../../../../support/dom";
import { commandApprovalRequestFixture, mcpFormRequestFixture, userInputRequestFixture } from "../../../../support/server-requests";
import { connectedClient, connectionMockState, openedChatView, setupViewConnectionHarness } from "../view-connection-harness";
import { definition } from "./concurrent-requests.model";

setupViewConnectionHarness();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/pending-requests/state.ts#reduceRequestSlice",
    "src/features/chat/application/pending-requests/state.ts#resolveChatRequest",
    "src/features/chat/domain/pending-requests/aggregate.ts#findPendingRequest",
    "src/features/chat/domain/pending-requests/aggregate.ts#hasPendingRequests",
    "src/features/chat/domain/pending-requests/model.ts#approvalActionKind",
    "src/features/chat/domain/pending-requests/model.ts#answersForPendingUserInput",
    "src/features/chat/domain/pending-requests/signatures.ts#pendingRequestFocusSignature",
    "src/features/chat/ui/thread-stream/pending-requests.ts#projectPendingRequestBlock",
    "src/features/chat/host/thread-stream/pending-request-actions.ts",
    "src/features/chat/application/pending-requests/controller.ts",
    "src/features/chat/app-server/inbound/server-requests.ts",
  ],
  async driver({ kind, choice, laterFirst }, observe) {
    const view = await openedChatView(connectedClient());
    try {
      await view.surface.activateThread("thread-1", { focus: false });
      connectionMockState().onNotification?.({
        method: "turn/started",
        params: { threadId: "thread-1", turn: appServerTurnFixture({ id: "turn", status: "inProgress", items: [], itemsView: "full" }) },
      });
      const cards = () => [...view.containerEl.querySelectorAll(".codex-panel__pending-request-card")];
      const card = (name: string) => cards().find((el) => el.textContent.includes(name));
      async function receive(id: number, name: string) {
        const params = { threadId: "thread-1", turnId: "turn", itemId: name };
        const request =
          kind === "command"
            ? commandApprovalRequestFixture(id, { ...params, command: name })
            : kind === "MCP"
              ? mcpFormRequestFixture(
                  id,
                  { type: "object", properties: { note: { type: "string", title: "Note" } } },
                  { ...params, message: name },
                )
              : userInputRequestFixture(id, {
                  ...params,
                  isBlocking: choice !== "Skip",
                  questions: [{ id: "note", header: "Note", question: name, isOther: false, isSecret: false, options: null }],
                });
        const replies: unknown[] = [];
        connectionMockState().onServerRequest?.(request, {
          respond: (value) => replies.push(value),
          reject: (code) => replies.push({ cancelled: code === -32000 }),
        });
        await nextTask();
        return replies;
      }
      function fill(name: string, text: string) {
        const field = card(name)?.querySelector<HTMLInputElement>("input");
        if (field) changeInputValue(field, text);
      }
      function choose(name: string, label: string) {
        const button = [...(card(name)?.querySelectorAll("button") ?? [])].find((el) => el.textContent === label);
        button?.click();
        return button;
      }
      const arrivalOrder = laterFirst ? (["B", "A"] as const) : (["A", "B"] as const);
      const replies = new Map<string, unknown[]>();
      for (const name of arrivalOrder) {
        const title = `Request ${name}`;
        replies.set(name, await receive(name === "A" ? 71 : 72, title));
        fill(title, name === "A" ? "first answer" : "second answer");
      }
      const first = replies.get("A") ?? [];
      const second = replies.get("B") ?? [];
      const previous = choose("Request A", choice);
      await nextTask();
      previous?.click();
      const state = () => ({
        first: [...first],
        second: [...second],
        remaining: cards().map((el) => (el.textContent.includes("Request B") ? "Request B" : "other")),
      });
      observe("first decision", state());
      choose("Request B", kind === "MCP" ? "Accept" : kind === "command" ? "Allow" : "Submit");
      await nextTask();
      observe("second decision", state());
    } finally {
      await view.onClose();
    }
  },
});
