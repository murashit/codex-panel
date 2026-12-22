/**
 * Background changes stay unread. Only the newest revision can be acknowledged when the panel becomes
 * active.
 *
 * ```ts
 * owner.receive(change) // → a background panel sends no acknowledgement
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import type { ThreadReadStateUpdateParams } from "../../../../../src/generated/app-server/v2/ThreadReadStateUpdateParams";
import { deferred } from "../../../../support/async";
import { fixture, flush, receipt } from "./thread-read-state.fixture";
import { definition } from "./thread-read-state.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/host/session/thread-read-state.ts",
    "src/app-server/services/threads.ts#acknowledgeThreadReceipt",
    "src/app-server/services/threads.ts#readThreadReceipt",
    "src/app-server/services/threads.ts#threadReadReceipt",
  ],
  async driver(unread, observe) {
    const f = await fixture();
    const refresh = deferred<unknown>();
    f.setClient(null);
    const ack = deferred<unknown>();
    const latestAck = deferred<unknown>();
    const acknowledged: string[] = [];
    f.request.mockImplementation(async (method: string, params: Partial<ThreadReadStateUpdateParams>) => {
      if (params.threadId !== "thread") throw new Error("Unknown conversation");
      if (method === "thread/read") return refresh.promise;
      if (method === "thread/readState/update" && params.operation?.type === "read") {
        acknowledged.push(params.expectedRevision ?? "");
        if (params.expectedRevision === "newer") return ack.promise;
        if (params.expectedRevision === "newest") return latestAck.promise;
      }
      throw new Error("Unrecognized receipt revision or operation");
    });
    f.setClient(f.client);
    f.notify("newer");
    refresh.resolve({ readState: receipt("old", false) });
    await flush();

    observe("read", f.sessionActor.getSnapshot().context.threadReadReceipt);
    observe("background acknowledgements", [...acknowledged]);
    f.setForeground();
    f.owner.activate();
    observe("foreground acknowledgements", [...acknowledged]);

    f.notify("newest", unread);
    ack.resolve({ readState: receipt("old-ack", false) });
    await flush();
    observe("ack", f.sessionActor.getSnapshot().context.threadReadReceipt);
    latestAck.resolve({ readState: receipt("newest", false) });
    await flush();
    observe("latest receipt", [f.sessionActor.getSnapshot().context.threadReadReceipt, acknowledged]);
  },
});
