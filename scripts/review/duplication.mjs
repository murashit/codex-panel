import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { relative, sep } from "node:path";
import { parseArgs, promisify } from "node:util";

import { writeReport } from "../report.mjs";

const args = process.argv.slice(2);
const { values } = parseArgs({ args, options: { base: { type: "string", default: "origin/main" } } });
const run = promisify(execFile);
const git = async (...command) =>
  (await run("git", ["--literal-pathspecs", ...command], { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 })).stdout;
const base = (await git("merge-base", "--", values.base, "HEAD")).trim();
const roots = ["src", "tests"];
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

const { duplicates } = JSON.parse(await readFile("reports/duplication/jscpd-report.json", "utf8"));
const findings = [];
for (const { firstFile, secondFile } of duplicates) {
  const sides = [firstFile, secondFile].map(({ name, start, end }) => ({ file: relative(".", name).split(sep).join("/"), start, end }));
  if (sides.some(({ file, start, end }) => changes.get(file)?.some(([low, high]) => low <= end && start <= high))) {
    findings.push({ firstFile: sides[0], secondFile: sides[1] });
  }
}
await writeReport("reports/duplication/changed.json", { duplicates: findings });
