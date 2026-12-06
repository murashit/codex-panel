import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { userInputRequestFixture } from "../../support/server-requests";
import { answerRequest, contextFixture, leaseHandlers } from "./context-connection.fixture";
import { expectedHistory } from "./context-connection.model";

oracleProperty({
  id: "connection.request-routing",
  owns: ["src/app-server/connection/context-connection.ts"],
  law: {
    statement: "Exactly the first claiming live panel answers an inbound request, and the context rejects unclaimed requests.",
    authority: "App-server connection lease contract",
    limits: "Two claimants, both connection orders and disconnect orders.",
  },
  histories: [true, false].flatMap((reverse) => [true, false].map((lastFirst) => ({ reverse, lastFirst }))),
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("response", "routing", trace, expected) ?? pass,
  calibrations: [
    {
      name: "both claimants answer",
      law: "routing",
      history: { enumerated: 0 },
      corrupt: (t) =>
        t.map((item, index) =>
          index === 0 ? { ...item, value: [{ answers: { note: { answers: ["b"] } } }, { answers: { note: { answers: ["a"] } } }] } : item,
        ),
    },
  ],
});
