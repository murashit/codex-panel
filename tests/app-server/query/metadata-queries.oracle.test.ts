import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClientAccess } from "../../../src/app-server/connection/client-access";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import { AppServerQueryScope } from "../../../src/app-server/query/query-scope";
import { deferred } from "../../support/async";
import { definition } from "./metadata-queries.model";

oracleProperty({
  ...definition,
  owns: ["src/app-server/query/metadata-queries.ts"],
  async driver(history, observe) {
    const pending = deferred<readonly []>();
    const scope = new AppServerQueryScope(
      { codexPath: "codex", vaultPath: "/vault" },
      {
        withClient: vi.fn(() => pending.promise) as AppServerClientAccess["withClient"],
      },
    );
    const queries = new AppServerMetadataQueries(scope);
    const listener = vi.fn();
    let removals = 0;
    const stopWatchingCache = scope.client.getQueryCache().subscribe((event) => {
      if (event.type === "observerRemoved") removals++;
    });
    const unsubscribe = queries.observeMetadataResource("models", listener);

    const fetch = queries.fetchModels();
    listener.mockClear();
    scope.dispose();
    observe("dispose returned", removals);
    unsubscribe();

    if (history) pending.resolve([]);
    else pending.reject(new Error("late"));
    await fetch.catch(() => undefined);
    observe("disposed", [removals, listener.mock.calls.length]);
    stopWatchingCache();
  },
});
