// @vitest-environment jsdom
/**
 * A title job belongs to one thread and generation. A confirmed name or removal retires that job without
 * affecting another thread.
 *
 * ```ts
 * work.submit(id, context) // → a manual rename wins over the pending suggestion
 * ```
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClient } from "../../../../src/app-server/connection/client";
import type { ClientRequestParams } from "../../../../src/app-server/connection/rpc-messages";
import {
  attachTestPanel,
  connectServer,
  currentChatHost,
  resumeRequestedThread,
  setupPluginRuntimeIntegration,
  transport,
} from "../../../plugin-runtime.integration.fixture";
import { flushPromises } from "../../../settings/test-support";
import {
  appServerAgentMessageFixture,
  appServerCompletedTurnFixture,
  appServerUserMessageFixture,
} from "../../../support/app-server-records";
import { deferred } from "../../../support/async";
import { installObsidianDomShims } from "../../../support/dom";
import { leaf, pluginWithLeaves } from "../../../support/plugin-fixtures";
import { connectedClient, resumedThread, submitComposerByEnter } from "../../chat/host/view-connection-harness";
import { titleContext, workFixture } from "./thread-auto-title-work.fixture";
import { definition } from "./thread-auto-title-work.model";
import { clientMock, operationsFixture } from "./thread-mutation-commands.fixture";

installObsidianDomShims();
setupPluginRuntimeIntegration();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/app-server/inbound/notification-plan.ts#planChatInboundNotification",
    "src/features/chat/host/session/connection.ts#createSessionConnection",
    "src/features/chat/application/threads/title-context.ts#completedTurnTitleContext",
    "src/features/threads/workflows/thread-auto-title-work.ts",
    "src/features/threads/app-server/workflow-adapters.ts#createThreadMutationAdapter",
  ],
  async driver({ id, event }, observe) {
    if (event === "switch after summary" || event === "switch after independent answer") {
      observe("writes", await titleWritesAfterSwitch(event === "switch after summary" ? "summary" : "notLoaded"));
      return;
    }
    const generation = deferred<string | null>();
    const client = clientMock();
    const connection = deferred();
    let connecting = false;
    const { mutations } = operationsFixture({
      clientAccess: {
        withClient: async (operation) => {
          connecting = true;
          if (event === "rename during connection") await connection.promise;
          return operation(client as unknown as AppServerClient);
        },
      },
    });
    let attempt = 0;
    const fixture = workFixture((context) => {
      if (context?.userRequest !== titleContext().userRequest || context.assistantResponse !== titleContext().assistantResponse)
        return Promise.resolve("Title from another conversation");
      return ++attempt === 1 ? generation.promise : Promise.resolve("Retried title");
    });
    fixture.renameThread.mockImplementation(mutations.renameThread);
    try {
      fixture.work.submit("thread", titleContext());
      await nextTurn();
      fixture.work.submit("thread", titleContext());
      if (event === "empty then retry" || event === "failure then retry") {
        if (event === "empty then retry") generation.resolve(null);
        else generation.reject(new Error("Title service unavailable"));
        await nextTurn();
        fixture.work.submit("thread", titleContext());
      } else if (event === "rename during connection") {
        generation.resolve("Generated title");
        await nextTurn();
        observe("waiting to publish the generated title", connecting);
        fixture.work.applyThreadFact({ type: "thread-renamed", threadId: id, name: "Manual title" });
        connection.resolve();
      } else if (event === "retired suggestion finishes during its replacement") {
        fixture.work.applyThreadFact({ type: "thread-renamed", threadId: id, name: "Manual title" });
        fixture.work.applyThreadFact({ type: "thread-renamed", threadId: id, name: null });
        const replacement = deferred<string | null>();
        fixture.generateTitle.mockReturnValueOnce(replacement.promise);
        fixture.work.submit(id, titleContext());
        generation.resolve("Retired title");
        await nextTurn();
        fixture.work.submit(id, titleContext());
        replacement.resolve("Current title");
      } else if (event === "dispose") {
        fixture.work.dispose();
        fixture.work.submit("thread", titleContext());
        generation.resolve("Generated title");
      } else {
        fixture.work.applyThreadFact(
          event === "rename"
            ? { type: "thread-renamed", threadId: id, name: "Manual title" }
            : { type: event === "delete" ? "thread-deleted" : "thread-archived", threadId: id },
        );
        generation.resolve("Generated title");
      }
      await nextTurn();
      observe(
        "writes",
        client.request.mock.calls.filter(([method]) => method === "thread/name/set").map(([, params]) => [params.threadId, params.name]),
      );
    } finally {
      fixture.work.dispose();
    }
  },
});

async function titleWritesAfterSwitch(itemsView: "summary" | "notLoaded") {
  const writes: string[][] = [];
  const canFinish = deferred();
  const client = connectedClient({
    "thread/start": vi.fn(async () => resumedThread("thread", { name: null })),
    "thread/resume": resumeRequestedThread(),
    "turn/start": vi.fn(async () => ({ turn: { id: "turn" } })),
    "thread/name/set": vi.fn(async (raw: unknown) => {
      const { threadId, name } = raw as ClientRequestParams<"thread/name/set">;
      writes.push([threadId, name]);
      return {};
    }),
  });
  connectServer.mockReturnValue(client);
  const target = leaf();
  const plugin = await pluginWithLeaves([target]);
  vi.spyOn(currentChatHost(plugin).threadTitlePort, "generateTitle").mockImplementation(async ({ userRequest, assistantResponse }) => {
    await canFinish.promise;
    return `${userRequest} / ${assistantResponse}`;
  });
  const panel = attachTestPanel(plugin, target);
  await panel.onOpen();
  try {
    panel.surface.setComposerText("Orchard");
    await submitComposerByEnter(panel);
    await flushPromises();
    const emitItem = (item: ReturnType<typeof appServerUserMessageFixture> | ReturnType<typeof appServerAgentMessageFixture>) =>
      transport.emitLine({ method: "item/completed", params: { threadId: "thread", turnId: "turn", item, completedAtMs: 1 } });
    emitItem(appServerUserMessageFixture("user", "Orchard"));
    const answer = appServerAgentMessageFixture("answer", "Harvest");
    if (itemsView === "notLoaded") emitItem(answer);
    transport.emitLine({
      method: "turn/completed",
      params: { threadId: "thread", turn: appServerCompletedTurnFixture(itemsView === "summary" ? [answer] : [], { itemsView }) },
    });
    await flushPromises();
    await panel.surface.activateThread("other");
    canFinish.resolve();
    await flushPromises();
    return writes;
  } finally {
    canFinish.resolve();
    await panel.onClose();
  }
}
