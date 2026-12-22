// @vitest-environment jsdom
/**
 * A follow-up steers the current response. After interruption completes, a late old completion cannot end
 * the next turn.
 *
 * ```ts
 * submitComposer(host) // → a refused interrupt reports the error and leaves the turn active
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import { setupWebContextMocks } from "./features/chat/host/obsidian/web-context.fixture";
import { connectedClient, resumedThread, submitComposerByEnter } from "./features/chat/host/view-connection-harness";
import { definition } from "./interrupted-conversation.model";
import { attachTestPanel, connectServer, setupPluginRuntimeIntegration, transport } from "./plugin-runtime.integration.fixture";
import { flushPromises } from "./settings/test-support";
import { appServerAgentMessageFixture, appServerTurnFixture } from "./support/app-server-records";
import { installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";

installObsidianDomShims();
setupPluginRuntimeIntegration();
setupWebContextMocks();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/protocol/request-input.ts#boundedContextParts",
    "src/domain/text/text.ts#splitUtf8Context",
    "src/app-server/services/turns.ts#startTurn",
    "src/app-server/services/turns.ts#steerTurn",
    "src/app-server/services/turns.ts#interruptTurn",
    "src/features/chat/app-server/session-gateway.ts#createChatTurnAdapter",
    "src/features/chat/host/obsidian/web-context.obsidian.ts#readWebUrl",
    "src/features/chat/application/submission/submission-workflow.ts#submissionDestination",
    "src/features/chat/application/submission/submission-workflow.ts#deliverTurn",
    "src/features/chat/application/submission/submission-workflow.ts#steerTurn",
    "src/features/chat/application/submission/submission-workflow.ts#startTurn",
    "src/features/chat/application/state/session-machine.ts",
    "src/features/chat/app-server/inbound/notification-routing.ts#routeServerNotification",
  ],
  async driver(history, observe) {
    const commands: unknown[][] = [];
    let serial = 0;
    let firstInterrupt = true;
    const refusal = "Server refused to stop this turn.";
    const text = (input: ClientRequestParams<"turn/start">["input"]) =>
      input.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("");
    const client = connectedClient({
      "thread/resume": vi.fn(async () => resumedThread("research")),
      "turn/start": vi.fn(async (raw: unknown) => {
        const { threadId, input, additionalContext } = raw as ClientRequestParams<"turn/start">;
        commands.push([
          "send",
          threadId,
          text(input),
          Object.values(additionalContext ?? {}).some((item) => item?.value.includes("Readable article")),
        ]);
        return { turn: { id: `turn-${++serial}` } };
      }),
      "turn/steer": vi.fn(async (raw: unknown) => {
        const { threadId, expectedTurnId, input, additionalContext } = raw as ClientRequestParams<"turn/steer">;
        const payload = text(input);
        commands.push([
          "steer",
          threadId,
          expectedTurnId,
          {
            hasDetail: payload.includes("One more detail"),
            hasArticle: Object.values(additionalContext ?? {}).some(
              (item) => item?.kind === "untrusted" && item.value.includes("Readable article"),
            ),
          },
        ]);
        return { turnId: expectedTurnId };
      }),
      "turn/interrupt": vi.fn(async (raw: unknown) => {
        const { threadId, turnId } = raw as ClientRequestParams<"turn/interrupt">;
        commands.push(["interrupt", threadId, turnId]);
        if (firstInterrupt) {
          firstInterrupt = false;
          if (history.refusal) throw new Error(refusal);
        }
        return {};
      }),
    });
    connectServer.mockReturnValue(client);
    const origin = leaf();
    const plugin = await pluginWithLeaves([origin]);
    const panel = attachTestPanel(plugin, origin);
    document.body.append(panel.containerEl);
    const interruptButton = () => panel.containerEl.querySelector<HTMLButtonElement>('[aria-label="Interrupt"]');
    const busy = () => !!interruptButton();
    const visible = () => ({
      busy: busy(),
      currentResponse: panel.containerEl.textContent.includes("Current answer."),
      obsoleteResponse: panel.containerEl.textContent.includes("Obsolete answer."),
    });
    const send = async (message: string) => {
      panel.surface.setComposerText(message);
      await submitComposerByEnter(panel);
      await flushPromises();
    };
    const finish = async (id: string, status: "completed" | "interrupted", answer?: string) => {
      transport.emitLine({
        method: "turn/completed",
        params: {
          threadId: "research",
          turn: appServerTurnFixture({
            id,
            status,
            itemsView: "full",
            items: answer ? [appServerAgentMessageFixture(`${id}-answer`, answer)] : [],
          }),
        },
      });
      await flushPromises();
    };
    try {
      await panel.onOpen();
      await panel.surface.activateThread("research");
      await send("First question");
      await send(history.web ? "/web https://example.com One more detail" : "One more detail");
      observe("follow-up in the conversation", {
        shown: panel.containerEl.textContent.includes("One more detail"),
        updateFailed: panel.containerEl.textContent.includes("could not update the conversation"),
      });
      interruptButton()?.click();
      await flushPromises();
      if (history.refusal) {
        observe("interrupt refused", {
          busy: busy(),
          retryable: interruptButton()?.disabled === false,
          explained: panel.containerEl.textContent.includes(refusal),
        });
        interruptButton()?.click();
        await flushPromises();
      }
      observe("interrupt requested", { commands: commands.slice(), busy: busy() });
      await finish("turn-1", "interrupted");
      observe("interrupted", busy());
      await send(history.web ? "/web https://example.com/ Next question" : "Next question");
      observe("new message", { destination: commands.at(-1), canInterrupt: interruptButton()?.disabled === false });
      for (const [turnId, delta] of [
        ["turn-2", "Live research preview"],
        ["turn-1", "Late interrupted preview"],
      ]) {
        transport.emitLine({
          method: "item/agentMessage/delta",
          params: { threadId: "research", turnId, itemId: `${turnId}-answer`, delta },
        });
      }
      await flushPromises();
      observe("streaming new response", {
        currentPreview: panel.containerEl.textContent.includes("Live research preview"),
        obsoletePreview: panel.containerEl.textContent.includes("Late interrupted preview"),
        busy: busy(),
      });
      const obsolete = () => finish("turn-1", "interrupted", "Obsolete answer.");
      const current = () => finish("turn-2", "completed", "Current answer.");
      const oldFirst = history.lateFirst;
      await (oldFirst ? obsolete() : current());
      observe("first delivery", visible());
      await (oldFirst ? current() : obsolete());
      observe("both delivered", visible());
    } finally {
      await panel.onClose();
      panel.containerEl.remove();
    }
  },
});
