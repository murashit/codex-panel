import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import type { McpServerDiagnostic } from "../../../src/domain/runtime/tool-inventory";
import { deferred } from "../../support/async";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { definition } from "./tool-inventory-queries.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/app-server/query/tool-inventory-queries.ts"],
  async driver(first, observe) {
    const page = (name: string) => ({ data: [{ name, tools: {}, resources: [], resourceTemplates: [] }], nextCursor: null });
    const replies = { writing: deferred<ReturnType<typeof page>>(), research: deferred<ReturnType<typeof page>>() };
    const beganWriting = deferred<void>();
    let deferStartupRefresh = false;
    let writingReads = 0;
    const scope = queryScopeWithHandlers({
      "plugin/installed": async () => ({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": async (params) => {
        const { threadId } = params as { threadId: keyof typeof replies };
        if (first.startsWith("startup failure")) {
          if (threadId === "writing" && deferStartupRefresh) {
            beganWriting.resolve();
            return replies.writing.promise;
          }
          return page("notes");
        }
        if (threadId === "writing") {
          beganWriting.resolve();
          if (++writingReads > 1) return page("authorized");
        }
        return replies[threadId].promise;
      },
    });
    try {
      const queries = new AppServerToolInventoryQueries(scope);
      if (first.startsWith("startup failure")) {
        const failure = {
          threadId: "writing",
          name: "notes",
          environmentId: null,
          status: "failed",
          error: "Sign in again",
          failureReason: "reauthenticationRequired",
        } as const;
        const threads = ["writing", "research"];
        const published = new Map<string, readonly McpServerDiagnostic[]>();
        for (const id of threads) {
          queries.observe(id, (snapshot) => published.set(id, snapshot?.mcpDiagnostics ?? []));
        }
        await Promise.all(threads.map((id) => queries.ensure(id)));
        const diagnostics = () =>
          threads.map((id) =>
            published.get(id)?.map(({ name, connectionStatus, message, authenticationIssue }) => ({
              name,
              connectionStatus,
              message,
              authenticationIssue,
            })),
          );
        queries.handleMcpStartupStatusUpdated(failure);
        observe("failure reported", diagnostics());
        deferStartupRefresh = true;
        const refreshing = queries.refresh("writing");
        await beganWriting.promise;
        if (first.endsWith("during refresh")) queries.handleMcpStartupStatusUpdated(failure);
        replies.writing.resolve(page("notes"));
        await refreshing;
        observe("inventory refreshed", diagnostics());
        return;
      }
      const registrations = new Map<string, string[] | null>();
      for (const id of ["writing", "research"])
        queries.observeMcpRegistrations(id, (servers) => {
          registrations.set(id, servers?.map((server) => server.name) ?? null);
        });
      const panels = () =>
        ["writing", "research"].map((id) => ({
          inventory: queries.snapshot(id)?.mcpServers?.map((server) => server.name),
          registrations: registrations.get(id),
        }));
      const reading = { writing: queries.ensure("writing"), research: queries.ensure("research") };
      if (first === "OAuth after read") {
        replies.writing.resolve(page("expired"));
        replies.research.resolve(page("research"));
        await Promise.all([reading.writing, reading.research]);
        queries.handleMcpOauthLoginCompleted("writing");
        await nextTurn();
        observe("after login", panels());
        return;
      }
      if (first === "OAuth during read") {
        await beganWriting.promise;
        replies.research.resolve(page("research"));
        await reading.research;
        queries.handleMcpOauthLoginCompleted("writing");
        replies.writing.resolve(page("expired"));
        await reading.writing;
        observe("after login", panels());
        return;
      }
      const order = first === "writing" ? (["writing", "research"] as const) : (["research", "writing"] as const);
      const [a, b] = order;
      replies[a].resolve(page(a));
      observe(
        "first result",
        (await reading[a]).mcpServers?.map((server) => server.name),
      );
      replies[b].resolve(page(b));
      observe(
        "second result",
        (await reading[b]).mcpServers?.map((server) => server.name),
      );
      observe("both panels", panels());
    } finally {
      scope.dispose();
    }
  },
});
