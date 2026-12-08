import { oracleProperty } from "@tanstack/oracles";
import { onTestFinished } from "vitest";
import { deferred } from "../../support/async";
import { appServerThread, flushPromises, hook, model } from "../test-support";
import { controllerFixture, resourceFixture } from "./tab-resources.fixture";
import { definition } from "./tab-resources.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/settings/host/tab-resources.ts"],
  async driver(history, observe) {
    if ("refresh" in history) {
      const models = [model("first-model")];
      const hooks = [hook({ key: "first hook" })];
      const threads = [appServerThread("first", "first archive")];
      const { controller, client } = controllerFixture({ models, hooks, threads });
      const visible = () => [
        controller.hooks().catalog?.hooks[0]?.key,
        controller.models.value[0]?.model,
        controller.archivedThreads().threads?.[0]?.preview,
      ];
      controller.maybeAutoLoad();
      await flushPromises();
      observe("first visit", visible());
      hooks[0] = hook({ key: "next hook" });
      models[0] = model("next-model");
      threads[0] = appServerThread("next", "next archive");
      client.requestHandlers["hooks/list"].mockRejectedValueOnce(new Error("hook catalog unavailable"));
      await controller.refresh();
      await flushPromises();
      const state = controller.hooks();
      observe("hook refresh failed", [...visible(), state.kind === "failed" && state.error.includes("hook catalog unavailable")]);
      await controller.refresh();
      await flushPromises();
      observe("retry", [...visible(), controller.hooks().kind]);
      return;
    }
    const { reopened, replaced } = history;
    const { controller: original, client, notify } = controllerFixture();
    let controller = original;
    const write = deferred<void>();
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
    const nextWrite = deferred<void>();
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
