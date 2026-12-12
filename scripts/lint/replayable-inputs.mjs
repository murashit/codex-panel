import { READ, ReferenceTracker } from "@eslint-community/eslint-utils";

const host = [
  "app",
  "fetch",
  "localStorage",
  "sessionStorage",
  "document",
  "event",
  "error",
  "window",
  "self",
  "global",
  "globalThis",
  "process",
];
const scheduling = [
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
  "requestAnimationFrame",
  "cancelAnimationFrame",
];
const globals = new Map([
  ...host.map((name) => [name, "host"]),
  ...scheduling.map((name) => [name, "schedule"]),
  ["Date", "clock"],
  ["performance", "clock"],
  ["crypto", "random"],
]);
const randomAccess = { Math: { random: { [READ]: true } } };
const resources = new Set(["AppServerClient", "ConnectionManager", "Notice"]);

export const replayableInputs = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      host: "Global {{name}} reads live host state. Pass the observed value as input so replay uses the same data.",
      schedule: "Global {{name}} depends on event timing. Schedule work in the host and replay the recorded events.",
      clock: "Keep {{name}} access at the boundary. Pass the timestamp or elapsed time as input so replay uses the same time.",
      random: "{{name}} can produce different values on replay. Generate the value in the host and pass it as input.",
      resource: "Replaying a decision must not create a {{name}}. Return the requested action for the host to perform.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      Program(node) {
        for (const scope of source.scopeManager.scopes) {
          for (const ref of scope.references) {
            const name = ref.identifier.name;
            const messageId = globals.get(name);
            if (!messageId || !ref.isValueReference || ref.resolved?.defs.length) continue;
            if (source.getAncestors(ref.identifier).some((ancestor) => ancestor.type === "TSTypeQuery")) continue;
            context.report({ node: ref.identifier, messageId, data: { name } });
          }
        }
        const tracker = new ReferenceTracker(source.getScope(node), { globalObjectNames: [] });
        for (const { node: access } of tracker.iterateGlobalReferences(randomAccess)) {
          context.report({ node: access.property ?? access.key ?? access, messageId: "random", data: { name: "Math.random" } });
        }
      },
      NewExpression(node) {
        const name = source.parserServices.getTypeAtLocation(node).getSymbol()?.getName() ?? node.callee.name;
        if (resources.has(name)) context.report({ node, messageId: "resource", data: { name } });
      },
    };
  },
};
