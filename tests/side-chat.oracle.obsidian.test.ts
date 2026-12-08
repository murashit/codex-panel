// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import type { CodexChatView } from "../src/features/chat/host/view.obsidian";
import { connectedClient, resumedThread, submitComposerByEnter } from "./features/chat/host/view-connection-harness";
import {
  attachTestPanel,
  connectServer,
  setupPluginRuntimeIntegration,
  threadCatalog,
  transport,
} from "./plugin-runtime.integration.fixture";
import { flushPromises } from "./settings/test-support";
import { definition } from "./side-chat.model";
import { appServerAgentMessageFixture, appServerTurnFixture, appServerUserMessageFixture } from "./support/app-server-records";
import { deferred } from "./support/async";
import { installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

installObsidianDomShims();
setupPluginRuntimeIntegration();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/workspace/panel-coordinator.ts#WorkspacePanelCoordinator.openForkDraftScoped",
    "src/features/chat/app-server/adapters/side-chat.ts",
    "src/features/chat/application/threads/fork-draft.ts#sideChatDraft",
    "src/features/chat/application/threads/fork-draft.ts#forkRuntimeSettings",
    "src/features/chat/host/session/session.ts#ChatPanelSession.applyForkDraft",
    "src/app-server/services/threads.ts#appServerForkRuntimeSettings",
    "src/workspace/panel-coordinator.ts#WorkspacePanelCoordinator.withNewView",
    "src/features/chat/application/submission/submission-workflow.ts",
  ],
  async driver(history, observe) {
    const parent = threadListRecord({ id: "parent", name: "Original research" });
    const child = threadListRecord({ id: "child", name: "Side question", ephemeral: true });
    let forkExists = false;
    const list = threadListClient(async () => (forkExists ? [parent, child] : [parent]));
    const destinations: string[][] = [];
    let ephemeralFork = false;
    const closing = history.startsWith("close while");
    const closingBeforeFork = history === "close while reading config";
    let sideCommandStarted = false;
    const named = history !== "late child after parent reply";
    const forkReply = deferred<void>();
    const released: string[] = [];
    let childAccess: unknown;
    let configDirectory: string | null | undefined;

    const client = connectedClient({
      "config/read": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"config/read">;
        if (sideCommandStarted && !params.includeLayers) {
          configDirectory = params.cwd;
          if (closingBeforeFork) await forkReply.promise;
        }
        return { config: {}, layers: null };
      }),
      "thread/list": vi.fn((params: unknown) => list.request("thread/list", params as ClientRequestParams<"thread/list">)),
      "thread/resume": vi.fn(async () => ({
        ...resumedThread("parent"),
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        sandbox: { type: "readOnly" },
        activePermissionProfile: named ? { id: "research", extends: null } : null,
      })),
      "thread/unsubscribe": vi.fn(async (raw: unknown) => {
        released.push((raw as ClientRequestParams<"thread/unsubscribe">).threadId);
        return { status: "unsubscribed" };
      }),
      "thread/fork": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"thread/fork">;
        // Codex rejects ephemeral forks of paginated conversations when asked for their full turn history.
        if (parent.historyMode === "paginated" && params.ephemeral && !params.excludeTurns)
          throw new Error("Full fork history unavailable");
        ephemeralFork = params.threadId === "parent" && params.ephemeral === true;
        childAccess = {
          cwd: params.cwd,
          configDirectory,
          approval: params.approvalPolicy,
          reviewer: params.approvalsReviewer,
          permission: params.permissions ?? params.sandbox,
        };
        if (closing) await forkReply.promise;
        forkExists = true;
        child.ephemeral = params.ephemeral === true;
        return { thread: child };
      }),
      "turn/start": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"turn/start">;
        destinations.push([params.threadId, params.input.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("")]);
        return { turn: { id: params.threadId + "-turn" } };
      }),
    });
    connectServer.mockReturnValue(client);
    const origin = leaf(),
      side = leaf();
    const leaves = [origin];
    const plugin = await pluginWithLeaves(leaves);
    const source = attachTestPanel(plugin, origin);
    document.body.append(source.containerEl);
    vi.mocked(plugin.app.workspace.getRightLeaf).mockReturnValue(side as never);
    let sidePanel: CodexChatView | undefined;
    side.setViewState.mockImplementation(async () => {
      sidePanel = attachTestPanel(plugin, side);
      document.body.append(sidePanel.containerEl);
      leaves.push(side);
      await sidePanel.onOpen();
    });
    const complete = (threadId: string, prompt: string, answer: string) =>
      transport.emitLine({
        method: "turn/completed",
        params: {
          threadId,
          turn: appServerTurnFixture({
            id: threadId + "-turn",
            status: "completed",
            itemsView: "full",
            items: [appServerUserMessageFixture(threadId + "-prompt", prompt), appServerAgentMessageFixture(threadId + "-reply", answer)],
          }),
        },
      });
    try {
      await source.onOpen();
      await source.surface.activateThread("parent");
      sideCommandStarted = true;
      source.surface.setComposerText("/btw Side question");
      await submitComposerByEnter(source);
      await flushPromises();
      if (!closingBeforeFork) observe("side conversation access", childAccess);
      if (closing) {
        await sidePanel?.onClose();
        leaves.splice(leaves.indexOf(side), 1);
        await flushPromises();
        source.surface.setComposerText("Continue the original");
        await submitComposerByEnter(source);
        await flushPromises();
        observe(
          "parent sent before fork reply",
          destinations.map((pair) => [...pair]),
        );
        forkReply.resolve();
        await flushPromises();
        complete("parent", "Continue the original", "Parent only answer.");
        await flushPromises();
        const catalog = threadCatalog(plugin);
        await catalog.refreshActiveThreads();
        observe("parent after closing pending child", {
          destinations,
          parentAnswer: source.containerEl.textContent.includes("Parent only answer."),
          savedThreads: catalog.activeThreadsSnapshot()?.map((thread) => thread.id),
          releasedChild: released.includes("child"),
          releasedParent: released.includes("parent"),
          createdChild: forkExists,
          childInitialized: client.request.mock.calls.some(([method]) => method === "thread/inject_items"),
        });
        return;
      }
      complete("child", "Side question", "Child only answer.");
      await flushPromises();
      observe("side answer", {
        childShowsAnswer: sidePanel?.containerEl.textContent?.includes("Child only answer."),
        parentShowsSideAnswer: source.containerEl.textContent?.includes("Child only answer."),
        parentThread: source.surface.openPanelSnapshot().threadId,
      });
      await sidePanel?.onClose();
      leaves.splice(leaves.indexOf(side), 1);
      source.surface.setComposerText("Continue the original");
      await submitComposerByEnter(source);
      await flushPromises();
      const late = () => complete("child", "Side question", "Late side answer.");
      const parentReply = () => complete("parent", "Continue the original", "Parent only answer.");
      const childFirst = history === "late child before parent reply";
      if (childFirst) late();
      else parentReply();
      await flushPromises();
      observe("after the first late delivery", {
        waitingForParent: source.surface.openPanelSnapshot().turnBusy,
        parentAnswer: source.containerEl.textContent?.includes("Parent only answer."),
        sideAnswer: source.containerEl.textContent?.includes("Late side answer."),
      });
      if (childFirst) parentReply();
      else late();
      await flushPromises();
      const catalog = threadCatalog(plugin);
      await catalog.refreshActiveThreads();
      observe("continue in parent", {
        destinations,
        ephemeralFork,
        parentAnswer: source.containerEl.textContent?.includes("Parent only answer."),
        sideTextInParent: /Child only answer|Late side answer/u.test(source.containerEl.textContent ?? ""),
        savedThreads: catalog.activeThreadsSnapshot()?.map((thread) => thread.id),
      });
    } finally {
      forkReply.resolve();
      source.containerEl.remove();
      sidePanel?.containerEl.remove();
    }
  },
});
