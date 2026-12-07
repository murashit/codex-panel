import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { userInputRequestFixture } from "../../support/server-requests";
import { answerRequest, contextFixture, leaseHandlers } from "./context-connection.fixture";
import { definition } from "./context-connection.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/connection/context-connection.ts"],
  async driver({ reverse, lastFirst }, observe) {
    const server = contextFixture();
    const passive = server.connection.createLease();
    await passive.connect(leaseHandlers());
    const names = reverse ? ["b", "a"] : ["a", "b"];
    const leases = [];
    for (const name of names) {
      const lease = server.connection.createLease();
      await lease.connect(leaseHandlers({ onServerRequest: answerRequest(name) }));
      leases.push(lease);
    }
    try {
      for (let step = 0; step < 3; step++) {
        if (step > 0) leases[lastFirst ? 2 - step : step - 1]?.disconnect();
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
    } finally {
      for (const lease of leases) lease.disconnect();
      passive.disconnect();
      vi.restoreAllMocks();
    }
  },
});
