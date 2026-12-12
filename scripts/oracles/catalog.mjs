import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { inspect } from "node:util";
import { build } from "esbuild";
import { lawDefinitions } from "./independence.mjs";
import { parseSource } from "./sources.mjs";

function reviewCases({ id, histories, label, calibrations }) {
  const enumerated = Array.isArray(histories) ? histories : histories.enumerated;
  const fixed = histories.fixed ?? [];
  const indices = new Set();
  for (const { history } of calibrations ?? []) {
    if (enumerated && Number.isInteger(history?.enumerated)) {
      if (history.enumerated < 0 || history.enumerated >= enumerated.length) throw new Error(`Unknown calibration index in ${id}`);
      indices.add(history.enumerated);
    }
    if (enumerated && label && typeof history?.enumerated === "string") {
      const index = enumerated.findIndex((item) => label(item) === history.enumerated);
      if (index >= 0) indices.add(index);
    }
    if (history?.fixed !== undefined) {
      const index = fixed.findIndex((item) => item.name === history.fixed);
      if (index < 0) throw new Error(`Unknown fixed calibration history in ${id}: ${history.fixed}`);
      indices.add(index);
    }
  }
  if (!indices.size && (enumerated ?? fixed).length) indices.add(0);
  return [...indices]
    .sort((a, b) => a - b)
    .map((index) => (enumerated ? { name: label?.(enumerated[index]) ?? `Case ${index + 1}`, history: enumerated[index] } : fixed[index]));
}

const unavailable = new Error("The example depends on the observed trace.");
function unavailableObservation() {
  throw unavailable;
}
const trace = new Proxy([], {
  get: unavailableObservation,
  has: unavailableObservation,
  ownKeys: unavailableObservation,
  getOwnPropertyDescriptor: unavailableObservation,
});
const format = (value) =>
  inspect(value, {
    depth: null,
    sorted: true,
    compact: true,
    breakLength: 100,
    maxArrayLength: null,
    maxStringLength: null,
    customInspect: false,
  });

function predictExample({ name, history }, { resolve, model }) {
  const plan = resolve ? resolve(history) : history;
  let expected;
  try {
    expected = model(plan, trace);
  } catch (error) {
    if (error !== unavailable) throw error;
    return { name, history: format(history), expected: "Depends on the observed trace.", checkpoints: [] };
  }
  const checkpoints =
    Array.isArray(expected) && expected.every((step) => typeof step?.checkpoint === "string")
      ? expected.map((step) => step.checkpoint)
      : [];
  return {
    name,
    history: format(history),
    expected: format(expected),
    checkpoints,
  };
}

const output = "docs/oracle-laws.md";
const suites = globSync("tests/**/*.oracle{,.obsidian}.test.{ts,tsx}").map((file) => file.split(sep).join("/"));
if (!suites.length) throw new Error("No oracle declarations found");
const modelPath = (file) => file.replace(/\.oracle(?:\.obsidian)?\.test\.tsx?$/, ".model");
const directory = mkdtempSync(resolve("node_modules/.panel-law-catalog-"));
try {
  await build({
    entryPoints: suites.map((file) => `${modelPath(file)}.ts`),
    outbase: ".",
    outdir: directory,
    outExtension: { ".js": ".mjs" },
    platform: "node",
    bundle: true,
    splitting: true,
    format: "esm",
    packages: "external",
  });
  const laws = [];
  for (const file of suites) {
    const model = modelPath(file);
    const module = await import(pathToFileURL(join(directory, `${model}.mjs`)).href);
    const definitions = Array.from(lawDefinitions(parseSource(`${model}.ts`)), ({ name }) => module[name.text]);
    if (!definitions.length) throw new Error(`No law definition for ${file}`);
    for (const options of definitions) {
      const { id, law, calibrations = [] } = options;
      const examples = reviewCases(options).map((item) => predictExample(item, options));
      const scope =
        Array.isArray(options.histories) || options.histories.enumerated
          ? `${(options.histories.enumerated ?? options.histories).length} enumerated histories`
          : `Generated histories, ${options.histories.runs} draws per campaign plus fixed and constructed cases`;
      laws.push({ id, file, law, scope, examples, calibrations: calibrations.map((c) => c.name) });
    }
  }
  laws.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const lines = [
    "# Oracle laws",
    "",
    "These behavioral tests describe what Panel is expected to do. Read each example against the intended workflow. A linked workflow, design principle or protocol field may leave the specific outcome open. Review that choice before checking the model and the observations made by its driver.",
    "",
    "The expandable predictions are computed from calibration inputs, falling back to the first available history. They show expected observations only. Calibration checks a deliberately wrong answer. Neither establishes what a live Obsidian or Codex instance will do. See [validation](development.md#validate-a-change) for host checks.",
    "",
    "## Guarantees at a glance",
    "",
    "Each statement links to the histories, predictions and limits of its model.",
    "",
    ...laws.map(({ id, law }) => `- [${id}](#${id.replaceAll(".", "")}) — ${law.statement}`),
  ];
  for (const [i, { id, file, law, scope, examples, calibrations }] of laws.entries()) {
    if (laws[i - 1]?.id === id) throw new Error(`Duplicate law: ${id}`);
    lines.push("", `## ${id}`, "", law.statement, "", `**Example** — ${law.authority}`, "", `**Scope** — ${scope}. ${law.limits}`);
    if (calibrations.length) lines.push("", "**Faults used for calibration**", "", ...calibrations.map((name) => `- ${name}`));
    lines.push("", `[Law and model](../${modelPath(file)}.ts) · [Oracle test](../${file})`);
    if (examples.length) lines.push("", "<details>", "<summary>Inspect inputs and model predictions</summary>");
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
    if (examples.length) lines.push("", "</details>");
  }
  const document = `${lines.join("\n")}\n`;
  const saved = existsSync(output) ? readFileSync(output, "utf8").replaceAll("\r\n", "\n") : undefined;
  if (saved !== document) {
    if (process.argv.includes("--check")) throw new Error(`Stale or missing ${output}. Run npm run docs:laws`);
    writeFileSync(output, document);
    console.log(`Updated ${output} (${laws.length} laws)`);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
