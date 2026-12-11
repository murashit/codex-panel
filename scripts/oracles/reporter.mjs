// Inspect real Oracles registrations and Vitest results, including every fixed case,
// calibration and determinism check. A file merely existing is insufficient.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, globSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyModel } from "./independence.mjs";
import { oracleProject, repoPath, sameRuntimeSource, verifySources } from "./sources.mjs";

function verify(declarations, registrations, modules) {
  const suites = new Map(modules.map((suite) => [repoPath(suite.moduleId), suite]));
  const registered = new Set();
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
    if (cases.some((test) => test.result().state !== "passed")) throw new Error(`Incomplete law: ${id}`);
    // Oracles registers the labelled enumerated histories first. A user-chosen
    // history label starting with "calibration: " is not a calibration.
    const checks = typeof histories === "number" ? cases.slice(histories) : cases;
    if (!checks.some((test) => test.name.startsWith("calibration: "))) throw new Error(`Missing calibration: ${id}`);
    declarations.get(path).delete(id);
  }
  for (const [file, missing] of declarations)
    if (missing.size) throw new Error(`Oracle never registered: ${[...missing.keys()].join(", ")} in ${file}`);
}

function changedSources() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
  let base = process.env.PANEL_ORACLE_BASE;
  if (base) {
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error("Expected a full base commit SHA");
  } else {
    const main = spawnSync("git", ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"], { encoding: "utf8" });
    if (main.status !== 0) return new Set();
    base = git("merge-base", "HEAD", main.stdout.trim());
  }
  const paths = [
    ...git("diff", "--no-renames", "--name-only", "-z", base).split("\0"),
    ...git("ls-files", "--others", "--exclude-standard", "-z").split("\0"),
  ].filter(Boolean);
  const changed = new Set(paths.filter((file) => file.startsWith("src/")));
  // The erasure comparison assumes the same compiler, bundler and test settings.
  if (
    globSync("src/**/tsconfig*.json").length ||
    paths.some(
      (file) =>
        /(?:^|\/)(?:tsconfig[^/]*\.json|package\.json)$/.test(file) ||
        ["esbuild.config.mjs", "package-lock.json", "vitest.config.mts", "vitest.oracle.config.mts"].includes(file),
    )
  )
    return changed;
  for (const file of changed) {
    if (!/\.tsx?$/.test(file)) continue;
    const previous = spawnSync("git", ["show", `${base}:${file}`], { encoding: "utf8" });
    if (previous.status !== 0) continue;
    try {
      if (sameRuntimeSource(file, previous.stdout, readFileSync(file, "utf8"))) changed.delete(file);
    } catch {
      // Missing or unreadable sources still need the usual ownership checks.
    }
  }
  return changed;
}

export default class OracleReporter {
  onInit(context) {
    this.context = context;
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
      const inputs = verifySources(
        this.declarations,
        changedSources(),
        this.context.projects.flatMap((project) => project.config.setupFiles.map(repoPath)),
        project,
      );
      if (strict) {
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
      verify(this.declarations, registrations, modules);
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
