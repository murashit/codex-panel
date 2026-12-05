import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import coverage from "istanbul-lib-coverage";
import sourceMaps from "istanbul-lib-source-maps";

async function readMap(file) {
  return coverage.createCoverageMap(JSON.parse(await readFile(file, "utf8")));
}

const baseline = await readMap("reports/unit/coverage-final.json");
const cli = await readMap("reports/cli/coverage-final.json");
const desktop = await readMap("reports/desktop/coverage.json");
desktop.merge(await readMap("reports/desktop/coverage-restart.json"));
const desktopSources = await sourceMaps.createSourceMapStore().transformCoverage(desktop);

// V8 and Istanbul can assign different statement and branch IDs. Compare hits by
// original source line, using the full Vitest project's executable lines as the denominator.
function lineHits(map) {
  return new Map(map.files().map((file) => [path.resolve(file), map.fileCoverageFor(file).getLineCoverage()]));
}
const cliHits = lineHits(cli);
const desktopHits = lineHits(desktopSources);
const totals = { executable: 0, unit: 0, withCli: 0, combined: 0 };
const files = {};
for (const [file, lines] of lineHits(baseline)) {
  const native = cliHits.get(file);
  const obsidian = desktopHits.get(file);
  const uncovered = [];
  for (const [line, hits] of Object.entries(lines)) {
    totals.executable++;
    if (hits) totals.unit++;
    if (hits || native?.[line]) totals.withCli++;
    if (hits || native?.[line] || obsidian?.[line]) totals.combined++;
    else uncovered.push(Number(line));
  }
  files[path.relative(process.cwd(), file)] = uncovered;
}
if (!desktopHits.has(path.resolve("src/main.ts"))) throw Error("Desktop coverage did not map to Panel sources");
await writeFile("reports/coverage-lines.json", JSON.stringify({ totals, uncoveredLines: files }, null, 2));
console.log(JSON.stringify({ ...totals, report: "reports/coverage-lines.json" }));
