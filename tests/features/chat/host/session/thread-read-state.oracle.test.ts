import { oracleProperty } from "@tanstack/oracles";
import { deferred } from "../../../../support/async";
import { fixture, flush, receipt } from "./thread-read-state.fixture";
import { definition } from "./thread-read-state.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/host/session/thread-read-state.ts"],
  async driver(unread, observe) {
    const f = await fixture();
    const refresh = deferred<unknown>();
    f.setClient(null);
    f.request.mockReturnValueOnce(refresh.promise);
    f.setClient(f.client);
    f.notify("newer");
    refresh.resolve({ readState: receipt("old", false) });
    await flush();

    observe("read", f.sessionActor.getSnapshot().context.threadReadReceipt);
    const ack = deferred<unknown>();
    f.request.mockReturnValueOnce(ack.promise);
    f.setForeground();
    f.owner.activate();

    const latestAck = deferred<unknown>();
    f.request.mockReturnValueOnce(latestAck.promise);
    f.notify("newest", unread);
    ack.resolve({ readState: receipt("old-ack", false) });
    await flush();
    observe("ack", f.sessionActor.getSnapshot().context.threadReadReceipt);
    latestAck.resolve({ readState: receipt("newest", false) });
    await flush();
    observe("latest receipt", f.sessionActor.getSnapshot().context.threadReadReceipt);
  },
});
