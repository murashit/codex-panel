import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import { fakeChildProcess, setupTransport, spawnMock, transportInstance } from "./transport.fixture";
import { expectedHistory } from "./transport.model";

setupTransport();

oracleProperty({
  id: "transport.stderr",
  owns: ["src/app-server/connection/transport.ts"],
  law: {
    statement: "Each complete stderr line is emitted once across byte boundaries. Stopping flushes a nonempty trailing line exactly once.",
    authority: "Stdio transport log delivery contract",
    limits: "Every split of a multibyte line and one partial trailing line.",
  },
  histories: Array.from({ length: 18 }, (_, index) => index),
  model: expectedHistory,
  async driver(history, observe) {
    spawnMock.mockClear();
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    const bytes = Buffer.from("日本語\npartial");
    child.stderr.write(bytes.subarray(0, history));
    child.stderr.write(bytes.subarray(history));
    observe("running", [instance.isRunning(), vi.mocked(handlers.onLog).mock.calls]);
    instance.stop();
    instance.stop();
    observe("stopped", [instance.isRunning(), vi.mocked(handlers.onLog).mock.calls, child.kill.mock.calls.length]);
  },
  check: (_, trace, expected) => differs("trace", "transport.stderr", trace, expected) ?? pass,
  calibrations: [
    {
      name: "partial stderr delivered before stop",
      law: "transport.stderr",
      history: { enumerated: 0 },
      corrupt: (t) => [{ checkpoint: "running", value: [true, [["日本語"], ["partial"]]] }, ...t.slice(1)],
    },
  ],
});
