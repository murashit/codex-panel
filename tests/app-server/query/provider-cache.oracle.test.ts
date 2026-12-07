import { oracleProperty } from "@tanstack/oracles";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import { deferred } from "../../support/async";
import { catalogModel } from "./provider-cache.fixture";
import { definition } from "./provider-cache.model";
import { queryScopeWithHandlers } from "./query-scope-fixture";

oracleProperty({
  ...definition,
  owns: ["src/app-server/query/metadata-queries.ts"],
  async driver(first, observe) {
    const replies = { alpha: deferred<void>(), beta: deferred<void>() };
    const scope = queryScopeWithHandlers({
      "model/list": async (params) => {
        const provider = params && typeof params === "object" && "modelProvider" in params && params.modelProvider;
        if (provider !== "alpha" && provider !== "beta") throw new Error("Expected a provider-scoped model request");
        await replies[provider].promise;
        return { data: [catalogModel(`${provider}-model`)], nextCursor: null };
      },
    });
    const queries = new AppServerMetadataQueries(scope);
    const requests = { alpha: queries.fetchModels("alpha"), beta: queries.fetchModels("beta") };
    const snapshots = () =>
      (["alpha", "beta"] as const).map((provider) => queries.modelsResourceSnapshot(provider).value?.map((model) => model.id) ?? null);
    replies[first].resolve();
    await requests[first];
    observe("first reply", snapshots());
    replies[first === "alpha" ? "beta" : "alpha"].resolve();
    const results = await Promise.all([requests.alpha, requests.beta]);
    observe("both replies", snapshots());
    observe(
      "caller results",
      results.map((models) => models.map((model) => model.id)),
    );
  },
});
