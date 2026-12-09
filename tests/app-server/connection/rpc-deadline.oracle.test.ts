import { runInNewContext } from "node:vm";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { AppServerRequestTimeoutError, AppServerRpcError } from "../../../src/app-server/connection/json-rpc-client";
import { connectedClient } from "./fake-transport";
import { definition } from "./rpc-deadline.model";

function failureKind(reason: unknown) {
  if (reason instanceof Error && /invalid error response.*fs\/readFile/i.test(reason.message)) return "invalid fs/readFile response";
  if (reason instanceof Error && reason.message === "adoption failed") return reason.message;
  if (reason instanceof AppServerRpcError) return { method: reason.method, code: reason.code, message: reason.message, data: reason.data };
  if (reason instanceof AppServerRequestTimeoutError) return "timeout";
  if (reason instanceof Error && /disconnect/i.test(reason.message)) return "disconnected";
  return "unexpected failure";
}

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/app-server/connection/json-rpc-client.ts", "src/app-server/connection/client.ts#AppServerClient.disconnect"],
  async driver(history, observe) {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    try {
      const onLog = vi.fn();
      const adopted: string[] = [];
      const atNotification: string[][] = [];
      const connection = connectedClient({ onLog, onNotification: () => atNotification.push([...adopted]) }).catch(() => null);
      // The fixture has delivered a successful initialize reply. Let its request deadline expire
      // so dropping that reply produces a caller outcome even under the controlled clock.
      await vi.advanceTimersByTimeAsync(500);
      const ready = await Promise.race([connection, Promise.resolve(null)]);
      if (!ready) {
        observe("initialize reply", "connection unavailable");
        return;
      }
      const { client, transport } = ready;
      if (history === "recover after repeated deadlines") {
        const expired = Array.from({ length: 257 }, () =>
          client.request("fs/readFile", { path: "/vault/busy.md" }, { timeoutMs: 1 }).catch(failureKind),
        );
        try {
          // A synchronous loop in a deadline handler would also block a Promise-based timeout.
          runInNewContext("expire()", { expire: () => vi.advanceTimersByTime(1) }, { timeout: 2000 });
          await vi.advanceTimersByTimeAsync(0);
          const timedOut = await Promise.race([Promise.all(expired), Promise.resolve().then(() => undefined)]);
          if (!timedOut?.every((outcome) => outcome === "timeout")) {
            observe("new read after deadlines", "old reads did not expire");
            return;
          }
          const reading = client
            .request("fs/readFile", { path: "/vault/current.md" })
            .then((file) => atob(file.dataBase64))
            .catch(() => "new request failed");
          const request = transport.sent.at(-1);
          if (request && "id" in request) transport.emitLine({ id: request.id, result: { dataBase64: btoa("recovered") } });
          await vi.advanceTimersByTimeAsync(0);
          observe("new read after deadlines", await Promise.race([reading, Promise.resolve("pending")]));
        } catch {
          observe("new read after deadlines", "could not complete the read");
        } finally {
          client.disconnect();
        }
        return;
      }
      const { order, serverError } = history;
      const settled = Promise.allSettled([
        client.request(
          "fs/readFile",
          { path: "/tmp/slow.jsonl" },
          {
            timeoutMs: 10,
            onResponse: (response) => {
              if (serverError === "adoption-fails") throw new Error("adoption failed");
              adopted.push(response.dataBase64);
            },
          },
        ),
      ]);
      const sent = transport.sent.at(-1);
      if (!sent || !("id" in sent)) throw new Error("Expected a request id.");
      const response =
        serverError === "malformed" || serverError === "null" || serverError === "invalid-message"
          ? { id: sent.id, error: serverError === "null" ? null : serverError === "invalid-message" ? { code: -32001, message: 42 } : 42 }
          : serverError === true
            ? { id: sent.id, error: { code: -32001, message: "Cannot read note", data: { path: "missing.md" } } }
            : { id: sent.id, result: { dataBase64: btoa("file") } };
      // No reply is sent for this request. Replaying the first ID must never fulfill it.
      let independentPending = true;
      const independent = client.request("fs/readFile", { path: "/tmp/other.jsonl" }, { timeoutMs: 100 }).then(
        () => {
          independentPending = false;
          return "fulfilled";
        },
        (reason: unknown) => {
          independentPending = false;
          return failureKind(reason);
        },
      );
      // Neither envelope is a reply. The caller still owns this ID when the real reply arrives.
      transport.emitLine({ id: sent.id });
      transport.emitLine({ id: sent.id, result: { dataBase64: "invalid" }, error: { code: -32603, message: "invalid" } });
      onLog.mockClear();
      await vi.advanceTimersByTimeAsync(9);
      for (const event of order) {
        if (event === "deadline") {
          await vi.advanceTimersByTimeAsync(1);
          if (order[0] === "reply") transport.emitLine(response);
        }
        if (event === "disconnect") {
          await vi.advanceTimersByTimeAsync(0);
          observe("before disconnect", independentPending);
          client.disconnect();
        }
        if (event === "reply") {
          try {
            transport.emitLine(response);
          } catch {
            observe("reply delivery", "threw before settling the caller");
            return;
          }
          transport.emitLine({ method: "thread/archived", params: { threadId: "old" } });
          transport.emitLine(response);
        }
      }

      await vi.advanceTimersByTimeAsync(0);
      const result = await Promise.race([settled.then(([value]) => value), Promise.resolve().then(() => undefined)]);

      observe("adopted responses at notification", atNotification);
      observe("settled", [
        !result ? ["pending"] : result.status === "fulfilled" ? ["fulfilled", result.value] : ["rejected", failureKind(result.reason)],
        onLog.mock.calls.map(([message]) => (message.includes("Orphan app-server response") ? "orphan" : message)),
        await Promise.race([independent, Promise.resolve("pending")]),
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
});
