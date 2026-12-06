import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { deferred } from "../../support/async";
import { hook, settingsResources } from "../test-support";
import { controllerFixture } from "./tab-resources.fixture";
import { expectedHistory } from "./tab-resources.model";

oracleProperty({
  id: "settings.hook-view",
  owns: ["src/settings/host/tab-resources.ts"],
  law: {
    statement: "A pending hook write notifies only a reopened view of the same resource generation.",
    authority: "Settings view and execution context lifetimes",
    limits: "Hidden or reopened view with or without resource replacement.",
  },
  histories: [true, false].flatMap((reopened) => [true, false].map((replaced) => ({ reopened, replaced }))),
  model: expectedHistory,
  async driver(history, observe) {
    const { reopened, replaced } = history;
    const { controller, client, notify } = controllerFixture();
    const write = deferred<void>();
    client.requestHandlers["config/batchWrite"].mockReturnValueOnce(write.promise);
    const mutation = controller.trustHook(hook({ trustStatus: "untrusted" }));
    controller.dispose();
    if (replaced) controller.replaceResources(settingsResources());
    if (reopened) controller.activate();

    observe("pending", controller.lifecycle("hooks").kind);
    write.reject(new Error("write failed"));
    await mutation;
    observe("settled", [notify.mock.calls, controller.lifecycle("hooks").kind]);
  },
  check: (_, trace, expected) => differs("trace", "settings.hook-view", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired hook write notifies replacement",
      law: "settings.hook-view",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, 1), { checkpoint: "settled", value: [[["Could not trust hook: write failed"]], "idle"] }],
    },
  ],
});
