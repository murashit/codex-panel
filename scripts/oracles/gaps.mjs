import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyModel } from "./independence.mjs";
import { authoredControls, oracleProject } from "./sources.mjs";

function ownedSources() {
  const suites = globSync("tests/**/*.oracle{,.obsidian}.test.{ts,tsx}");
  const project = oracleProject(suites);
  return [...new Set(suites.flatMap((suite) => [...verifyModel(suite, project).values()].flat()))].sort();
}

function selectShard(controls, args) {
  if (!controls.length) throw new Error("Expected at least one authored regression.");
  if (!args.length) return controls;
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(args[0]);
  if (!match || args.length !== 1) throw new Error("Expected --controls <index>/<count>");
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (index > count || count > controls.length) throw new Error("Invalid mutation shard");
  const ordered = controls.toSorted((a, b) => a.source.localeCompare(b.source) || a.id.localeCompare(b.id));
  const boundary = (n) => Math.floor((ordered.length * n) / count);
  return ordered.slice(boundary(index - 1), boundary(index));
}

function selectMutations(args) {
  const controls = authoredControls();
  if (args[0] === "--controls") {
    const sources = [...new Set(controls.map((control) => control.source))];
    return { sources, definitions: controls, only: selectShard(controls, args.slice(1)) };
  }
  const sources = args.length ? args : ownedSources();
  return { sources, definitions: controls.filter((control) => sources.includes(control.source)) };
}

const { sources, definitions, only } = selectMutations(process.argv.slice(2));
const out = mkdtempSync(join(tmpdir(), "panel-oracle-gaps-"));
const options = [
  "--package",
  ".",
  "--config",
  "scripts/oracles/vitest.config.mts",
  "--seed",
  process.env.ORACLE_SEED ?? "20261206",
  "--source",
  sources.join(","),
  "--out",
  out,
];
if (definitions.length) {
  const directory = join(out, "controls");
  mkdirSync(directory);
  writeFileSync(join(directory, "selected.json"), JSON.stringify(definitions));
  options.push("--mutants", directory);
}
if (only) {
  options.push("--only", only.map(({ id }) => `authored:${id}`).join(","));
  if (process.env.CI) options.push("--contexts", "4");
}

const cli = new URL("./oracle-gaps/index.mjs", import.meta.resolve("@tanstack/oracles/package.json"));
const result = spawnSync(process.execPath, [fileURLToPath(cli), ...options], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
const report = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
if (report.provisional || report.excluded.length || report.nondeterministic.length || !report.baseline.some((suite) => suite.passed > 0))
  throw new Error(`Incomplete oracle baseline. See ${out}/summary.md`);
for (const { id, source, oracle } of only ?? definitions) {
  const ownerDetected = report.results.some(
    (row) =>
      row.authoredId === id && row.source === source && row.outcome === "killed" && row.by?.some((test) => test.startsWith(`${oracle} > `)),
  );
  if (!ownerDetected) throw new Error(`Expected ${oracle} to detect ${id}. See ${out}/summary.md`);
}
