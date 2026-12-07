import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const output = "docs/oracle-laws.md";
// Resolve local inputs without importing suites. Package inputs are pinned by the lockfile.
const suites = globSync("tests/**/*.oracle{,.obsidian}.test.{ts,tsx}");
if (!suites.length) throw new Error("No oracle declarations found");
const graph = await build({
  entryPoints: [...suites, "tests/mocks/obsidian.ts", "scripts/oracles/catalog.collect.mjs", "scripts/oracles/catalog.config.mjs"],
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  outdir: "out",
  write: false,
  metafile: true,
});
const inputs = new Set([
  ...Object.keys(graph.metafile.inputs),
  "scripts/oracles/catalog.mjs",
  "tsconfig.json",
  "package.json",
  "package-lock.json",
  ".node-version",
]);
const digest = (value) => createHash("sha256").update(value).digest("hex");
const hash = createHash("sha256");
for (const file of [...inputs].sort()) {
  let content = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  // Publishing versions identify builds. Preserve dependency versions and protocol settings.
  if (["package.json", "manifest.json", "package-lock.json", "src/app-server/compatibility.json"].includes(file)) {
    const metadata = JSON.parse(content);
    if (file === "src/app-server/compatibility.json") delete metadata.codexAppServer.testedCliVersion;
    else delete metadata.version;
    if (file === "package-lock.json") delete metadata.packages[""].version;
    content = JSON.stringify(metadata);
  }
  hash.update(JSON.stringify([file, digest(content)]));
}
const inputHash = hash.digest("hex");
const stamp = (body) => `<!-- oracle-catalog ${inputHash} ${digest(body)} -->`;
if (existsSync(output)) {
  const saved = readFileSync(output, "utf8").replaceAll("\r\n", "\n");
  const end = saved.indexOf("\n");
  if (saved.slice(0, end) === stamp(saved.slice(end + 1))) process.exit(0);
}
if (process.argv.includes("--check")) throw new Error(`Stale or missing ${output}. Run npm run docs:laws`);

const directory = mkdtempSync(join(tmpdir(), "panel-law-catalog-"));
const records = join(directory, "catalog.json");
try {
  const result = spawnSync(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "list", "--no-staticParse", "--config", "scripts/oracles/catalog.config.mjs"],
    {
      env: { ...process.env, PANEL_CATALOG: records },
      stdio: "inherit",
    },
  );
  if (result.status !== 0) throw new Error("Could not collect oracle declarations");
  const laws = JSON.parse(readFileSync(records, "utf8"));
  laws.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const lines = [
    "# Oracle laws",
    "",
    "For each law, compare the guarantee and its stated limits with the model’s prediction. The diagram shows the order of predicted checkpoints. The calibration list names faults the checker should catch.",
    "",
    "Examples come from the histories named or indexed by calibrations. When none can be resolved, the catalog shows the first available history.",
  ];
  for (const [i, { id, file, law, examples, calibrations }] of laws.entries()) {
    if (laws[i - 1]?.id === id) throw new Error(`Duplicate law: ${id}`);
    lines.push("", `## ${id}`, "", law.statement, "", `**Authority:** ${law.authority}`, "", `**Limits:** ${law.limits}`);
    for (const example of examples) {
      lines.push(
        "",
        `**${example.name}**`,
        "",
        "History",
        "",
        "````text",
        example.history,
        "````",
        "",
        "Model prediction",
        "",
        "````text",
        example.expected,
        "````",
      );
      if (example.checkpoints.length > 1) {
        const nodes = example.checkpoints.map(
          (name, i) => `s${i}["${name.replace(/[^\p{L}\p{N} _-]/gu, (c) => `#${c.codePointAt(0)};`)}"]`,
        );
        lines.push("", "```mermaid", "flowchart TD", `    ${nodes.join(" --> ")}`, "```");
      }
    }
    if (calibrations.length) lines.push("", "**Faults used for calibration**", "", ...calibrations.map((name) => `- ${name}`));
    lines.push("", `[Oracle declaration](../${file})`);
  }
  const document = `${lines.join("\n")}\n`;
  writeFileSync(output, `${stamp(document)}\n${document}`);
  console.log(`Updated ${output} (${laws.length} laws)`);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
