import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { fakeChildProcess, setupTransport, spawnMock, transportInstance } from "./transport.fixture";
import { definition, stderrText } from "./transport.model";

setupTransport();

oracleProperty({
  ...definition,
  owns: ["src/app-server/connection/transport.ts"],
  async driver(history, observe) {
    spawnMock.mockClear();
    const child = fakeChildProcess();
    spawnMock.mockReturnValue(child);
    const { handlers, instance } = transportInstance();
    instance.start();

    const bytes = Buffer.from(stderrText);
    child.stderr.write(bytes.subarray(0, history));
    child.stderr.write(bytes.subarray(history));
    observe("running", [instance.isRunning(), vi.mocked(handlers.onLog).mock.calls]);
    instance.stop();
    instance.stop();
    observe("stopped", [instance.isRunning(), vi.mocked(handlers.onLog).mock.calls, child.kill.mock.calls.length]);
  },
});
