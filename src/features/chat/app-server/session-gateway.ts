import type { AppServerClient } from "../../../app-server/connection/client";
import { AppServerRpcError } from "../../../app-server/connection/json-rpc-client";
import type { AppServerRequestClient } from "../../../app-server/services/request-client";
import {
  clearThreadGoal,
  compactThread,
  forkThread,
  listThreadTurns,
  resumeThread,
  setThreadGoal,
  startThread,
  threadActivationSnapshotFromAppServerResponse,
  updateThreadSettings,
} from "../../../app-server/services/threads";
import { interruptTurn, startTurn, steerTurn } from "../../../app-server/services/turns";
import type { RuntimeSettingsPatch } from "../../../domain/runtime/settings";
import type { NoteCandidateProvider } from "../application/composer/note-context";
import type { EffectOutcome } from "../application/effect-outcome";
import type { RuntimeSettingsPort } from "../application/runtime/settings-commands";
import type { ThreadResumeEffects } from "../application/threads/activation";
import type { ThreadGoalEffects } from "../application/threads/goal-commands";
import type { ThreadHistorySource } from "../application/threads/history-controller";
import type { ThreadCommandEffects } from "../application/threads/thread-commands";
import type { ThreadStartEffects } from "../application/threads/thread-start-command";
import type { ChatTurnPort } from "../application/turns/turn-port";
import type { ThreadHistoryPage } from "../domain/thread-stream/history";
import { panelDynamicTools } from "./adapters/dynamic-tool-registration";
import { forkSideChat } from "./adapters/side-chat";
import { createThreadReferenceResolver } from "./adapters/thread-reference-resolver";
import { chatThreadHistoryPageFromNewestFirstTurnsPage } from "./mappers/thread-stream/turn-items";

interface CurrentChatAppServerClientHost {
  currentClient(): AppServerClient | null;
}

interface ChatAppServerGatewayHost extends CurrentChatAppServerClientHost {
  vaultPath: string;
  recordThreadSubscription(threadId: string, client: AppServerClient): void;
}

export function createChatAppServerGateway(host: ChatAppServerGatewayHost) {
  return {
    connectionAvailable: () => host.currentClient() !== null,
    readFileBase64: async (path: string, options: { timeoutMs?: number } = {}): Promise<string | null> => {
      const client = host.currentClient();
      if (!client) return null;
      const response = await client.request("fs/readFile", { path }, options);
      return response.dataBase64;
    },
    threadReferences: (options: { resolveFileReference: NoteCandidateProvider["resolveFileReference"] }) =>
      createThreadReferenceResolver({ currentClient: () => host.currentClient(), ...options }),
    runtimeSettings: createChatRuntimeSettingsAdapter(host),
    threadStart: createChatThreadStartAdapter(host),
    threadHistory: createChatThreadHistoryAdapter(host),
    turn: createChatTurnAdapter(host),
    threadResume: createChatThreadResumeAdapter(host),
    threadCommands: createChatThreadCommandAdapter(host),
    threadGoal: createChatThreadGoalAdapter(host),
  } as const;
}

export type ChatAppServerGateway = ReturnType<typeof createChatAppServerGateway>;

function createChatThreadStartAdapter(host: ChatAppServerGatewayHost): ThreadStartEffects {
  return {
    forkThread: (threadId, options) =>
      runCurrentChatAppServerEffect(host, async (client) => {
        const activation = await forkThread(client, threadId, host.vaultPath, options);
        host.recordThreadSubscription(activation.thread.id, client);
        return activation;
      }),
    forkSideChat: async (sourceThreadId, runtime, isCurrent) => {
      const client = host.currentClient();
      if (!client) return { kind: "not-started" };
      const activation = await forkSideChat(
        client,
        host.vaultPath,
        sourceThreadId,
        runtime,
        () => host.currentClient() === client && isCurrent(),
        (threadId) => {
          host.recordThreadSubscription(threadId, client);
        },
      );
      return activation ? { kind: "completed", value: activation } : { kind: "not-started" };
    },
    startThread: (request) =>
      runCurrentChatAppServerEffect(host, async (client) => {
        const response = await startThread(client, {
          cwd: host.vaultPath,
          serviceTier: request.serviceTier,
          permissions: request.permissions,
          dynamicTools: panelDynamicTools(),
          ...(request.ephemeral ? { ephemeral: true } : {}),
        });
        host.recordThreadSubscription(response.thread.id, client);
        return threadActivationSnapshotFromAppServerResponse(response);
      }),
  };
}

