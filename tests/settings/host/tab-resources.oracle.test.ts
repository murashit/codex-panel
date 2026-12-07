import { oracleProperty } from "@tanstack/oracles";
import { deferred } from "../../support/async";
import { hook, settingsResources } from "../test-support";
import { controllerFixture } from "./tab-resources.fixture";
import { definition } from "./tab-resources.model";

oracleProperty({
  ...definition,
  owns: ["src/settings/host/tab-resources.ts"],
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
    const failure = new Error("storage unavailable");
    write.reject(failure);
    await mutation;
    const reportsFailure = notify.mock.calls.map(([message]) => typeof message === "string" && message.includes(failure.message));
    observe("settled", [reportsFailure, controller.lifecycle("hooks").kind]);
  },
});
