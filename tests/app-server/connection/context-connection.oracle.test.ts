import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClientHandlers } from "../../../src/app-server/connection/client";
import type {
  AppServerContextConnectionLease,
  AppServerContextConnectionLeaseHandlers,
} from "../../../src/app-server/connection/context-connection";
import { commandApprovalRequestFixture, permissionsApprovalRequestFixture, userInputRequestFixture } from "../../support/server-requests";
import { answerRequest, contextFixture, leaseHandlers, wireRequestExamples } from "./context-connection.fixture";
import { definition } from "./context-connection.model";
import { clientFixture, deliverProcessExit } from "./fake-transport";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/connection/context-connection.ts",
    "src/app-server/connection/connection-manager.ts#ConnectionManager.constructor",
    "src/app-server/connection/json-rpc-client.ts#JsonRpcClient.handleLine",
    "src/app-server/connection/json-rpc-client.ts#invalidKnownParamsRequest",
    "src/app-server/connection/json-rpc-client.ts#hasRequiredMcpElicitationParams",
    "src/app-server/connection/json-rpc-client.ts#requiredStringFields",
    "src/app-server/connection/json-rpc-client.ts#rpcInboundMessage",
    "src/app-server/connection/client.ts#AppServerClient.constructor",
  ],
  async driver(history, observe) {
    vi.useFakeTimers();
    try {
      async function connect(lease: AppServerContextConnectionLease, handlers: AppServerContextConnectionLeaseHandlers) {
        const opening = lease.connect(handlers).then(
          () => true,
          () => false,
        );
        await vi.runAllTimersAsync();
        const ready = await Promise.race([opening, Promise.resolve(false)]);
        if (!ready) observe("panel connection", "unavailable after initialize reply");
        return ready;
      }
      if (history === "request ID reused after reconnect") {
        vi.stubGlobal("window", globalThis);
        const requests = vi.fn<AppServerClientHandlers["onServerRequest"]>();
        const server = clientFixture({ onServerRequest: requests });
        async function openAndReceive() {
          const opening = server.client.connect().then(
            () => true,
            () => false,
          );
          const init = server.transport.lastRequest("initialize");
          await vi.advanceTimersByTimeAsync(12);
          server.transport.emitLine({ id: init.id, result: { codexHome: "/vault" } });
          if (!(await opening)) return undefined;
          requests.mockClear();
          server.transport.emitLine(commandApprovalRequestFixture(23));
          return requests.mock.lastCall?.[1];
        }
        try {
          const old = await openAndReceive();
          server.client.disconnect();
          const current = await openAndReceive();
          if (!old || !current) {
            observe("reply in the replacement process", "approval request was not delivered");
            return;
          }
          // The old caller may reject the action or ignore it. Neither reply can reach the new process.
          for (const settle of [() => old.respond({ decision: "decline" }), () => old.reject(-32000, "old")]) {
            try {
              settle();
            } catch {
              /* The old connection is closed. */
            }
          }
          current.respond({ decision: "accept" });
          observe(
            "reply in the replacement process",
            server.transport.sent.flatMap((message) =>
              "id" in message && message.id === 23 ? ["result" in message ? message.result : "unexpected reply"] : [],
            ),
          );
        } finally {
          server.client.disconnect();
          vi.unstubAllGlobals();
        }
        return;
      }
      if (history === "process exits and one panel reconnects") {
        const server = contextFixture();
        const panels = [server.connection.createLease(), server.connection.createLease()] as const;
        const live = () => panels.map((panel) => panel.isConnected() || panel.currentClient() !== null);
        const atExit: boolean[][] = [];
        const oldHandlers = panels.map(() =>
          leaseHandlers({ onExit: () => atExit.push(live()), onServerRequest: answerRequest("expired") }),
        );
        try {
          for (const [i, panel] of panels.entries()) {
            const handlers = oldHandlers[i];
            if (!handlers || !(await connect(panel, handlers))) return;
          }
          deliverProcessExit(server.transport);
          observe("panels at process exit", atExit);
          const current = leaseHandlers({ onServerRequest: answerRequest("replacement") });
          if (!(await connect(panels[0], current))) return;
          server.transport.emitLine({ method: "thread/name/updated", params: { threadId: "replacement", threadName: "New" } });
          server.transport.emitLine(userInputRequestFixture(23, { isBlocking: true }));
          const reply = server.transport.sent.find((message) => "id" in message && message.id === 23);
          observe("delivery in replacement process", {
            connected: live(),
            oldDeliveries: oldHandlers.map((panel) => panel.onNotification.mock.calls.length + panel.onServerRequest.mock.calls.length),
            newDeliveries: current.onNotification.mock.calls.map(([notice]) =>
              notice.method === "thread/name/updated" ? notice.params.threadId : notice.method,
            ),
            reply: reply && "result" in reply ? reply.result : null,
          });
        } finally {
          server.connection.dispose();
        }
        return;
      }
      if (typeof history === "string") {
        const server = contextFixture();
        const panel = server.connection.createLease();
        const delivered: (string | number)[] = [];
        const logs: string[] = [];
        const notifications: string[] = [];
        try {
          const connected = await connect(
            panel,
            leaseHandlers({
              onLog: (message) => logs.push(message),
              onNotification: (notification) => notifications.push(notification.method),
              onServerRequest: (request, responder) => {
                delivered.push(request.id);
                responder.respond({});
                return true;
              },
            }),
          );
          if (!connected) return;
          const initialWrites = server.transport.sent.length;
          const initialLogs = logs.length;
          server.transport.emitRawLine("  ");
          const blankIgnored = logs.length === initialLogs;
          const lines = [
            "{broken",
            "null",
            "[]",
            "42",
            "{}",
            '{"id":17}',
            '{"id":18,"result":{},"error":{}}',
            '{"id":false,"method":"extra","params":{}}',
            '{"method":null,"params":{}}',
            '{"method":"","params":{}}',
            '{"method":"thread/name/updated","params":[]}',
            '{"method":"extra","id":"bad-params"}',
          ];
          const diagnosed = lines.map((line) => {
            const before = logs.length;
            try {
              server.transport.emitRawLine(line);
              return logs.length > before;
            } catch {
              return false;
            }
          });
          observe("invalid envelopes", {
            noPanelAction: delivered.length === 0 && notifications.length === 0,
            diagnostics: blankIgnored && diagnosed.every(Boolean),
            noReply: server.transport.sent.length === initialWrites,
          });
          const examples = wireRequestExamples();
          const invalidIds = examples.invalid.map((request, index) => {
            const id = `invalid-${index}`;
            try {
              server.transport.emitLine({ ...request, id });
            } catch {
              // The peer still needs an invalid-params response for this ID.
            }
            return id;
          });
          const errors = server.transport.sent.flatMap((message) =>
            "error" in message && message.error.code === -32602 ? [message.id] : [],
          );
          observe("invalid request", {
            passedToPanel: delivered.length > 0,
            invalidParams: invalidIds.every((id) => errors.includes(id)) && errors.length === invalidIds.length,
          });
          delivered.length = 0;
          const validIds = examples.valid.map((request, index) => {
            server.transport.emitLine({ ...request, id: index + 10 });
            return index + 10;
          });
          observe("valid requests still arrive", validIds.length === delivered.length && validIds.every((id, i) => delivered[i] === id));
        } finally {
          panel.disconnect();
          server.connection.dispose();
        }
        return;
      }
      const { reverse, lastFirst } = history;
      const received: Record<string, string[]> = { a: [], b: [] };
      const server = contextFixture({ onNotification: (notification) => notification.method === "thread/archived" });
      const passive = server.connection.createLease();
      if (!(await connect(passive, leaseHandlers()))) {
        server.connection.dispose();
        return;
      }
      const names = reverse ? ["b", "a"] : ["a", "b"];
      const leases = [];
      for (const name of names) {
        const lease = server.connection.createLease();
        // Reconnecting the same panel replaces its old request and notification handlers.
        await lease.connect(
          leaseHandlers({
            onServerRequest: answerRequest("retired"),
            onNotification: () => received[name]?.push("retired subscription"),
          }),
        );
        await lease.connect(
          leaseHandlers({
            onServerRequest: answerRequest(name),
            onNotification: (notification) => received[name]?.push(notification.method),
            onLog: (message) => received[name]?.push(message),
          }),
        );
        leases.push(lease);
      }
      try {
        for (let step = 0; step < 3; step++) {
          if (step > 0) leases[lastFirst ? 2 - step : step - 1]?.disconnect();
          for (const name of names) received[name] = [];
          server.transport.emitLine({ method: "thread/archived", params: { threadId: "old" } });
          server.transport.emitLine({ method: "thread/name/updated", params: { threadId: "live", threadName: "Revised" } });
          server.transport.emitLog("runtime message");
          observe("live panel deliveries", structuredClone(received));
          const id = 17 + step;
          server.transport.emitLine(userInputRequestFixture(id, { isBlocking: true }));
          const replies = server.transport.sent.filter((message) => "id" in message && message.id === id);
          observe(
            "response",
            replies.map((message) =>
              "error" in message
                ? { code: message.error.code, unclaimed: message.error.message.includes("No Codex Panel view") }
                : "result" in message
                  ? message.result
                  : null,
            ),
          );
        }
        const approvals = [
          commandApprovalRequestFixture(30),
          {
            id: 31,
            method: "item/fileChange/requestApproval",
            params: {
              threadId: "thread",
              turnId: "turn",
              itemId: "file",
              startedAtMs: 1,
              reason: "Need write access",
              grantRoot: "/vault",
            },
          },
          permissionsApprovalRequestFixture(32),
        ];
        const replies = () =>
          server.transport.sent.flatMap((message) => {
            if (!("id" in message) || !approvals.some((request) => request.id === message.id)) return [];
            return ["result" in message ? message.result : "rejected"];
          });
        for (const request of approvals) server.transport.emitLine(request);
        observe("approvals without a claimant", replies());
        const resumed = server.connection.createLease();
        leases.push(resumed);
        await resumed.connect(
          leaseHandlers({
            onServerRequest: (request, responder) => {
              responder.respond(
                request.method === "item/permissions/requestApproval" ? { permissions: {}, scope: "turn" } : { decision: "decline" },
              );
              return true;
            },
          }),
        );
        for (const request of approvals) server.transport.emitLine(request);
        observe("replayed approvals", replies());
      } finally {
        for (const lease of leases) lease.disconnect();
        passive.disconnect();
      }
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  },
});
