/**
 * Model catalogs belong to a provider and connection. A retired subscription cannot publish into the next
 * environment.
 *
 * ```ts
 * queries.fetchModels("alpha") // → returns alpha models even if beta finishes first
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { onTestFinished, vi } from "vitest";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import { deferred } from "../../support/async";
import { catalogModel } from "./provider-cache.fixture";
import { definition } from "./provider-cache.model";
import { queryScopeWithHandlers } from "./query-scope-fixture";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/query/query-scope.ts#AppServerQueryScope.observe",
    "src/app-server/query/metadata-queries.ts#AppServerMetadataQueries.observeModelsResource",
    "src/app-server/query/metadata-queries.ts#AppServerMetadataQueries.fetchModels",
    "src/app-server/query/metadata-queries.ts#AppServerMetadataQueries.modelsResourceSnapshot",
  ],
  async driver(first, observe) {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    if (first === "replace during subscription" || first === "replace before reply") {
      const oldReply = deferred();
      const oldNotifications: Array<string[] | null> = [];
      let replaced = false;
      const replace = () => {
        replaced = true;
        oldScope.dispose();
      };
      const oldScope = queryScopeWithHandlers({
        "model/list": async () => {
          if (first === "replace during subscription") replace();
          await oldReply.promise;
          return { data: [catalogModel("original-model")], nextCursor: null };
        },
      });
      new AppServerMetadataQueries(oldScope).observeModelsResource("alpha", (resource) => {
        if (replaced) oldNotifications.push(resource?.value?.map((model) => model.id) ?? null);
      });
      if (first === "replace before reply") replace();
      const currentScope = queryScopeWithHandlers({
        "model/list": async () => ({ data: [catalogModel("replacement-model")], nextCursor: null }),
      });
      let current: string[] | null = null;
      new AppServerMetadataQueries(currentScope).observeModelsResource("alpha", (resource) => {
        current = resource?.value?.map((model) => model.id) ?? null;
      });
      await vi.runAllTimersAsync();
      oldReply.resolve();
      await vi.runAllTimersAsync();
      observe("old reply after replacement", { oldNotifications, current });
      return;
    }
    const replies = { alpha: deferred(), beta: deferred() };
    const scope = queryScopeWithHandlers({
      "model/list": async (params) => {
        const provider = params && typeof params === "object" && "modelProvider" in params && params.modelProvider;
        if (provider !== "alpha" && provider !== "beta") throw new Error("Expected a provider-scoped model request");
        await replies[provider].promise;
        return { data: [catalogModel(`${provider}-model`)], nextCursor: null };
      },
    });
    const queries = new AppServerMetadataQueries(scope);
    const providers = ["alpha", "beta"] as const;
    const received = new Map<string, string[] | null>();
    const stopObserving = providers.map((provider) =>
      queries.observeModelsResource(provider, (resource) => {
        received.set(provider, resource?.value?.map((model) => model.id) ?? null);
      }),
    );
    const read = (provider: typeof first) =>
      queries.fetchModels(provider).then(
        (models) => models?.map((model) => model.id) ?? null,
        () => null,
      );
    const other = first === "alpha" ? "beta" : "alpha";
    const explicit = read(other);
    const snapshots = () => ({
      cached: providers.map((provider) => queries.modelsResourceSnapshot(provider).value?.map((model) => model.id) ?? null),
      published: providers.map((provider) => received.get(provider) ?? null),
    });
    replies[first].resolve();
    await vi.runAllTimersAsync();
    observe("first reply", snapshots());
    replies[other].resolve();
    await vi.runAllTimersAsync();
    observe("both replies", snapshots());
    const fromCache = await read(first);
    const concurrent = await explicit;
    observe("caller results", first === "alpha" ? [fromCache, concurrent] : [concurrent, fromCache]);
    for (const stop of stopObserving) stop();
    const reopened = new Map<string, string[] | null>();
    for (const provider of providers) {
      queries.observeModelsResource(provider, (resource) => {
        reopened.set(provider, resource?.value?.map((model) => model.id) ?? null);
      });
    }
    await vi.runAllTimersAsync();
    observe(
      "panels reopened",
      providers.map((provider) => reopened.get(provider) ?? null),
    );
  },
});
