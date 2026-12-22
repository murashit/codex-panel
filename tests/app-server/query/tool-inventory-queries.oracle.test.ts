/**
 * The selected thread owns its MCP registrations. A late inventory read must preserve newer startup
 * failures for each environment.
 *
 * ```ts
 * queries.handleMcpOauthLoginCompleted("writing") // → reopening writing shows its authorized providers
 * ```
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { AppServerToolInventoryQueries } from "../../../src/app-server/query/tool-inventory-queries";
import type { McpServerDiagnostic, ToolInventorySnapshot } from "../../../src/domain/runtime/tool-inventory";
import { deferred } from "../../support/async";
import { queryScopeWithHandlers } from "./query-scope-fixture";
import { definition } from "./tool-inventory-queries.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/app-server/query/query-scope.ts#retainThreadResources", "src/app-server/query/tool-inventory-queries.ts"],
  async driver(first, observe) {
    const page = (name: string) => ({ data: [{ name, tools: {}, resources: [], resourceTemplates: [] }], nextCursor: null });
    const replies = { writing: deferred<ReturnType<typeof page>>(), research: deferred<ReturnType<typeof page>>() };
    const beganWriting = deferred();
    let deferStartupRefresh = false;
    let writingReads = 0;
    let availablePage: string | null = "expired";
    const scope = queryScopeWithHandlers({
      "plugin/installed": async () => ({ marketplaces: [], marketplaceLoadErrors: [] }),
      "mcpServerStatus/list": async (params) => {
        const { threadId } = params as { threadId: keyof typeof replies };
        if (first === "open, switch and reopen the status view") return page(threadId);
        if (first === "OAuth between on-demand reads") {
          if (availablePage === null) throw new Error("Server offline");
          const response = page(availablePage);
          availablePage = null;
          return response;
        }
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
      if (first === "open, switch and reopen the status view") {
        for (const id of ["writing", "research", "writing"]) {
          let shown: { servers: string[] | undefined; pluginsLoaded: boolean } | null = null;
          const publish = (snapshot: ToolInventorySnapshot | null) => {
            shown = { servers: snapshot?.mcpServers?.map(({ name }) => name), pluginsLoaded: Array.isArray(snapshot?.plugins) };
          };
          const close = queries.observe(id, publish);
          await nextTurn();
          observe(`show ${id}`, shown);
          close();
        }
        return;
      }
      if (first === "OAuth between on-demand reads") {
        const reopen = async (label: string) => {
          const snapshot = await queries.ensure("writing");
          observe(label, { servers: snapshot.mcpServers?.map(({ name }) => name), error: snapshot.mcpError });
        };
        await reopen("open inventory");
        availablePage = "authorized";
        queries.handleMcpOauthLoginCompleted("writing");
        await reopen("reopen after login");
        return;
      }
      if (first.startsWith("startup failure")) {
        const failure = {
          threadId: "writing",
          name: "notes",
          status: "failed",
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
            published
              .get(id)
              ?.map(({ name, environmentId, connectionStatus, message, authenticationIssue }) => ({
                name,
                environmentId,
                connectionStatus,
                message,
                authenticationIssue,
              }))
              .sort((a, b) => String(a.environmentId).localeCompare(String(b.environmentId))),
          );
        const reportFailures = (reason: string) => {
          queries.handleMcpStartupStatusUpdated({ ...failure, environmentId: "desktop", error: `Desktop ${reason}` });
          queries.handleMcpStartupStatusUpdated({ ...failure, environmentId: "remote", error: `Remote ${reason}` });
        };
        reportFailures("login expired");
        observe("failure reported", diagnostics());
        deferStartupRefresh = true;
        const refreshing = queries.refresh("writing");
        await beganWriting.promise;
        if (first.endsWith("during refresh")) reportFailures("login revoked");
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
