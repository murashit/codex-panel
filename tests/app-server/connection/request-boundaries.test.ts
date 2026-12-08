import { expect, it, vi } from "vitest";
import { contextFixture, leaseHandlers, routeDynamicTool, wireRequestExamples } from "./context-connection.fixture";

// Drive a real connection lease and panel handlers for a single dynamic-tool call.
it.each(["success", "resolver fails", "reply fails"] as const)(
  "delivers a dynamic tool result only in its owning panel (%s)",
  async (outcome) => {
    vi.useFakeTimers();
    try {
      expect(await routeDynamicTool(outcome)).toEqual({
        handled: true,
        calls: ["owner"],
        replies:
          outcome === "reply fails"
            ? []
            : [
                {
                  success: outcome === "success",
                  contentItems: [
                    { type: "inputText", text: outcome === "success" ? '{"note":"Projects/Atlas"}' : "Note index unavailable" },
                  ],
                },
              ],
        deliveryNotices: [0, outcome === "reply fails" ? 1 : 0],
      });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
);

it("rejects invalid input at the wire boundary and still routes subsequent valid requests", async () => {
  const server = contextFixture();
  const panel = server.connection.createLease();
  const delivered: (string | number)[] = [];
  const logs: string[] = [];
  const notifications: string[] = [];
  try {
    await panel.connect(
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
    expect(delivered).toEqual([]);
    expect(notifications).toEqual([]);
    expect(blankIgnored && diagnosed.every(Boolean)).toBe(true);
    expect(server.transport.sent).toHaveLength(initialWrites);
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
    const errors = server.transport.sent.flatMap((message) => ("error" in message && message.error.code === -32602 ? [message.id] : []));
    expect(delivered).toEqual([]);
    expect(errors.sort()).toEqual(invalidIds.sort());
    delivered.length = 0;
    const validIds = examples.valid.map((request, index) => {
      server.transport.emitLine({ ...request, id: index + 10 });
      return index + 10;
    });
    expect(delivered).toEqual(validIds);
  } finally {
    panel.disconnect();
    server.connection.dispose();
  }
});
