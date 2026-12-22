// @vitest-environment jsdom
/**
 * A side question uses a temporary child with the parent's active settings and reference history. Closing
 * it leaves the parent usable.
 *
 * ```ts
 * submitComposer(host) // → /btw Side question sends only in the child
 * ```
 */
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
    "src/domain/runtime/permissions.ts#cloneRuntimeSandboxPolicy",
    "src/features/chat/host/session/turn.ts#createSessionTurn",
    "src/features/chat/host/session/thread.ts#createSessionThreadCommands",
    "src/features/chat/application/slash-commands/execute-runtime.ts#model",
    "src/features/chat/application/slash-commands/execute-thread.ts#btw",
    "src/workspace/panel-coordinator.ts#WorkspacePanelCoordinator.openForkDraftScoped",
    "src/features/chat/app-server/adapters/side-chat.ts",
    "src/features/chat/app-server/inbound/notification-plan.ts#planThreadLifecycle",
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
    const vaultInstructions = "Use plain language in this vault.";
    const forkReply = deferred();
    const boundaryReply = deferred();
    let boundary: { destination: string; boundary: string } | undefined;
    const released: string[] = [];
    const modelChanges: string[][] = [];
    const childModeRequests: string[][] = [];
    const planHistory = history === "side question in plan mode";
    const planMode = {
      mode: "plan",
      settings: { model: "research-model", reasoning_effort: "high", developer_instructions: null },
    } as const;
    const planConfirmed = deferred();
    const unconfirmed = history === "unconfirmed parent model";
    let childAccess: unknown;

    const client = connectedClient({
      "config/read": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"config/read">;
        if (closingBeforeFork && sideCommandStarted && !params.includeLayers) await forkReply.promise;
        return { config: named && params.cwd === "/vault" ? { developer_instructions: vaultInstructions } : {}, layers: null };
      }),
      "thread/list": vi.fn((params: unknown) => list.request("thread/list", params as ClientRequestParams<"thread/list">)),
      "thread/resume": vi.fn(async () => ({
        ...resumedThread("parent"),
        collaborationMode: planHistory ? planMode : null,
        model: named ? "research-model" : "writing-model",
        reasoningEffort: named ? "high" : "low",
        serviceTier: named ? "fast" : "flex",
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
        if (parent.historyMode === "paginated" && params.ephemeral && !params.excludeTurns)
          throw new Error("Full fork history unavailable");
        ephemeralFork = params.threadId === "parent" && params.ephemeral === true;
        const instructions = params.developerInstructions ?? "";
        childAccess = {
          cwd: params.cwd,
          model: params.model,
          effort: params.config?.["model_reasoning_effort"],
          tier: params.serviceTier,
          approval: params.approvalPolicy,
          reviewer: params.approvalsReviewer,
          permission: params.permissions ?? params.sandbox,
          inheritsVaultInstructions: instructions.includes(vaultInstructions),
          hasSideChatBoundary: /inherited fork history is reference context only/iu.test(instructions),
        };
        if (closing) await forkReply.promise;
        forkExists = true;
        child.ephemeral = params.ephemeral === true;
        return { thread: child, model: params.model, reasoningEffort: params.config?.["model_reasoning_effort"] };
      }),
      "thread/settings/update": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"thread/settings/update">;
        if (params.collaborationMode) childModeRequests.push([params.threadId, params.collaborationMode.mode]);
        if (planHistory) await planConfirmed.promise;
        return {};
      }),
      "thread/inject_items": vi.fn(async (raw: unknown) => {
        const { threadId, items } = raw as ClientRequestParams<"thread/inject_items">;
        const text = items
          .flatMap((item) => {
            if (!item || typeof item !== "object" || Array.isArray(item) || item["type"] !== "message" || item["role"] !== "user")
              return [];
            const content = item["content"];
            if (!Array.isArray(content)) return [];
            return content.flatMap((part) =>
              part && typeof part === "object" && !Array.isArray(part) && part["type"] === "input_text" && typeof part["text"] === "string"
                ? [part["text"]]
                : [],
            );
          })
          .join(" ");
        boundary = {
          destination: threadId,
          boundary:
            /inherited history/iu.test(text) && /reference context only/iu.test(text)
              ? "marks inherited history as reference"
              : "does not mark inherited history as reference",
        };
        if (!closing) await boundaryReply.promise;
        return {};
      }),
      "turn/start": vi.fn(async (raw: unknown) => {
        const params = raw as ClientRequestParams<"turn/start">;
        destinations.push([params.threadId, params.input.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("")]);
        return { turn: { id: `${params.threadId}-turn` } };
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
            id: `${threadId}-turn`,
            status: "completed",
            itemsView: "full",
            items: [appServerUserMessageFixture(`${threadId}-prompt`, prompt), appServerAgentMessageFixture(`${threadId}-reply`, answer)],
          }),
        },
      });
    try {
      await source.onOpen();
      await source.surface.activateThread("parent");
      if (unconfirmed) {
        const send = transport.send.bind(transport);
        vi.spyOn(transport, "send").mockImplementation((message) => {
          if ("method" in message && message.method === "thread/settings/update" && message.params.model) {
            modelChanges.push([message.params.threadId, message.params.model]);
            throw new Error("Could not deliver settings change");
          }
          send(message);
        });
        source.surface.setComposerText("/model next-model");
        await submitComposerByEnter(source);
        await flushPromises();
      }
      sideCommandStarted = true;
      source.surface.setComposerText("/btw Side question");
      await submitComposerByEnter(source);
      await flushPromises();
      if (!closingBeforeFork) observe("side conversation access", childAccess);
      if (planHistory) {
        boundaryReply.resolve();
        await flushPromises();
        observe("pending child plan confirmation", { requested: [...childModeRequests], sent: destinations.length > 0 });
        transport.emitLine({
          method: "thread/settings/updated",
          params: {
            threadId: "child",
            threadSettings: {
              disabledPluginIds: [],
              environments: null,
              cwd: "/vault",
              approvalsReviewer: "auto_review",
              sandboxPolicy: { type: "readOnly", networkAccess: false },
              model: "research-model",
              modelProvider: "openai",
              serviceTier: "fast",
              approvalPolicy: "on-request",
              effort: "high",
              summary: null,
              collaborationMode: planMode,
              activePermissionProfile: { id: "research", extends: null },
              multiAgentMode: "explicitRequestOnly",
              personality: null,
            },
          },
        });
        planConfirmed.resolve();
        await flushPromises();
        observe("child question after plan confirmation", destinations);
        return;
      }
      if (unconfirmed) {
        boundaryReply.resolve();
        await flushPromises();
        complete("child", "Side question", "Child only answer.");
        await flushPromises();
        await sidePanel?.onClose();
        source.surface.setComposerText("Continue the original");
        await submitComposerByEnter(source);
        await flushPromises();
        observe("unconfirmed model after the child sends", {
          changes: modelChanges,
          sideSent: destinations.some(([id, text]) => id === "child" && text === "Side question"),
          parentStillWaitingForConfirmation:
            !destinations.some(([id]) => id === "parent") && source.containerEl.textContent.includes("Could not confirm"),
        });
        return;
      }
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
      observe("side setup before sending", { ...boundary, sent: destinations.length > 0 });
      boundaryReply.resolve();
      await flushPromises();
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
        childModeChanges: childModeRequests.filter(([id]) => id === "child"),
        ephemeralFork,
        parentAnswer: source.containerEl.textContent?.includes("Parent only answer."),
        sideTextInParent: /Child only answer|Late side answer/u.test(source.containerEl.textContent ?? ""),
        savedThreads: catalog.activeThreadsSnapshot()?.map((thread) => thread.id),
      });
    } finally {
      planConfirmed.resolve();
      boundaryReply.resolve();
      forkReply.resolve();
      source.containerEl.remove();
      sidePanel?.containerEl.remove();
    }
  },
});
