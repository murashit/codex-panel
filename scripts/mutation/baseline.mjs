import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import config from "../../stryker.config.mjs";

const checkpoint = config.incrementalFile;
const directory = dirname(checkpoint);
const hash = (content) => createHash("sha256").update(content).digest("hex");

function readCheckpoint(content) {
  const report = JSON.parse(content);
  if (
    report.schemaVersion !== "1.0" ||
    !report.files ||
    typeof report.files !== "object" ||
    Array.isArray(report.files) ||
    !report.testFiles ||
    typeof report.testFiles !== "object" ||
    Array.isArray(report.testFiles)
  ) {
    throw new Error("Unsupported incremental report");
  }
  for (const [name, file] of Object.entries(report.files)) {
    if (!name.startsWith("src/") || name.split(/[\\/]/).includes("..") || typeof file.source !== "string" || !Array.isArray(file.mutants)) {
      throw new Error("Invalid incremental source file");
    }
    for (const mutant of file.mutants) {
      if (
        typeof mutant.id !== "string" ||
        !["Killed", "Survived", "NoCoverage", "CompileError", "RuntimeError", "Timeout", "Ignored", "Pending"].includes(mutant.status) ||
        !validLocation(mutant.location)
      )
        throw new Error("Invalid incremental mutant");
    }
  }
  for (const [name, file] of Object.entries(report.testFiles)) {
    if (
      !name.startsWith("tests/") ||
      name.split(/[\\/]/).includes("..") ||
      typeof file.source !== "string" ||
      !Array.isArray(file.tests) ||
      file.tests.some(
        (test) => typeof test.id !== "string" || typeof test.name !== "string" || (test.location && !validLocation(test.location, true)),
      )
    ) {
      throw new Error("Invalid incremental test file");
    }
  }
  if (!Object.values(report.files).some((file) => file.mutants.some((mutant) => mutant.status !== "Pending")))
    throw new Error("No recorded mutant results");
}

function validLocation(location, endOptional = false) {
  const positions = endOptional && !location?.end ? [location?.start] : [location?.start, location?.end];
  return positions.every(
    (position) => Number.isInteger(position?.line) && position.line > 0 && Number.isInteger(position?.column) && position.column >= 0,
  );
}

function readBaseline(metadataContent, checkpointContent) {
  const metadata = JSON.parse(metadataContent);
  readCheckpoint(checkpointContent);
  if (metadata.schemaVersion !== 1 || metadata.checkpointHash !== hash(checkpointContent)) {
    throw new Error("Baseline metadata or checkpoint hash mismatch");
  }
  return metadata;
}

export function loadBaseline(cwd) {
  try {
    return readBaseline(readFileSync(resolve(cwd, directory, "baseline.json"), "utf8"), readFileSync(resolve(cwd, checkpoint)));
  } catch (error) {
    rmSync(resolve(cwd, checkpoint), { force: true });
    console.log(`Cold mutation run: ${error.message}`);
    return null;
  }
}

export function saveBaseline(cwd, metadata) {
  try {
    const content = readFileSync(resolve(cwd, checkpoint));
    readCheckpoint(content);
    mkdirSync(resolve(cwd, directory), { recursive: true });
    writeFileSync(
      resolve(cwd, directory, "baseline.json"),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          checkpointHash: hash(content),
          commit: metadata.commit,
          runId: metadata.runId,
          runAttempt: metadata.runAttempt,
          completed: metadata.completed,
          status: metadata.status,
        },
        null,
        2,
      )}\n`,
    );
    metadata.checkpointSaved = true;
  } catch (error) {
    metadata.checkpointSaved = false;
    metadata.checkpointError = error.message;
    rmSync(resolve(cwd, directory), { recursive: true, force: true });
  }
}

function api(path, method = "GET") {
  return github(`repos/${process.env.GITHUB_REPOSITORY}/${path}`, { method });
}

async function github(path, { method, body }) {
  const response = await fetch(`https://api.github.com/${path}`, {
    method,
    body,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      ...(body && { "Content-Type": "application/json" }),
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(30000),
    redirect: "manual",
  });
  if (response.status === 302 && method === "GET") {
    const url = new URL(response.headers.get("location"));
    if (url.protocol !== "https:") throw new Error("Non-HTTPS artifact redirect");
    const download = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!download.ok) throw new Error(`Artifact download: HTTP ${download.status}`);
    return Buffer.from(await download.arrayBuffer());
  }
  if (!response.ok) throw new Error(`GitHub API: HTTP ${response.status}`);
  if (method === "DELETE") {
    if (response.status !== 204) throw new Error("Unexpected artifact deletion response");
    return;
  }
  return response.json();
}

