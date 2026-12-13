import { readFile } from "node:fs/promises";
import path from "node:path";
import { isAppServerGenerationCommand } from "./app-server/compatibility.mjs";
import { readmeVersions } from "./app-server/readme-versions.mjs";
import { writeReport } from "./report.mjs";
import { compareVersions, parseVersion } from "./version.mjs";

const obsidianCodeMirrorPeers = ["@codemirror/state", "@codemirror/view"];

if (process.argv.slice(2).some((arg) => arg !== "--json")) {
  console.error("Usage: node scripts/api-baseline.mjs [--json]");
  process.exit(1);
}

const report = await createApiBaselineReport();
if (process.argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
else {
  for (const failure of report.failures) console.error(failure);
  await writeReport("reports/api-baseline.json", report);
}
if (report.failures.length) process.exitCode = 1;

function minorKey(version) {
  return version ? version.slice(0, 2).join(".") : null;
}

async function createApiBaselineReport() {
  const failures = [];
  const fail = (message) => {
    failures.push(message);
  };
  const inputs = await readBaselineInputs(process.cwd());
  const readmeBaselines = readmeVersions(inputs.readme);

  const codexReadmeVersion = readmeBaselines.get("src/app-server/compatibility.json")?.value ?? null;
  const codexRecordedVersion = inputs.appServerCompatibilityJson.codexAppServer?.testedCliVersion ?? null;
  const codexReadmeSemver = parseVersion(codexReadmeVersion);
  const codexRecordedSemver = parseVersion(codexRecordedVersion);

  const obsidianMinVersion = inputs.manifestJson.minAppVersion;
  const obsidianReadmeMinVersion = readmeBaselines.get("manifest.json")?.value ?? null;
  const minimumTypes = inputs.packageLockJson.packages?.["node_modules/obsidian-min"];
  const minimumTypesSemver = parseVersion(minimumTypes?.version);
  const obsidianSpec = inputs.packageJson.devDependencies?.obsidian ?? null;
  const obsidianLockPackage = inputs.packageLockJson.packages?.["node_modules/obsidian"];
  const obsidianLockVersion = obsidianLockPackage?.version ?? null;
  const obsidianPeerDependencies = obsidianLockPackage?.peerDependencies ?? {};
  const obsidianSpecSemver = parseVersion(typeof obsidianSpec === "string" ? obsidianSpec.replace(/^\^/, "") : null);
  const obsidianLockSemver = parseVersion(obsidianLockVersion);
  const obsidianMinSemver = parseVersion(obsidianMinVersion);

  const generationArguments = inputs.appServerCompatibilityJson.codexAppServer?.typeGeneration?.arguments ?? null;
  const appServerGenerationArgumentsSupported = isAppServerGenerationCommand(generationArguments);
  const initializeCapabilities = inputs.appServerCompatibilityJson.codexAppServer?.initialize?.capabilities ?? {};
  const initializeExperimentalApi = initializeCapabilities.experimentalApi === true;
  const initializeRequestAttestationDisabled = initializeCapabilities.requestAttestation === false;

  if (!codexReadmeSemver) {
    fail("README.md must link the tested CLI version to src/app-server/compatibility.json.");
  }
  if (!codexRecordedSemver) {
    fail("src/app-server/compatibility.json must declare codexAppServer.testedCliVersion as X.Y.Z.");
  }
  if (codexReadmeVersion && codexRecordedVersion && codexReadmeVersion !== codexRecordedVersion) {
    fail(`README Codex CLI ${codexReadmeVersion} does not match recorded tested CLI ${codexRecordedVersion}.`);
  }
  if (!appServerGenerationArgumentsSupported) fail("Expected app-server generate-ts --experimental with output managed by the generator.");
  if (!initializeExperimentalApi) {
    fail("src/app-server/compatibility.json must declare codexAppServer.initialize.capabilities.experimentalApi: true.");
  }
  if (!initializeRequestAttestationDisabled) {
    fail("src/app-server/compatibility.json must declare codexAppServer.initialize.capabilities.requestAttestation: false.");
  }

  if (!obsidianMinSemver) fail("manifest.json minAppVersion must be X.Y.Z.");
  if (!parseVersion(obsidianReadmeMinVersion)) {
    fail("README.md must link the minimum Obsidian version to manifest.json.");
  } else if (obsidianReadmeMinVersion !== obsidianMinVersion) {
    fail(`README Obsidian baseline ${displayValue(obsidianReadmeMinVersion)} does not match manifest ${obsidianMinVersion}.`);
  }
  if (minimumTypes?.name !== "obsidian" || !minimumTypesSemver) {
    fail("The minimum API check needs Obsidian types. Lock obsidian-min to an obsidian release at or below manifest.minAppVersion.");
  } else if (obsidianMinSemver && compareVersions(minimumTypesSemver, obsidianMinSemver) > 0) {
    fail(
      `obsidian-min ${minimumTypes.version} can expose APIs missing in Obsidian ${obsidianMinVersion}. Lock obsidian-min to a release at or below ${obsidianMinVersion}.`,
    );
  }
  if (!obsidianSpecSemver) fail("package.json devDependency obsidian must include an X.Y.Z version.");
  if (!obsidianLockSemver) fail("package-lock.json must lock node_modules/obsidian to X.Y.Z.");
  if (packageRangeKind(obsidianSpec) !== "compatible") {
    fail(`package.json devDependency obsidian should use a caret range, got ${displayValue(obsidianSpec)}.`);
  }
  for (const dependency of obsidianCodeMirrorPeers) {
    const packageSpec = inputs.packageJson.devDependencies?.[dependency] ?? null;
    const peerSpec = obsidianPeerDependencies[dependency] ?? null;
    if (!peerSpec) {
      fail(`locked obsidian must declare the ${dependency} peer dependency; review the root CodeMirror pin.`);
    } else if (packageSpec !== peerSpec) {
      fail(`package.json devDependency ${dependency} ${displayValue(packageSpec)} must match locked obsidian peer ${peerSpec}.`);
    }
  }

  return {
    codex: {
      policy: "compatibility is managed by minor; generated bindings are proven against an exact CLI patch",
      recordedTestedCliVersion: codexRecordedVersion,
      readmeTestedCliVersion: codexReadmeVersion,
      readmeTestedMinor: minorKey(codexReadmeSemver),
      readmeMatchesRecordedVersion: codexReadmeVersion && codexRecordedVersion ? codexReadmeVersion === codexRecordedVersion : false,
      generationArguments,
      appServerGenerationArgumentsSupported,
      initializeExperimentalApi,
      initializeRequestAttestationDisabled,
    },
    obsidian: {
      policy: "manifest declares the runtime floor; obsidian npm tracks the latest compile-time API types independently",
      minAppVersion: obsidianMinVersion,
      minimumTypesVersion: minimumTypes?.version ?? null,
      minAppVersionMinor: minorKey(obsidianMinSemver),
      readmeMinAppVersion: obsidianReadmeMinVersion,
      packageDependency: obsidianSpec,
      packageDependencyRange: packageRangeKind(obsidianSpec),
      lockedPackageVersion: obsidianLockVersion,
      codeMirrorPeers: Object.fromEntries(
        obsidianCodeMirrorPeers.map((dependency) => [
          dependency,
          {
            packageDependency: inputs.packageJson.devDependencies?.[dependency] ?? null,
            obsidianPeerDependency: obsidianPeerDependencies[dependency] ?? null,
          },
        ]),
      ),
    },
    failures,
  };
}

function packageRangeKind(spec) {
  if (typeof spec !== "string") return "other";
  if (spec.startsWith("~")) return "patch";
  if (parseVersion(spec)) return "exact";
  if (spec.startsWith("^")) return "compatible";
  return "other";
}

function displayValue(value) {
  return value ?? "(missing)";
}

async function readBaselineInputs(cwd) {
  const [packageJson, packageLockJson, manifestJson, readme, appServerCompatibilityJson] = await Promise.all([
    readJson(cwd, "package.json"),
    readJson(cwd, "package-lock.json"),
    readJson(cwd, "manifest.json"),
    readFile(path.join(cwd, "README.md"), "utf8"),
    readJson(cwd, "src/app-server/compatibility.json"),
  ]);

  return {
    appServerCompatibilityJson,
    manifestJson,
    packageJson,
    packageLockJson,
    readme,
  };
}

async function readJson(cwd, file) {
  return JSON.parse(await readFile(path.join(cwd, file), "utf8"));
}
