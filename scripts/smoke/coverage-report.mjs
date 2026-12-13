import { readFile } from "node:fs/promises";
import path from "node:path";
import coverage from "istanbul-lib-coverage";
import sourceMaps from "istanbul-lib-source-maps";

import { writeReport } from "../report.mjs";

async function readMap(file) {
  return coverage.createCoverageMap(JSON.parse(await readFile(file, "utf8")));
}

const baseline = await readMap("reports/unit/coverage-final.json");
const cli = await readMap("reports/cli/coverage-final.json");
const desktop = await readMap("reports/desktop/coverage.json");
desktop.merge(await readMap("reports/desktop/coverage-restart.json"));
const desktopSources = await sourceMaps.createSourceMapStore().transformCoverage(desktop);

function lineHits(map) {
  return new Map(map.files().map((file) => [path.resolve(file), map.fileCoverageFor(file).getLineCoverage()]));
}
const cliHits = lineHits(cli);
const desktopHits = lineHits(desktopSources);
const totals = { executable: 0, unit: 0, withCli: 0, combined: 0 };
const files = {};
let hasCliHits = false;
let hasDesktopHits = false;
for (const [file, lines] of lineHits(baseline)) {
  const native = cliHits.get(file);
  const obsidian = desktopHits.get(file);
  const uncovered = [];
  for (const [line, hits] of Object.entries(lines)) {
    totals.executable++;
    if (hits) totals.unit++;
    const cliHit = native?.[line] > 0;
    const desktopHit = obsidian?.[line] > 0;
    hasCliHits ||= cliHit;
    hasDesktopHits ||= desktopHit;
    if (hits || cliHit) totals.withCli++;
    if (hits || cliHit || desktopHit) totals.combined++;
    else uncovered.push(Number(line));
  }
  files[path.relative(process.cwd(), file)] = uncovered;
}
if (!totals.executable) throw Error("Vitest coverage contains no executable Panel lines.");
if (!totals.unit) throw Error("Vitest recorded no hits on executable Panel lines.");
if (!hasCliHits) throw Error("CLI coverage recorded no hits on the Panel lines measured by Vitest.");
if (!hasDesktopHits) throw Error("Desktop coverage recorded no hits on the Panel lines measured by Vitest.");
if (!desktopHits.has(path.resolve("src/main.ts"))) throw Error("Desktop coverage did not map to Panel sources");
await writeReport("reports/coverage-lines.json", { totals, uncoveredLines: files });
