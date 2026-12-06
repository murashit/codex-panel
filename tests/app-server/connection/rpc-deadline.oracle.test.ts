import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { eventOrders } from "../../support/event-orders";
import { connectedClient } from "./fake-transport";
import { expectedRpc } from "./rpc-deadline.model";

oracleProperty({
  id: "rpc.request-settlement",
  owns: ["src/app-server/connection/json-rpc-client.ts"],
  law: {
    statement:
      "The first reply, deadline, or disconnect settles the caller. Only repeated replies on a live transport are reported as orphans.",
    authority: "JSON-RPC client response and transport lifetime contract",
    limits: "One request with a repeated reply and all six orderings.",
  },
  histories: eventOrders("reply", "deadline", "disconnect"),
  model: expectedRpc,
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
      for (const event of order) {
        if (event === "deadline") await vi.advanceTimersByTimeAsync(10);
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
  check: (_, trace, expected) => differs("settled", "rpc", trace, [{ checkpoint: "settled", value: expected }]) ?? pass,
  calibrations: [
    {
      name: "late reply wins after settlement",
      law: "rpc",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "settled", value: [["rejected", "late"], [], 0] }],
    },
  ],
});
