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
    const cleanup = vi.fn();
    const unsubscribe = scope.trackObserver(cleanup);
    queries.observeMetadataResource("models", listener);

    const fetch = queries.fetchModels();
    listener.mockClear();
    scope.dispose();
    observe("dispose returned", cleanup.mock.calls.length);
    unsubscribe();

    if (history) pending.resolve([]);
    else pending.reject(new Error("late"));
    await fetch.catch(() => undefined);
    observe("disposed", [cleanup.mock.calls.length, listener.mock.calls.length]);
  },
});