// Read only the two expected regular files, never extract archive-controlled paths.
function readArchive(archive) {
  const result = spawnSync(
    "python3",
    [
      "-c",
      `
import io, json, stat, sys, zipfile, zlib
try:
    with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
        names = ['baseline.json', 'stryker-incremental.json']
        if sorted(z.namelist()) != sorted(names): raise ValueError('Unexpected archive entries')
        for name in names:
            entry = z.getinfo(name)
            if entry.file_size > 100 * 1024 * 1024 or stat.S_ISLNK(entry.external_attr >> 16): raise ValueError('Unsafe archive entry')
        print(json.dumps({name: z.read(name).decode('utf-8') for name in names}))
except (ValueError, zipfile.BadZipFile, EOFError, zlib.error):
    sys.exit(2)
`,
    ],
    { input: archive, maxBuffer: 220 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status === 2) return null;
  if (result.status !== 0) throw new Error("Baseline archive reader failed");
  return JSON.parse(result.stdout);
}

async function* checkpoints(current) {
  // Repository artifacts are newest first, including reruns of older runs.
  for (let page = 1; ; page++) {
    const { artifacts } = await api(`actions/artifacts?per_page=100&page=${page}`);
    for (const artifact of artifacts) {
      if (artifact.expired || !/^mutation-baseline-\d+-\d+$/.test(artifact.name)) continue;
      try {
        const run = await checkpointRun(artifact, current);
        if (run) yield { artifact, run };
      } catch (error) {
        console.log(`Skipped baseline artifact ${artifact.id}: ${error.message}`);
      }
    }
    if (artifacts.length < 100) break;
  }
}

function untrustedSource(run) {
  if (run.head_branch !== "main") return "head branch";
  if (run.head_repository?.full_name !== process.env.GITHUB_REPOSITORY) return "head repository";
  if (!["schedule", "workflow_dispatch"].includes(run.event)) return "event";
  return null;
}

// A null result means the retrieved bytes are invalid. Acquisition and reader
// failures throw so that cleanup leaves the unverified artifact in place.
async function readArtifact(artifact, run) {
  if (artifact.size_in_bytes > 100 * 1024 * 1024) throw new Error("Oversized baseline archive");
  const archive = await api(`actions/artifacts/${artifact.id}/zip`);
  if (
    !Buffer.isBuffer(archive) ||
    archive.length !== artifact.size_in_bytes ||
    (artifact.digest && artifact.digest !== `sha256:${hash(archive)}`)
  )
    throw new Error("Incomplete or unexpected download");
  const files = readArchive(archive);
  if (!files) {
    console.log(`Invalid baseline archive ${artifact.id}`);
    return null;
  }
  const content = files["stryker-incremental.json"];
  try {
    const metadata = readBaseline(files["baseline.json"], content);
    if (
      metadata.commit !== run.head_sha ||
      String(metadata.runId) !== String(run.id) ||
      artifact.name !== `mutation-baseline-${run.id}-${metadata.runAttempt}`
    )
      throw new Error("Invalid baseline provenance");
    metadata.artifactId = artifact.id;
    return { metadata, content };
  } catch (error) {
    console.log(`Invalid baseline ${artifact.id}: ${error.message}`);
    return null;
  }
}

async function checkpointRun(artifact, current) {
  const source = artifact.workflow_run;
  if (
    !Number.isSafeInteger(source?.id) ||
    !Number.isSafeInteger(artifact.id) ||
    source.head_branch !== "main" ||
    String(source.repository_id) !== process.env.GITHUB_REPOSITORY_ID ||
    source.head_repository_id !== source.repository_id
  )
    return null;
  const run = source.id === current.id ? current : await api(`actions/runs/${source.id}`);
  const attempt = Number(artifact.name.split("-").at(-1));
  if (
    untrustedSource(run) ||
    run.workflow_id !== current.workflow_id ||
    run.path !== current.path ||
    run.id !== source.id ||
    run.head_sha !== source.head_sha ||
    artifact.name !== `mutation-baseline-${run.id}-${attempt}` ||
    !(attempt >= 1 && attempt <= run.run_attempt)
  )
    return null;
  // REST head_branch is a short name; a manual dispatch can also target a tag named main.
  if (run.id !== current.id && run.event === "workflow_dispatch") {
    const result = await github("graphql", {
      method: "POST",
      body: JSON.stringify({
        query: "query($id: ID!) { node(id: $id) { ... on WorkflowRun { checkSuite { branch { prefix name } } } } }",
        variables: { id: run.node_id },
      }),
    });
    if (result.errors) throw new Error("Could not verify the manual run ref");
    const ref = result.data?.node?.checkSuite?.branch;
    if (ref?.prefix !== "refs/heads/" || ref.name !== "main") return null;
  }
  if (run.id === current.id && process.env.GITHUB_REF !== "refs/heads/main") return null;
  return run;
}

async function selectCheckpoints(prune) {
  const env = process.env;
  if (prune && env.GITHUB_REPOSITORY !== "murashit/codex-panel") throw new Error("Unexpected cleanup repository");
  if (prune && env.GITHUB_REF !== "refs/heads/main") throw new Error("Unexpected cleanup ref");
  if (!prune) rmSync(directory, { recursive: true, force: true });
  const current = await api(`actions/runs/${env.GITHUB_RUN_ID}`);
  if (prune) {
    const untrusted = untrustedSource(current);
    if (untrusted) throw new Error(`Unexpected cleanup run ${untrusted}`);
    if (current.path !== ".github/workflows/mutation.yml") throw new Error("Unexpected cleanup workflow path");
    if (current.head_sha !== env.GITHUB_SHA) throw new Error("Unexpected cleanup commit SHA");
    if (String(current.id) !== env.GITHUB_RUN_ID) throw new Error("Unexpected cleanup run ID");
    if (String(current.run_attempt) !== env.GITHUB_RUN_ATTEMPT) throw new Error("Unexpected cleanup run attempt");
  }

  const keepers = [];
  const obsolete = [];
  let previousTime = Infinity;
  for await (const { artifact, run } of checkpoints(current)) {
    // Earlier attempts have finished and can seed a rerun. Its own upload exists only after the suite.
    if (!prune && artifact.name === `mutation-baseline-${current.id}-${current.run_attempt}`) continue;
    if (run.id !== current.id && run.status !== "completed") {
      if (prune) throw new Error("Concurrent Mutation run");
      continue;
    }
    const time = Date.parse(artifact.created_at);
    if (prune && !(time < previousTime)) throw new Error("Ambiguous checkpoint order");
    previousTime = time;
    let baseline;
    try {
      if (keepers.length < 2) baseline = await readArtifact(artifact, run);
    } catch (error) {
      console.log(`Skipped baseline artifact ${artifact.id}: ${error.message}`);
      continue;
    }
    if (!baseline) {
      obsolete.push(artifact);
      continue;
    }
    if (!prune) {
      mkdirSync(directory, { recursive: true });
      writeFileSync(resolve(directory, "baseline.json"), JSON.stringify(baseline.metadata));
      writeFileSync(checkpoint, baseline.content);
      console.log(
        `Restored baseline artifact ${artifact.id} from run ${run.id} (${baseline.metadata.completed ? "complete" : "incomplete"})`,
      );
      return;
    }
    keepers.push(artifact);
  }
  if (!prune) console.log("No valid trusted baseline found; next mutation run will be cold.");
  if (keepers.length !== 2) return;
  // Finish discovery first; recheck both immutable keeper IDs before each deletion.
  for (const artifact of obsolete) {
    for (const keeper of keepers) {
      const live = await api(`actions/artifacts/${keeper.id}`);
      if (live.id !== keeper.id || live.expired !== false) throw new Error("Checkpoint changed during cleanup");
    }
    await api(`actions/artifacts/${artifact.id}`, "DELETE");
    console.log(`Deleted checkpoint ${artifact.id}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (!args.length || (args.length === 1 && args[0] === "--prune")) {
    await selectCheckpoints(args[0] === "--prune");
  } else {
    console.error("Usage: node scripts/mutation/baseline.mjs [--prune]");
    process.exitCode = 1;
  }
}
