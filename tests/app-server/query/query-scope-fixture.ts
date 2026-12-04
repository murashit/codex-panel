import { onTestFinished } from "vitest";
import { AppServerQueryScope } from "../../../src/app-server/query/query-scope";

export function queryScopeWithHandlers(handlers: Record<string, (params: unknown) => Promise<unknown>>) {
  const client = {
    async request(method: string, params: unknown) {
      const handler = handlers[method];
      if (!handler) throw new Error(`Unexpected app-server request: ${method}`);
      return handler(params);
    },
  };
  const scope = new AppServerQueryScope(
    { codexPath: "codex", vaultPath: "/vault" },
    { withClient: (operation) => operation(client as never) },
  );
  onTestFinished(() => scope.dispose());
  return scope;
}
