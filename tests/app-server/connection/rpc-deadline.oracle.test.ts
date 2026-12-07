import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { connectedClient } from "./fake-transport";
import { definition } from "./rpc-deadline.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/connection/json-rpc-client.ts"],
  async driver({ order }, observe) {
    vi.useFakeTimers();
    vi.stubGlobal("window", globalThis);
    try {
      const onLog = vi.fn();
      const { client, transport } = await connectedClient({ onLog });
      const settled = Promise.allSettled([client.request("fs/readFile", { path: "/tmp/slow.jsonl" }, { timeoutMs: 10 })]);
      const sent = transport.sent.at(-1);
      if (!sent || !("id" in sent)) throw new Error("Expected a request id.");
      const response = { id: sent.id, result: { dataBase64: btoa("file") } };
      await vi.advanceTimersByTimeAsync(9);
      for (const event of order) {
        if (event === "deadline") await vi.advanceTimersByTimeAsync(1);
        if (event === "disconnect") client.disconnect();
        if (event === "reply") {
          transport.emitLine(response);
          transport.emitLine(response);
        }
      }

      const [result] = await settled;
      if (!result) throw new Error("Missing result");
      observe("settled", [
        result.status === "fulfilled" ? ["fulfilled", result.value] : ["rejected", result.reason.message],
        onLog.mock.calls.map(([message]) => (message.includes("Orphan app-server response") ? "orphan" : message)),
        vi.getTimerCount(),
      ]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
});
