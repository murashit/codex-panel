import { readFile, writeFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { compareVersions, parseVersion } from "../version.mjs";
import { readAppServerGenerationPolicy } from "./compatibility.mjs";

const [command, argument] = process.argv.slice(2);
const { testedCliVersion } = await readAppServerGenerationPolicy(process.cwd());
if (command === "select" && !argument) {
  const current = parseVersion(testedCliVersion);
  let latest = null;
  for (const tag of (await text(process.stdin)).split(/\r?\n/)) {
    const version = parseVersion(/^rust-v(.+)$/.exec(tag)?.[1]);
    if (version && (!latest || compareVersions(version, latest) > 0)) latest = version;
  }
  if (!latest) throw new Error("No stable Codex CLI release found");
  if (compareVersions(latest.slice(0, 2), current.slice(0, 2)) > 0) console.log(latest.join("."));
} else if (command === "update" && argument && parseVersion(argument)) {
  const file = "src/app-server/compatibility.json";
  const compatibility = await readFile(file, "utf8");
  const readme = await readFile("README.md", "utf8");
  const { readmeVersions } = await import("./readme-versions.mjs");
  const label = readmeVersions(readme).get(file);
  if (label?.value !== testedCliVersion) throw new Error("README tested CLI version differs from the recorded version");
  const oldValue = `"testedCliVersion": "${testedCliVersion}"`;
  if (compatibility.split(oldValue).length !== 2) throw new Error("Compatibility version is missing or ambiguous");
  await writeFile(file, compatibility.replace(oldValue, `"testedCliVersion": "${argument}"`));
  await writeFile("README.md", readme.slice(0, label.position.start.offset) + argument + readme.slice(label.position.end.offset));
} else {
  throw new Error("Usage: node scripts/app-server/update-candidate.mjs select < STABLE_TAGS | update X.Y.Z");
}
