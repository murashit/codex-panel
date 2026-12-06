// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { Modal } from "obsidian";
import { expect, vi } from "vitest";
import { executionRuntime, rpcRequest, setupExecutionRuntime } from "./execution-runtime.fixture";
import { expectedHistory } from "./execution-runtime.model";
import { threadListClient, threadListRecord } from "./support/thread-catalog";

setupExecutionRuntime();

oracleProperty({
  id: "runtime.picker-lifetime",
  owns: ["src/execution-runtime.ts"],
  law: {
    statement: "Opening a native picker replaces the previous instance. Runtime disposal closes exactly the current picker.",
    authority: "Execution runtime ownership",
    limits: "One to three consecutive opens followed by disposal.",
  },
  histories: [1, 2, 3],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("trace", "runtime.picker-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "disposal leaves current picker open",
      law: "runtime.picker-lifetime",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, -1), { checkpoint: "disposed", value: [] }],
    },
  ],
});
