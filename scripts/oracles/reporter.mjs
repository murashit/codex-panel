import { appendFileSync, globSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyModel } from "./independence.mjs";
import { oracleProject, repoPath, verifySources } from "./sources.mjs";

function verify(declarations, registrations, modules) {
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
    declarations.get(path).delete(id);
  }
  for (const [file, missing] of declarations) {
    if (missing.size) throw new Error(`Oracle never registered: ${[...missing.keys()].join(", ")} in ${file}`);
    for (const test of suites.get(file).children.allTests())
      if (!lawTests.has(test.id)) throw new Error(`Move ${test.name} in ${file} to a unit test. Oracle suites only run registered laws.`);
  }
}

export default class OracleReporter {
  onInit(context) {
    this.context = context;
  }

  async onTestRunStart(specs) {
    const { config } = this.context;
    const strict = process.env.PANEL_REQUIRE_FULL_SUITE === "1";
    const filtered =
      this.context.getGlobalTestNamePattern() ||
      config.tagsFilter?.length ||
      specs.some((spec) => spec.testLines?.length || spec.testNames?.length || spec.testIds?.length);
    if (filtered && !strict) return;
    const full =
      !filtered &&
      !config.project?.length &&
      !config.shard &&
      !config.cliOptions.exclude?.length &&
      specs.length === (await this.context.globTestSpecifications()).length;
    if (strict && !full) throw new Error("CI requires the complete Vitest suite");
    const files = full
      ? globSync("tests/**/*.oracle{,.obsidian}.test.{ts,tsx}").map(repoPath)
      : specs.map((spec) => repoPath(spec.moduleId)).filter((file) => /\.oracle(?:\.obsidian)?\.test\.tsx?$/.test(file));
    if (!files.length) {
      if (full) throw new Error("No oracle tests discovered");
      return;
    }
    const project = oracleProject(files);
    this.declarations = new Map(files.map((file) => [file, verifyModel(file, project)]));
    if (full)
      verifySources(
        this.declarations,
        specs.map((spec) => repoPath(spec.moduleId)),
        project,
      );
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
      if (process.env.PANEL_REQUIRE_FULL_SUITE === "1" && process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, "verified_suite=full\n");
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
