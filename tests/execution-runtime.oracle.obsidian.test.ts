// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { Modal } from "obsidian";
import { expect, vi } from "vitest";
import { executionRuntime, rpcRequest, setupExecutionRuntime } from "./execution-runtime.fixture";
import { definition } from "./execution-runtime.model";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

setupExecutionRuntime();

oracleProperty({
  ...definition,
  owns: ["src/execution-runtime.ts"],
  async driver(history, observe) {
    const list = threadListClient(async () => [threadListRecord({ id: "thread" })]);
    rpcRequest.mockImplementation(list.request);
    const open = vi.spyOn(Modal.prototype, "open");
    const close = vi.spyOn(Modal.prototype, "close");
    const runtime = executionRuntime();

    open.mockClear();
    close.mockClear();
    for (let i = 0; i < history; i++) {
      runtime.openThreadPicker();
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(i + 1));
      observe("open", [new Set(open.mock.contexts).size, close.mock.contexts.map((x) => open.mock.contexts.indexOf(x))]);
    }
    runtime.dispose();
    observe(
      "disposed",
      close.mock.contexts.map((x) => open.mock.contexts.indexOf(x)),
    );
  },
});
