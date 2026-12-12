import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, globSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { diffLines } from "diff";
import { ordinaryTest } from "../ci.mjs";
import { verifyModel } from "./independence.mjs";
import { authoredControls, oracleProject, repoPath, sameRuntimeSource, verifySources } from "./sources.mjs";

function checkCalls(id, files, cases, coverage) {
  const called = new Set(cases.flatMap((test) => test.meta().called ?? []));
  for (const file of new Set(files)) {
    const source = coverage.fileCoverageFor(resolve(file));
    if (Object.keys(source.f).length) {
      if (!called.has(resolve(file)))
        throw new Error(`${id} did not call a function in ${file}. Exercise it in a history or correct owns.`);
    } else if (!authoredControls().some((control) => control.source === file && control.oracle === id)) {
      throw new Error(`${file} has no function calls to measure. Add a production mutation that ${id} detects.`);
    }
  }
}

function checkChangedLines(changes, coverage) {
  if (!coverage) throw new Error("Missing PR coverage. Run the full suite with Istanbul enabled.");
  for (const path of coverage.files()) {
    const file = repoPath(path);
    if (!changes.has(file)) continue;
    const hits = coverage.fileCoverageFor(path).getLineCoverage();
    const missed = [];
    let line = 1;
    for (const part of diffLines(changes.get(file), readFileSync(file, "utf8"))) {
      if (part.removed) continue;
      const end = line + part.count;
      if (part.added) {
        for (let n = line; n < end; n++) if (hits[n] === 0) missed.push(`${file}:${n}`);
      }
      line = end;
    }
    if (missed.length)
      throw new Error(`No test executed these changed lines. Exercise the behavior and assert its result:\n${missed.join("\n")}`);
  }
}

function verify(declarations, registrations, modules, coverage) {
  const suites = new Map(modules.map((suite) => [repoPath(suite.moduleId), suite]));
  const registered = new Set();
  const lawTests = new Set();
  for (const { file, id, histories } of registrations) {
    const path = repoPath(file);
    if (!declarations.get(path)?.has(id)) throw new Error(`Unexpected oracle registration: ${id} in ${path}`);
    if (registered.has(id)) throw new Error(`Duplicate oracle ID: ${id}`);
    registered.add(id);
    const count = typeof histories === "number" ? histories : histories.runs;
    if (!(count > 0)) throw new Error(`No histories: ${id}`);
    const groups = [...suites.get(path).children.allSuites()].filter((group) => group.name === id);
    if (groups.length !== 1) throw new Error(`Missing or ambiguous test group: ${id}`);
    const cases = [...groups[0].children.allTests()];
    for (const test of cases) lawTests.add(test.id);
    if (cases.some((test) => test.result().state !== "passed")) throw new Error(`Incomplete law: ${id}`);
    const checks = typeof histories === "number" ? cases.slice(histories) : cases;
    if (!checks.some((test) => test.name.startsWith("calibration: "))) throw new Error(`Missing calibration: ${id}`);
    if (coverage) checkCalls(id, declarations.get(path).get(id), cases, coverage);
    declarations.get(path).delete(id);
  }
  for (const [file, missing] of declarations) {
    if (missing.size) throw new Error(`Oracle never registered: ${[...missing.keys()].join(", ")} in ${file}`);
    for (const test of suites.get(file).children.allTests())
      if (!lawTests.has(test.id)) throw new Error(`Move ${test.name} in ${file} to a unit test. Oracle suites only run registered laws.`);
  }
}

function changedSources() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
  let base = process.env.PANEL_ORACLE_BASE;
  if (base) {
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("Expected a full base commit SHA");
  } else {
    const main = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"], { encoding: "utf8" });
    if (main.status !== 0) return new Map();
    base = git("merge-base", "HEAD", main.stdout.trim());
  }
  const paths = git("ls-files", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
  const renamed = new Map();
  const entries = git("diff", "--find-renames", "--name-status", "-z", base).split("\0");
  for (let i = 0; i < entries.length - 1;) {
    const status = entries[i++];
    const path = entries[i++];
    paths.push(path);
    if (status.startsWith("R")) {
      const dest = entries[i++];
      paths.push(dest);
      renamed.set(dest, path);
    }
  }
  const changed = new Map(
    paths
      .filter((file) => file.startsWith("src/") && /\.tsx?$/.test(file) && !file.startsWith("src/generated/app-server/"))
      .map((file) => [file, ""]),
  );
  const allowTypeChanges =
    !globSync("src/**/tsconfig*.json").length &&
    !paths.some(
      (file) =>
        /(?:^|\/)(?:tsconfig[^/]*\.json|package\.json)$/.test(file) ||
        ["esbuild.config.mjs", "package-lock.json", "vitest.config.mts", "scripts/oracles/vitest.config.mts"].includes(file),
    );
  for (const file of changed.keys()) {
    const previous = spawnSync("git", ["show", `${base}:${renamed.get(file) ?? file}`], { encoding: "utf8" });
    if (previous.status !== 0) continue;
    changed.set(file, previous.stdout);
    try {
      const current = readFileSync(file, "utf8");
      if (!renamed.has(file) && sameRuntimeSource(file, previous.stdout, current, allowTypeChanges)) changed.delete(file);
    } catch {}
  }
  return changed;
}

