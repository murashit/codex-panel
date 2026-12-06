import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { deferred } from "../../../../support/async";
import { fixture, flush, receipt } from "./thread-read-state.fixture";
import { expectedHistory } from "./thread-read-state.model";

oracleProperty({
  id: "receipts.revision-ownership",
  owns: ["src/features/chat/host/session/thread-read-state.ts"],
  law: {
    statement: "A newer receipt wins over captured metadata reads and read acknowledgements.",
    authority: "Read receipt state contract",
    limits: "Two notifications and two stale completions, including an unread later notification.",
  },
  histories: ["newest", "other-revision"],
  model: expectedHistory,
  async driver(history, observe) {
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

    observe("updates", f.request.mock.calls.length);
    f.notify(history, false);
    ack.resolve({ readState: receipt("old-ack", false) });
    await flush();
    observe("ack", f.sessionActor.getSnapshot().context.threadReadReceipt);
  },
  check: (_, trace, expected) => differs("trace", "receipts.revision-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "stale receipt restores unread state",
      law: "receipts.revision-ownership",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, -1), { checkpoint: "ack", value: { revision: "old-ack", unread: false } }],
    },
  ],
});
