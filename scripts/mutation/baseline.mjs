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
  return report;
}

function validLocation(location, endOptional = false) {
  const positions = endOptional && !location?.end ? [location?.start] : [location?.start, location?.end];
  return positions.every(
    (position) => Number.isInteger(position?.line) && position.line > 0 && Number.isInteger(position?.column) && position.column >= 0,
  );
}

function readBaseline(metadataContent, checkpointContent, requireProgress = false) {
  const metadata = JSON.parse(metadataContent);
  const report = readCheckpoint(checkpointContent);
  if (requireProgress && !Object.values(report.files).some((file) => file.mutants.some((mutant) => mutant.status !== "Pending")))
    throw new Error("No recorded mutant results");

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
import io, json, stat, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    names = ['baseline.json', 'stryker-incremental.json']
    if sorted(z.namelist()) != sorted(names): raise ValueError('Unexpected archive entries')
    for name in names:
        entry = z.getinfo(name)
        if entry.file_size > 100 * 1024 * 1024 or stat.S_ISLNK(entry.external_attr >> 16): raise ValueError('Unsafe archive entry')
    print(json.dumps({name: z.read(name).decode('utf-8') for name in names}))
`,
    ],
    { input: archive, maxBuffer: 220 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error("Invalid baseline archive");
  return JSON.parse(result.stdout);
}

async function* checkpoints() {
  // Repository artifacts are newest first, including reruns of older runs.
  for (let page = 1; ; page++) {
    const { artifacts } = await api(`actions/artifacts?per_page=100&page=${page}`);
    for (const artifact of artifacts) {
      if (!artifact.expired && /^mutation-baseline-\d+-\d+$/.test(artifact.name)) yield artifact;
    }
    if (artifacts.length < 100) break;
  }
}

function trustedRun(run, current) {
  return (
    run.workflow_id === current.workflow_id &&
    run.head_branch === "main" &&
    run.head_repository?.full_name === process.env.GITHUB_REPOSITORY &&
    ["schedule", "workflow_dispatch"].includes(run.event)
  );
}

async function readArtifact(artifact, run, requireProgress = false) {
  if (artifact.size_in_bytes > 100 * 1024 * 1024) throw new Error("Oversized baseline archive");
  const files = readArchive(await api(`actions/artifacts/${artifact.id}/zip`));
  const content = files["stryker-incremental.json"];
  const metadata = readBaseline(files["baseline.json"], content, requireProgress);
  if (
    metadata.commit !== run.head_sha ||
    String(metadata.runId) !== String(run.id) ||
    artifact.name !== `mutation-baseline-${run.id}-${metadata.runAttempt}`
  )
    throw new Error("Invalid baseline provenance");
  metadata.artifactId = artifact.id;
  return { metadata, content };
}

async function restoreBaseline(cwd = process.cwd()) {
  rmSync(resolve(cwd, directory), { recursive: true, force: true });
  if (!process.env.GITHUB_TOKEN) throw new Error("Baseline restore requires GITHUB_TOKEN");
  const current = await api(`actions/runs/${process.env.GITHUB_RUN_ID}`);
  for await (const artifact of checkpoints()) {
    try {
      const run = await api(`actions/runs/${artifact.workflow_run.id}`);
      if (run.id === current.id || run.status !== "completed" || !trustedRun(run, current)) continue;
      const { metadata, content } = await readArtifact(artifact, run);
      mkdirSync(resolve(cwd, directory), { recursive: true });
      writeFileSync(resolve(cwd, directory, "baseline.json"), JSON.stringify(metadata));
      writeFileSync(resolve(cwd, checkpoint), content);
      console.log(`Restored baseline artifact ${artifact.id} from run ${run.id} (${metadata.completed ? "complete" : "incomplete"})`);
      return;
    } catch (error) {
      console.log(`Skipped baseline artifact ${artifact.id}: ${error.message}`);
    }
  }
  console.log("No valid trusted baseline found; next mutation run will be cold.");
}

async function pruneCheckpoints() {
  const env = process.env;
  if (env.GITHUB_REPOSITORY !== "murashit/codex-panel" || env.GITHUB_REF !== "refs/heads/main" || !/^\d+$/.test(env.CHECKPOINT_ID ?? ""))
    throw new Error("Expected a trusted main upload");
  const current = await api(`actions/runs/${env.GITHUB_RUN_ID}`);
  if (
    !trustedRun(current, current) ||
    current.path !== ".github/workflows/mutation.yml" ||
    current.head_sha !== env.GITHUB_SHA ||
    String(current.id) !== env.GITHUB_RUN_ID ||
    String(current.run_attempt) !== env.GITHUB_RUN_ATTEMPT ||
    current.status !== "in_progress"
  )
    throw new Error("Unexpected cleanup run");

  // Finish discovery before deleting: a failed page or run lookup leaves the inventory intact.
  const generations = [];
  for await (const artifact of checkpoints()) {
    const source = artifact.workflow_run;
    if (
      !Number.isSafeInteger(source?.id) ||
      !Number.isSafeInteger(artifact.id) ||
      source.head_branch !== "main" ||
      String(source.repository_id) !== env.GITHUB_REPOSITORY_ID ||
      source.head_repository_id !== source.repository_id
    )
      continue;
    const run = source.id === current.id ? current : await api(`actions/runs/${source.id}`);
    const attempt = Number(artifact.name.split("-").at(-1));
    if (
      !trustedRun(run, current) ||
      run.path !== current.path ||
      run.id !== source.id ||
      run.head_sha !== source.head_sha ||
      artifact.name !== `mutation-baseline-${run.id}-${attempt}` ||
      !(attempt >= 1 && attempt <= run.run_attempt)
    )
      continue;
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
      if (ref?.prefix !== "refs/heads/" || ref.name !== "main") continue;
    }
    if (run.id !== current.id && run.status !== "completed") throw new Error("Concurrent Mutation run");
    if (run.id === current.id && attempt !== current.run_attempt) continue;
    generations.push({ artifact, run });
  }
  const [latest, backup, ...older] = generations;
  if (String(latest?.artifact.id) !== env.CHECKPOINT_ID || latest.run.id !== current.id)
    throw new Error("Current upload is not the newest checkpoint");
  if (!backup) return;
  // Timestamps must establish strict age, including across pagination boundaries.
  for (let i = 1; i < generations.length; i++) {
    if (!(Date.parse(generations[i].artifact.created_at) < Date.parse(generations[i - 1].artifact.created_at)))
      throw new Error("Ambiguous checkpoint order");
  }
  for (const { artifact, run } of [latest, backup]) await readArtifact(artifact, run, true);
  // Artifacts have immutable IDs; main Mutation runs are serialized through this job.
  // Stop if either retained artifact disappeared or expired since verification.
  for (const { artifact } of older) {
    for (const keeper of [latest, backup]) {
      const live = await api(`actions/artifacts/${keeper.artifact.id}`);
      if (live.id !== keeper.artifact.id || live.expired !== false) throw new Error("Checkpoint changed during cleanup");
    }
    await api(`actions/artifacts/${artifact.id}`, "DELETE");
    console.log(`Deleted older checkpoint ${artifact.id}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    await restoreBaseline();
  } else if (args.length === 1 && args[0] === "--prune") {
    await pruneCheckpoints();
  } else {
    console.error("Usage: node scripts/mutation/baseline.mjs [--prune]");
    process.exitCode = 1;
  }
}
