import esbuild from "esbuild";

import { buildStyles } from "./scripts/styles/build.mjs";

const coverage = Boolean(process.env.PANEL_COVERAGE_BUILD);

await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "@codemirror/state", "@codemirror/view"],
  format: "cjs",
  platform: "node",
  target: "es2022",
  jsx: "automatic",
  jsxImportSource: "preact",
  outfile: coverage ? "reports/desktop/main.js" : "main.js",
  plugins: coverage ? [(await import("./scripts/smoke/coverage-build.mjs")).coveragePlugin] : [],
  sourcemap: false,
  minify: true,
  logLevel: "info",
});

await buildStyles(coverage ? "reports/desktop/styles.css" : "styles.css");