function createChatTurnAdapter(host: ChatAppServerGatewayHost): ChatTurnPort {
  return {
    startTurn: (request) =>
      runCurrentChatAppServerEffect(host, async (client) => {
        const response = await startTurn(client, {
          threadId: request.threadId,
          cwd: host.vaultPath,
          input: request.input,
          clientUserMessageId: request.clientUserMessageId,
        });
        return { turnId: response.turn.id };
      }),
    steerTurn: async (request) => {
      const client = host.currentClient();
      if (!client) return { kind: "not-started" };
      const dispatch = steerTurn(client, request.threadId, request.turnId, request.input, request.clientUserMessageId);
      if (dispatch.kind === "not-dispatched") {
        return { kind: "failed", error: dispatch.error };
      }
      try {
        await dispatch.completion;
      } catch (error) {
        return error instanceof AppServerRpcError ? { kind: "failed", error } : { kind: "delivery-unknown" };
      }
      return { kind: "completed", value: undefined };
    },
    interruptTurn: async (threadId, turnId) => {
      const interrupted = await withCurrentChatAppServerClient(host, async (client) => {
        await interruptTurn(client, threadId, turnId);
        return true;
      });
      return interrupted ?? false;
    },
  };
}

function createChatRuntimeSettingsAdapter(host: CurrentChatAppServerClientHost): RuntimeSettingsPort {
  return {
    updateThreadSettings: async (threadId: string, update: RuntimeSettingsPatch) => {
      const client = host.currentClient();
      if (!client) return { kind: "not-started" };
      try {
        await updateThreadSettings(client, threadId, update);
        return { kind: "accepted" };
      } catch (error) {
        return error instanceof AppServerRpcError ? { kind: "rejected", message: error.message } : { kind: "unknown" };
      }
    },
  };
}

function createChatThreadHistoryAdapter(host: CurrentChatAppServerClientHost): ThreadHistorySource {
  return {
    readHistoryPage: (threadId, cursor, limit): Promise<ThreadHistoryPage | null> =>
      withCurrentChatAppServerClient(host, (client) => readChatThreadHistoryPage(client, threadId, cursor, limit)),
  };
}

function createChatThreadResumeAdapter(host: ChatAppServerGatewayHost): ThreadResumeEffects {
  return {
    resumeThread: async (threadId, adopt) => {
      const client = host.currentClient();
      if (!client) return;
      await resumeThread(client, threadId, host.vaultPath, (response) => {
        host.recordThreadSubscription(response.thread.id, client);
        adopt({
          activation: threadActivationSnapshotFromAppServerResponse(response),
          rolloutPath: response.thread.path,
          activeTurnId: response.initialTurnsPage?.data.find((turn) => turn.status === "inProgress")?.id ?? null,
          initialHistoryPage: response.initialTurnsPage ? chatThreadHistoryPageFromNewestFirstTurnsPage(response.initialTurnsPage) : null,
        });
      });
    },
  };
}

function createChatThreadCommandAdapter(host: ChatAppServerGatewayHost): ThreadCommandEffects {
  return {
    compactThread: (threadId) => runCurrentChatAppServerEffect(host, async (client) => compactThread(client, threadId)),
  };
}

function createChatThreadGoalAdapter(host: CurrentChatAppServerClientHost): ThreadGoalEffects {
  return {
    setThreadGoal: async (threadId, params) => runCurrentChatAppServerEffect(host, (client) => setThreadGoal(client, threadId, params)),
    clearThreadGoal: (threadId) => runCurrentChatAppServerEffect(host, async (client) => clearThreadGoal(client, threadId)),
  };
}

function runCurrentChatAppServerEffect<T>(
  host: CurrentChatAppServerClientHost,
  operation: (client: AppServerClient) => Promise<T>,
): Promise<EffectOutcome<T>> {
  const client = host.currentClient();
  if (!client) return Promise.resolve({ kind: "not-started" });
  return operation(client).then((value) => ({ kind: "completed", value }));
}

async function withCurrentChatAppServerClient<T>(
  host: CurrentChatAppServerClientHost,
  operation: (client: AppServerClient) => Promise<T>,
): Promise<T | null> {
  const client = host.currentClient();
  if (!client) return null;
  return operation(client);
}

async function readChatThreadHistoryPage(
  client: AppServerRequestClient,
  threadId: string,
  cursor: string | null,
  limit = 20,
): Promise<ThreadHistoryPage> {
  return chatThreadHistoryPageFromNewestFirstTurnsPage(await listThreadTurns(client, threadId, cursor, limit));
}