export default class OracleReporter {
  constructor({ measure }) {
    this.measure = measure;
  }

  onInit(context) {
    this.context = context;
  }

  onCoverage(map) {
    this.coverage = map;
  }

  async onTestRunStart(specs) {
    const { config } = this.context;
    const strict = Boolean(process.env.PANEL_ORACLE_BASE);
    const filtered =
      this.context.getGlobalTestNamePattern() ||
      config.tagsFilter?.length ||
      specs.some((spec) => spec.testLines?.length || spec.testNames?.length || spec.testIds?.length);
    if (filtered && !strict) return;
    this.wholeSuite =
      !filtered &&
      !config.project?.length &&
      !config.shard &&
      !config.cliOptions.exclude?.length &&
      specs.length === (await this.context.globTestSpecifications()).length;
    const full = strict || this.wholeSuite;
    const files = full
      ? globSync("tests/**/*.oracle{,.obsidian}.test.{ts,tsx}").map(repoPath)
      : specs.map((spec) => repoPath(spec.moduleId)).filter((file) => /\.oracle(?:\.obsidian)?\.test\.tsx?$/.test(file));
    if (!files.length) {
      if (full) throw new Error("No oracle tests discovered");
      return;
    }
    const project = oracleProject(files);
    this.declarations = new Map(files.map((file) => [file, verifyModel(file, project)]));
    if (full) {
      const sources = changedSources();
      this.changes = this.measure && this.wholeSuite ? sources : undefined;
      const { owners, inputs } = verifySources(
        this.declarations,
        sources,
        this.context.projects.flatMap((project) => project.config.setupFiles.map(repoPath)),
        project,
      );
      if (this.changes) config.coverage.include = [...owners];
      if (strict) {
        for (const path of inputs) {
          if (ordinaryTest(path))
            throw new Error(`Oracle inputs include an ordinary test: ${path}. Move shared code into a helper before implementation.`);
        }
        const changed = execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", "HEAD", "--", "tests"], { encoding: "utf8" });
        const late = changed.split("\0").filter((file) => inputs.has(file));
        if (late.length) throw new Error(`Commit oracle helpers before implementation: ${late.join(", ")}`);
      }
    }
    this.manifest = process.env.ORACLE_MANIFEST;
    if (!this.manifest) {
      this.directory = mkdtempSync(join(tmpdir(), "panel-laws-"));
      this.manifest = join(this.directory, "registrations.jsonl");
      process.env.ORACLE_MANIFEST = this.manifest;
    }
    this.offset = statSync(this.manifest, { throwIfNoEntry: false })?.size ?? 0;
  }

  onTestRunEnd(modules, errors, reason) {
    if (!this.manifest) return;
    try {
      if (reason !== "passed" || errors.length) return;
      const registrations = readFileSync(this.manifest)
        .subarray(this.offset)
        .toString("utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      if (this.changes) checkChangedLines(this.changes, this.coverage);
      verify(this.declarations, registrations, modules, this.changes && this.coverage);
      if (this.wholeSuite && process.env.CI) {
        for (const suite of modules) {
          for (const test of suite.children.allTests()) {
            if (test.result().state !== "passed")
              throw new Error(
                `CI requires the complete Vitest suite. Restore the skipped test in ${repoPath(suite.moduleId)}: ${test.fullName}`,
              );
          }
        }
      }
      if (process.env.PANEL_ORACLE_BASE && process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, `verified_suite=${this.wholeSuite ? "full" : "oracles"}\n`);
    } finally {
      if (this.directory) {
        delete process.env.ORACLE_MANIFEST;
        rmSync(this.directory, { recursive: true, force: true });
        this.directory = undefined;
      }
      this.manifest = undefined;
    }
  }
}
