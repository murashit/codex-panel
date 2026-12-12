import { defineConfig } from "oxlint";

const minimumApi = {
  name: "obsidian-min",
  message: "The minimum API package is for type checking only. Import from obsidian so the host supplies the runtime.",
};
const mount =
  "Mount Preact through shared/ui/preact-root.dom so removing the Obsidian container disposes its root. Use named component imports elsewhere.";
const reflect = [
  { object: "Reflect", property: "get", message: "Use typed access so TypeScript checks the key." },
  { object: "Reflect", property: "apply", message: "Call directly so TypeScript checks the arguments." },
];
const hostMethods = [
  {
    property: "detachLeavesOfType",
    message: "Detaching leaves loses the user's layout on reload. Let Obsidian manage plugin views.",
  },
  ...["createElement", "createDocumentFragment"].map((property) => ({
    property,
    message: "Native creation bypasses Obsidian element helpers. Use createEl, createDiv or createFragment from the target window.",
  })),
  {
    property: "insertAdjacentHTML",
    message: "Raw HTML can inject untrusted markup. Use Obsidian text helpers or the Markdown renderer.",
  },
];
const hostGlobals = [
  ...["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"].map((name) => ({
    name,
    message: "A bare timer can resolve to Node in Obsidian. Schedule and cancel with the same window.",
  })),
  { name: "app", message: "Use the plugin's app so the active vault owns the operation." },
  { name: "fetch", message: "Use Obsidian requestUrl to avoid browser CORS restrictions." },
  { name: "localStorage", message: "Use vault-scoped storage to keep settings separate." },
  { name: "document", message: "Use the element's doc or activeDocument so pop-out windows work." },
];
const replay = [
  ...hostGlobals.map(({ name }) => name),
  "window",
  "sessionStorage",
  "event",
  "error",
  "self",
  "global",
  "globalThis",
  "process",
  "Date",
  "performance",
  "crypto",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
].map((name) => ({ name, message: "Live state and timing can change on replay. Pass the observed value or event as input." }));

export default defineConfig({
  rules: {
    "no-restricted-imports": ["error", minimumApi],
    "no-restricted-properties": ["error", ...reflect],
  },
  overrides: [
    {
      files: ["src/**"],
      excludeFiles: ["src/shared/ui/preact-root.dom.tsx"],
      rules: {
        "no-restricted-imports": [
          "error",
          minimumApi,
          { name: "preact/compat/client", message: mount },
          ...["preact", "preact/compat"].map((name) => ({
            name,
            importNames: ["render", "hydrate", "unmountComponentAtNode", "default"],
            message: mount,
          })),
        ],
      },
    },
    {
      files: ["src/**"],
      rules: {
        // Host globals resolve to the wrong window or vault. Tests supply their own DOM.
        "no-restricted-globals": ["error", ...hostGlobals],
        "no-restricted-properties": ["error", ...reflect, ...hostMethods],
      },
    },
    {
      files: [
        "src/domain/**",
        "src/features/*/domain/**",
        "src/features/chat/application/state/**",
        "src/**/*-{facts,projection}.{ts,tsx}",
        "tests/**/*.model.ts",
      ],
      rules: { "no-restricted-globals": ["error", ...replay] },
    },
  ],
});
