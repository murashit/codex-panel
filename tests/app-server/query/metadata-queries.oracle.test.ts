import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClientAccess } from "../../../src/app-server/connection/client-access";
import { AppServerMetadataQueries } from "../../../src/app-server/query/metadata-queries";
import { AppServerQueryScope } from "../../../src/app-server/query/query-scope";
import { deferred } from "../../support/async";
import { expectedHistory } from "./metadata-queries.model";

oracleProperty({
  id: "metadata.observer-lifetime",
  owns: ["src/app-server/query/metadata-queries.ts"],
  law: {
    statement: "Disposal releases observers exactly once and late resource settlement does not notify a retired listener.",
    authority: "Query scope and metadata observer contract",
    limits: "Late fulfillment and rejection.",
  },
  histories: [true, false],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("trace", "metadata.observer-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late metadata published",
      law: "metadata.observer-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "disposed" ? { ...entry, value: [1, 1] } : entry)),
    },
    {
      name: "disposal returns before releasing the observer",
      law: "metadata.observer-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "dispose returned" ? { ...entry, value: 0 } : entry)),
    },
  ],
});
