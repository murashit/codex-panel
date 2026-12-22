// @vitest-environment jsdom
/**
 * A goal entered on an empty panel belongs to the new conversation, never to one opened while connecting.
 *
 * ```ts
 * submitComposer(host) // → /goal set Finish the draft saves on the newly created thread
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import { definition } from "./conversation-goal.model";
import { connectedClient, requestMethods, submitComposerByEnter } from "./features/chat/host/view-connection-harness";
import {
  attachTestPanel,
  connectServer,
  resumeRequestedThread,
  setupPluginRuntimeIntegration,
  transport,
} from "./plugin-runtime.integration.fixture";
import { flushPromises } from "./settings/test-support";
import { deferred } from "./support/async";
import { installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";
import { threadGoalFixture } from "./support/thread-goal";

installObsidianDomShims();
setupPluginRuntimeIntegration();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/ui/goal/goal.tsx#GoalPanel",
    "src/features/chat/application/threads/goal-commands.ts#startThreadAndSaveObjective",
    "src/features/chat/application/threads/goal-commands.ts#saveObjective",
    "src/app-server/services/threads.ts#setThreadGoal",
    "src/app-server/query/thread-goal-queries.ts#AppServerThreadGoalQueries.applyNotification",
  ],
  async driver(history, observe) {
    const gate = deferred<ReturnType<typeof connectedClient>>();
    connectServer.mockReturnValue(gate.promise);
    const goals: Array<[string, string | null | undefined]> = [];
    const client = connectedClient({
      "thread/resume": resumeRequestedThread(),
      "thread/goal/set": vi.fn(async (raw: unknown) => {
        const { threadId, objective } = raw as ClientRequestParams<"thread/goal/set">;
        goals.push([threadId, objective]);
        const goal = { ...threadGoalFixture({ threadId, objective: objective ?? "" }), createdAt: 1, updatedAt: 1 };
        transport.emitLine({ method: "thread/goal/updated", params: { threadId, turnId: null, goal } });
        return { goal };
      }),
    });
    const origin = leaf();
    const plugin = await pluginWithLeaves([origin]);
    const panel = attachTestPanel(plugin, origin);
    document.body.append(panel.containerEl);
    try {
      await panel.onOpen();
      panel.surface.setComposerText("/goal set Finish the draft");
      await submitComposerByEnter(panel);
      await flushPromises();
      const navigation = history === "stay" ? undefined : panel.surface.activateThread("other");
      gate.resolve(client);
      await navigation;
      await flushPromises();
      const goalVisible = panel.containerEl.querySelector(".codex-panel__goal-objective")?.textContent === "Finish the draft";
      const summaryVisible = [...panel.containerEl.querySelectorAll(".codex-panel__stream-summary")].some((row) =>
        row.textContent.includes("Finish the draft"),
      );
      observe("after connecting", {
        thread: panel.surface.openPanelSnapshot().threadId,
        created: requestMethods(client).filter((method) => method === "thread/start").length,
        goals,
        visibleGoal: goalVisible === summaryVisible ? goalVisible : "inconsistent goal and summary",
      });
    } finally {
      await panel.onClose();
      panel.containerEl.remove();
    }
  },
});
