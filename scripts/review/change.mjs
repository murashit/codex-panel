import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { parseArgs, promisify } from "node:util";
import { Stryker } from "@stryker-mutator/core";

import { writeReport } from "../report.mjs";

const [review, ...args] = process.argv.slice(2);
const { values } = parseArgs({ args, options: { base: { type: "string", default: "origin/main" } } });
const run = promisify(execFile);
const git = async (...command) =>
  (await run("git", ["--literal-pathspecs", ...command], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 })).stdout;
const base = (await git("merge-base", "--", values.base, "HEAD")).trim();
const roots = review === "mutation" ? ["src"] : ["src", "tests"];
const paths = new Map();
const status = await git("diff", "--find-renames", "--name-status", "--diff-filter=ACMRT", "-z", base, "--", ...roots);
const entries = status.split("\0");
for (let index = 0; index < entries.length - 1; ) {
  const kind = entries[index++];
  const original = entries[index++];
  const destination = /^[RC]/.test(kind) ? entries[index++] : original;
  paths.set(destination, kind === "A" || kind.startsWith("C") ? null : original);
}
const untracked = await git("ls-files", "--others", "--exclude-standard", "-z", "--", ...roots);
for (const file of untracked.split("\0").filter(Boolean)) paths.set(file, null);

const changes = new Map();
for (const [file, original] of paths) {
  if (file.startsWith("src/generated/")) continue;
  if (review === "mutation" && (!/\.tsx?$/.test(file) || file.endsWith(".d.ts"))) continue;
  if (original === null) {
    changes.set(file, [[1, Infinity]]);
    continue;
  }
  const patch = await git(
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--inter-hunk-context=0",
    "--unified=0",
    `${base}:${original}`,
    "--",
    file,
  );
  const ranges = [];
  for (const match of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = Number(match[2] ?? 1);
    if (count) ranges.push([start, start + count - 1]);
  }
  if (ranges.length) changes.set(file, ranges);
}

const duplicationReport = "reports/duplication/changed.json";
const mutationSummary = "reports/review-mutation/review.json";
const mutationReport = "reports/review-mutation/mutation.json";
if (review === "mutation") {
  rmSync(mutationSummary, { force: true });
  rmSync(mutationReport, { force: true });
}

if (!changes.size) {
  if (review === "duplication") await writeReport(duplicationReport, { duplicates: [] });
  else await writeReport(mutationSummary, { status: "skipped", reason: "no-changed-source-lines", report: null });
} else if (review === "mutation") {
  const mutate = [];
  for (const [file, ranges] of changes) {
    const literalMinimatchPath = file.replace(/[?*()[\]{}]/g, "[$&]");
    for (const [start, end] of ranges) mutate.push(end === Infinity ? literalMinimatchPath : `${literalMinimatchPath}:${start}-${end}`);
  }
  await new Stryker({
    mutate,
    incrementalFile: "reports/review-mutation/stryker-incremental.json",
    concurrency: 2,
    reporters: ["json"],
    jsonReporter: { fileName: mutationReport },
    // A change with no related tests is a review finding. Vitest reports it in the dry run.
    allowEmpty: true,
    allowConsoleColors: false,
  }).runMutationTest();
  await writeReport(mutationSummary, { status: "completed", report: mutationReport });
} else {
  const directory = mkdtempSync(join(tmpdir(), "panel-duplication-"));
  try {
    await run(process.execPath, [
      "node_modules/jscpd/run-jscpd.js",
      "src",
      "tests",
      "--ignore",
      "**/src/generated/**,src/generated/**",
      "--absolute",
      "--reporters",
      "json",
      "--output",
      directory,
    ]);
    const { duplicates } = JSON.parse(readFileSync(join(directory, "jscpd-report.json"), "utf8"));
    const findings = [];
    for (const { firstFile, secondFile } of duplicates) {
      const sides = [firstFile, secondFile].map(({ name, start, end }) => ({ file: relative(".", name).split(sep).join("/"), start, end }));
      if (sides.some(({ file, start, end }) => changes.get(file)?.some(([low, high]) => low <= end && start <= high))) {
        findings.push({ firstFile: sides[0], secondFile: sides[1] });
      }
    }
    await writeReport(duplicationReport, { duplicates: findings });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
