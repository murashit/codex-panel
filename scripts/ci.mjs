import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

function changed(from, merged, ...paths) {
  return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", from, merged, "--", ...paths], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
}

export function ordinaryTest(file) {
  return /^tests\/.*\.test\.tsx?$/.test(file) && !/\.oracle(?:\.obsidian)?\.test\.tsx?$/.test(file);
}

export function scope(files) {
  const code = files.filter((file) => !/^(?:README|AGENTS|docs\/.+|\.agents\/skills\/.+)\.md$/.test(file));
  if (!code.length) return "docs";
  if (code.every(ordinaryTest)) return "unit";
  if (code.every((file) => file.startsWith("tests/") || file.startsWith("scripts/oracles/") || file === "vitest.config.mts"))
    return "oracles";
  return "full";
}

const bindingInputs = [
  ".github/workflows/check.yml",
  ".gitmodules",
  "upstream/codex",
  ".node-version",
  "package.json",
  "package-lock.json",
  "scripts/app-server",
  "scripts/version.mjs",
  "src/app-server/compatibility.json",
  "src/generated/app-server",
];

export function needsBindings(files) {
  return files.some((file) => bindingInputs.some((path) => file === path || file.startsWith(path + "/")));
}

export function needsReplay(paths) {
  return paths.some((path) => !ordinaryTest(path));
}

if (import.meta.main) {
  const [base = "HEAD^1", merged = "HEAD", contract] = process.argv.slice(2);
  const files = changed(base, merged);
  const selection = scope(files);
  const outputs = [`scope=${selection}`];
  if (needsBindings(files)) outputs.push("bindings=true");
  if (selection !== "full") outputs.push("skip_smoke=true");
  if (contract && needsReplay(changed(contract, merged, "tests", "scripts", "vitest.config.mts"))) outputs.push(`tree=${contract}`);
  for (const output of outputs) console.log(output);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs.join("\n") + "\n");
}
