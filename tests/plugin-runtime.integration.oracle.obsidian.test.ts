// @vitest-environment jsdom
import { setImmediate as nextTask } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import { connectedClient, resumedThread } from "./features/chat/host/view-connection-harness";
import {
  attachTestPanel,
  connectServer,
  resumeRequestedThread,
  setupPluginRuntimeIntegration,
  threadCatalog,
  transport,
} from "./plugin-runtime.integration.fixture";
import { expectedRename } from "./plugin-runtime.integration.model";
import { deferred } from "./support/async";
import { installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

installObsidianDomShims();

setupPluginRuntimeIntegration();

oracleProperty({
  id: "runtime.confirmed-rename",
  owns: [
    "src/plugin-runtime.ts",
    "src/features/threads/app-server/thread-lifecycle-notifications.ts",
    "src/app-server/query/thread-catalog/thread-catalog.ts",
    "src/features/chat/application/threads/activation.ts",
  ],
  law: {
    statement:
      "A confirmed rename remains visible in the catalog and reopened panel even when an older captured resume reply arrives later.",
    authority: "docs/design.md — successful actions are visible wherever the thread appears",
    limits: "Two delivery orders with one captured RPC response and one rename notification.",
  },
  histories: [true, false],
  model: expectedRename,
  async driver(late, observe) {
    let serverName = "Before";
    const gate = deferred<void>();
    const captured = deferred<void>();
    const resume = resumeRequestedThread(async (id) => {
      const snapshot = resumedThread(id, { name: serverName });
      captured.resolve();
      await gate.promise;
      return snapshot;
    });
    const listing = threadListClient(async () => [threadListRecord({ id: "target", name: serverName })]);
    connectServer.mockReturnValue(
      connectedClient({
        "thread/resume": resume,
        "thread/list": vi.fn((params: unknown) => listing.request("thread/list", params as ClientRequestParams<"thread/list">)),
      }),
    );
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const panel = attachTestPanel(plugin, target);
    const catalog = threadCatalog(plugin);
    await catalog.fetchActiveThreads();
    const title = () => catalog.activeThreadsSnapshot()?.find((row) => row.id === "target")?.name;
    const opening = panel.surface.activateThread("target");
    await captured.promise;
    if (!late) {
      gate.resolve();
      await opening;
    }
    serverName = "After";
    transport.emitLine({ method: "thread/name/updated", params: { threadId: "target", threadName: serverName } });
    await nextTask();
    observe("notification", title());
    if (late) {
      gate.resolve();
      await opening;
    }

    observe("settled", [title(), panel.getDisplayText()]);
  },
  check: (_, trace, expected) => differs("confirmed name", "rename", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale resume rolls back visible name",
      law: "rename",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "settled", value: ["Before", "Codex: Before"] }],
    },
  ],
});
