import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseVersion } from "../version.mjs";

const compatibilityRelativePath = "src/app-server/compatibility.json";

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0] !== "--tested-cli-version") {
    console.error("Usage: node scripts/app-server/compatibility.mjs --tested-cli-version");
    process.exit(1);
  }

  try {
    const policy = await readAppServerGenerationPolicy(process.cwd());
    console.log(policy.testedCliVersion);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

export async function readAppServerGenerationPolicy(cwd) {
  const compatibilityPath = path.join(cwd, compatibilityRelativePath);
  const compatibility = JSON.parse(await readFile(compatibilityPath, "utf8"));
  const testedCliVersion = compatibility.codexAppServer?.testedCliVersion;
  const generationArguments = compatibility.codexAppServer?.typeGeneration?.arguments;

  if (!parseVersion(testedCliVersion)) {
    throw new Error(`${compatibilityRelativePath} must declare codexAppServer.testedCliVersion as X.Y.Z.`);
  }
  if (!isAppServerGenerationCommand(generationArguments)) {
    throw new Error(`${compatibilityRelativePath} must configure app-server generate-ts --experimental.`);
  }

  return { generationArguments, testedCliVersion };
}

export function isAppServerGenerationCommand(args) {
  const expected = ["app-server", "generate-ts", "--experimental"];
  return Array.isArray(args) && args.length === expected.length && expected.every((arg, index) => args[index] === arg);
}
