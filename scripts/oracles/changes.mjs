// Run from the base checkout. The PR cannot change the policy inspecting its commits.
import { execFileSync } from "node:child_process";

const oracleSuffix = /(?:\.model\.ts|\.oracle(?:\.obsidian)?\.test\.tsx?)$/;
const oraclePath = (path) => path.startsWith("tests/") && oracleSuffix.test(path);
const policyPath = (path) => path.startsWith("scripts/oracles/") || path === "vitest.config.mts" || oraclePath(path);

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
function contractRevision(commits, base, head) {
  const contracts = [],
    production = [];
  for (const { sha, paths } of commits) {
    const contract = paths.find(policyPath);
    const implementation = paths.find(
      (path) => path === "manifest.json" || (path.startsWith("src/") && !path.startsWith("src/generated/app-server/")),
    );
    if (contract && implementation) throw new Error(`${sha}: commit ${contract} before the implementation in ${implementation}.`);
    if (contract) contracts.push(sha);
    if (implementation) production.push(sha);
  }
  if (!production.length) return head;
  const common = production.length === 1 ? production[0] : git("merge-base", "--octopus", ...production);
  const candidates = production.includes(common) ? git("show", "-s", "--format=%P", common).split(" ") : [common];
  for (const candidate of candidates) {
    const ancestors = new Set(git("rev-list", candidate, "--not", base).split("\n"));
    if (contracts.every((sha) => ancestors.has(sha))) return candidate;
  }
  throw new Error(
    `Move the contract commits (${contracts.map((sha) => sha.slice(0, 12)).join(", ")}) before the first implementation commit ${production[0].slice(0, 12)}.`,
  );
}

function main() {
  const [base, head, merged] = process.argv.slice(2);
  if (base === "--verify-tree") {
    const paths = git("diff", "--no-renames", "--name-only", "-z", head, merged).split("\0");
    if (paths.some(policyPath)) throw new Error("Merged contract inputs differ from the pre-implementation revision");
    process.exit(0);
  }
  const list = git("rev-list", "--reverse", "--topo-order", `${base}..${head}`).split("\n").filter(Boolean);
  const commits = list.map((sha) => {
    const parents = git("show", "-s", "--format=%P", sha).split(" ");
    // Each parent's commits are inspected separately. For a merge, only an
    // actual resolution introduces a new change of its own.
    const paths = (
      parents.length === 1
        ? git("diff", "--no-renames", "--name-only", "-z", parents[0], sha)
        : git("diff-tree", "--no-renames", "--cc", "--no-commit-id", "--name-only", "-r", "-z", sha)
    )
      .split("\0")
      .filter(Boolean);
    const oracles = paths.filter(oraclePath);
    if (oracles.length) {
      const stems = new Set(oracles.map((path) => path.replace(oracleSuffix, "")));
      const unrelated = paths.find(
        (path) =>
          !oraclePath(path) &&
          path !== "docs/oracle-laws.md" &&
          !(/\.fixture\.tsx?$/.test(path) && stems.has(path.replace(/\.fixture\.tsx?$/, ""))),
      );
      if (unrelated) {
        throw new Error(`${sha}: move ${unrelated} to a separate commit from ${oracles[0]}.`);
      }
    }
    const baseline = "src/app-server/compatibility.json";
    if (
      paths.includes(baseline) &&
      parents.length === 1 &&
      git("ls-tree", parents[0], "--", baseline) &&
      git("ls-tree", sha, "--", baseline)
    ) {
      const runtimePolicy = (rev) => {
        const metadata = JSON.parse(git("show", `${rev}:${baseline}`));
        delete metadata.codexAppServer.testedCliVersion;
        return JSON.stringify(metadata);
      };
      if (runtimePolicy(parents[0]) === runtimePolicy(sha)) return { sha, paths: paths.filter((path) => path !== baseline) };
    }
    return { sha, paths };
  });
  console.log(contractRevision(commits, base, head));
}

main();
