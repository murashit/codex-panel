import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyModel } from "./independence.mjs";
import { oracleProject } from "./sources.mjs";

const paths = process.argv.slice(2);
const controlsOnly = paths.length === 1 && paths[0] === "--controls";
const mutants = "scripts/oracles/mutants";
const controls = globSync(`${mutants}/*.json`).flatMap((path) => JSON.parse(readFileSync(path, "utf8")));
function ownedSources() {
  const suites = globSync("tests/**/*.oracle{,.obsidian}.test.{ts,tsx}");
  const project = oracleProject(suites);
  return [...new Set(suites.flatMap((suite) => [...verifyModel(suite, project).values()].flat()))].sort();
}
const sources = controlsOnly ? [...new Set(controls.map((control) => control.source))] : paths.length ? paths : ownedSources();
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
const selected = controls.filter((control) => sources.includes(control.source));
if (selected.length) {
  const directory = join(out, "controls");
  mkdirSync(directory);
  writeFileSync(join(directory, "selected.json"), JSON.stringify(selected));
  options.push("--mutants", directory);
}
if (controlsOnly) options.push("--only", controls.map(({ id }) => `authored:${id}`).join(","));

const cli = new URL("./oracle-gaps/index.mjs", import.meta.resolve("@tanstack/oracles/package.json"));
const result = spawnSync(process.execPath, [fileURLToPath(cli), ...options], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
const report = JSON.parse(readFileSync(join(out, "results.json"), "utf8"));
if (report.provisional || report.excluded.length || report.nondeterministic.length || !report.baseline.some((suite) => suite.passed > 0))
  throw new Error(`Incomplete oracle baseline. See ${out}/summary.md`);
if (controlsOnly && !selected.length) throw new Error("Expected at least one authored regression.");
for (const { id, source, oracle } of selected) {
  const ownerDetected = report.results.some(
    (row) =>
      row.authoredId === id && row.source === source && row.outcome === "killed" && row.by?.some((test) => test.startsWith(`${oracle} > `)),
  );
  if (!ownerDetected) throw new Error(`Expected ${oracle} to detect ${id}. See ${out}/summary.md`);
}
