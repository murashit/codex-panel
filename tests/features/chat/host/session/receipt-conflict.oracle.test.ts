/**
 * A rejected acknowledgement refreshes the unread revision without consuming it.
 *
 * ```ts
 * owner.activate() // → a new foreground visit may retry that revision
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import type { ThreadReadStateUpdateParams } from "../../../../../src/generated/app-server/v2/ThreadReadStateUpdateParams";
import { deferred } from "../../../../support/async";
import { definition } from "./receipt-conflict.model";
import { fixture, flush, receipt } from "./thread-read-state.fixture";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/host/session/thread-read-state.ts"],
  async driver(history, observe) {
    const f = await fixture();
    const first = deferred<unknown>();
    const marked: string[] = [];
    const current = () => ({ receipt: f.sessionActor.getSnapshot().context.threadReadReceipt, marked: [...marked] });
    f.request.mockImplementation(async (method: string, params: Partial<ThreadReadStateUpdateParams>) => {
      if (params.threadId !== "thread") throw new Error("Unexpected thread");
      if (method === "thread/read") return { readState: receipt(history.refreshed) };
      if (method === "thread/readState/update" && params.operation?.type === "read") {
        marked.push(params.expectedRevision ?? "");
        if (marked.length === 1) return first.promise;
        return { readState: receipt(history.refreshed, false) };
      }
      throw new Error("Unexpected read operation");
    });
    f.notify("seen");
    f.setForeground();
    first.reject(new Error("Revision conflict"));
    await flush();
    observe("after conflict", current());
    if (history.reactivate) f.owner.activate();
    await flush();
    observe("settled", current());
  },
});
