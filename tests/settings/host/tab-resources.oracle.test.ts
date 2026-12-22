/**
 * A pending hook write survives reopening in the same environment. Its result cannot settle a replacement
 * environment's operation.
 *
 * ```ts
 * resources.trustHook(hook) // → reopening still shows the busy hook until the write settles
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { onTestFinished } from "vitest";
import { deferred } from "../../support/async";
import { hook } from "../test-support";
import { controllerFixture, resourceFixture } from "./tab-resources.fixture";
import { definition } from "./tab-resources.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/settings/host/tab-resources.ts#SettingsTabResources.trustHook",
    "src/settings/host/tab-resources.ts#SettingsTabResources.replaceResources",
    "src/settings/host/tab-resources.ts#SettingsTabResources.lifecycle",
  ],
  async driver(history, observe) {
    const { reopened, replaced } = history;
    const { controller: original, client, notify } = controllerFixture();
    let controller = original;
    const write = deferred();
    client.requestHandlers["config/batchWrite"].mockReturnValueOnce(write.promise);
    const mutation = controller.trustHook(hook({ trustStatus: "untrusted" }));
    controller.dispose();
    const replacement = resourceFixture();
    if (replaced) {
      controller = controller.replaceResources(replacement.resources);
      onTestFinished(() => controller.dispose());
    }
    if (reopened) controller.activate();

    observe("pending", controller.lifecycle("hooks").kind);
    const nextWrite = deferred();
    let current: Promise<void> | undefined;
    if (replaced && reopened) {
      replacement.client.requestHandlers["config/batchWrite"].mockReturnValueOnce(nextWrite.promise);
      current = controller.trustHook(hook({ key: "new", trustStatus: "untrusted" }));
    }
    const failure = new Error("storage unavailable");
    write.reject(failure);
    await mutation;
    const reportsFailure = notify.mock.calls.map(([message]) => typeof message === "string" && message.includes(failure.message));
    observe("settled", [reportsFailure, controller.lifecycle("hooks").kind]);
    if (current) {
      nextWrite.resolve();
      await current;
      observe("new write settled", controller.lifecycle("hooks").kind);
    }
  },
});
