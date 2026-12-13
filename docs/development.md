# Development

## Work locally

Use [.node-version](../.node-version) and `npm ci` for project tools. Prose and investigation need no CLI. See [package scripts](../package.json) for focused checks. Edit numbered files in `src/styles/` in cascade order and regenerate with `npm run build`.

## Implement the behavior

Trace the caller to the owner. Keep feature-specific decisions with the feature. Put reusable execution and UI helpers in `src/shared/`. Colocate host adapters with their consumers. In Chat, group host projections by area and display transformations by consumer. Keep composition and session lifetime with their owners.

Name modules for their responsibilities. Prefer functions and factories. Classes suit mutable resources, external class APIs and errors.

For an Obsidian Community review finding, reproduce the reported check locally where possible. Before merging, run [Review branch](https://docs.obsidian.md/community-directory/manage-entry#fix-a-failed-review) on the proposed commit and verify the finding is gone.

### UI changes

Apply [interaction principles](design.md#interaction-principles). Trace placement, accessible naming, keyboard use, narrow layouts, visibility and final input or selection. Failure copy should explain the outcome and next available action.

### Tests

Derive the expected result from the user workflow or the caller’s contract. Check protocol semantics against the supported producer. Exercise the production path and assert the result. For example, clear a thread, advance past the input deadline, and verify that no answer was sent. Counting timers cannot establish that outcome.

Name the outcome the test protects. Cross the actual wait or state capture when timing matters. Use a test double only when exercising an external effect, failure or timing boundary directly is impractical.

Files in the same project and environment can share modules. PRs run a separate shuffled pass with one worker per project to expose order dependencies. Restore DOM overrides and dispose fixture-owned resources.

Exercise development scripts with representative inputs. For each new or changed lint diagnostic, try both a violation and a similar valid example. The diagnostic alone should explain the problem, its impact and the correction.

### Stateful behavior and oracles

Use an ordinary test for a fixed outcome. Use a model when it can predict how changing a history affects the result or which outcomes are equally valid. Start from a workflow, protocol or earlier fix. Predict the result and how a nearby history changes it independently of the implementation. Identify any extra assumptions the test makes.

Compare that prediction with the model and what the driver observes through the public API. The [archive model](../tests/archive-conversation.model.ts) expects each message once and in order. The [driver](../tests/archive-conversation.oracle.obsidian.test.ts) must read the saved note and preserve repetitions to detect a duplicated exchange. Calibrate the checker with a plausible wrong result. After `npm run fix`, check the examples and scope in the [law catalog](oracle-laws.md).

For a new or changed [guarantee](../AGENTS.md#oracle-changes), explain the expected result of a representative history and how it changes. In the same PR, commit the model and driver before the first product change. Keep ordinary tests and shared helpers in separate commits from oracle files. A matching `.fixture.ts` or `.fixture.tsx` and the catalog can accompany the oracle. Commit oracle helpers, tooling and changes to the [CI selection script](../scripts/ci.mjs) and its tests before implementation. See the [commit checks](../scripts/oracles/changes.mjs) for the exact boundaries.

Declare an oracle owner for each module that defines a state machine and for changed executable TypeScript modules. Choose a law that observes the affected behavior. Use `owns` to direct mutations to a test that can detect a specific defect. A file entry selects the whole file. A `#function` entry follows static references and can pull in other modules.

When [PR coverage](#reproduce-pr-checks) runs, Istanbul checks execution.

- During a non-calibration test, each law must call a function in each module it names directly in `owns`. Importing a module or calling it in an earlier test does not count. For a module with no functions, add a [production mutation](../scripts/oracles/mutants/running-state.json) that the owning law detects.
- For non-generated TypeScript in `src/`, every added or modified line that Istanbul counts as executable must run. An ordinary test can cover a fixed outcome. Exercise the affected path and assert its result.

The call check identifies the module. It cannot tell whether the named `#function` ran or which branches a covered line took. Use an injected defect to check what the law can detect.

### Focused test runs

Run `npm test -- <file>` offline. Use `.obsidian.test.ts(x)` for simulated Obsidian. For a generated failure, use the full replay command printed by the test. Substitute `npm test --` for `vitest run` to use the installed version. For order-dependent failures use `npm run test:order -- --project <unit-or-obsidian> --sequence.seed <reported-seed>` with the project and seed from the failing command.

For native contracts, export `PANEL_CODEX_BINARY` with the absolute path to the executable for the patch in [compatibility.json](../src/app-server/compatibility.json) and run `npm run test:cli`.

## Review and simplify a change

Before handoff, look for responsibilities that the change and related code, tests, fixtures or guidance could remove or consolidate. Implement the simplest design that meets the requirements.

Before patching a reported symptom, trace its cause across affected paths. If their assumptions conflict, reconsider how responsibilities are divided. Choose the scope of the fix from that analysis. For code, account for failure and concurrency, and check dependency guarantees before adding coordination.

Support findings with a reachable contract violation, a concrete maintenance cost or measured impact at the expected workload. Identify the affected caller or reader and label suggestions and open questions separately. If a simpler design would break required behavior, explain in the review when and how it fails. State necessary guarantees in the provider’s contract and rules in the instructions readers use.

### Investigate duplication

After structural changes, run `npm run review:duplication`. Review pairs marked `isNew: true` in `reports/duplication/jscpd-report.json` and inspect their callers. Share a rule with one owner. Preserve independent expectations and readable test sequences.

### Evaluate what the tests protect

For each case, identify the defect its failure would reveal. If a valid refactor would fail an assertion, replace it with a check on the result or remove it. Compare the input history and the outcome with existing cases and oracle laws. Retire a duplicate or a test double when the remaining tests catch the same regression. Keep cases that expose a distinct failure, such as a stale reply arriving after a thread switch.

For a regression fix or a change to an [adopted guarantee](../AGENTS.md#oracle-changes), show the new expectation failing on the old product and passing on the updated one. When changing a model, driver or test double, try a plausible defect in the production path. Verify that the intended assertion catches it. A timeout or unrelated exception leaves that question open.

Use `npm run review:mutation` to investigate changes since `origin/main`. To check a particular oracle owner, run `npm run review:oracle-gaps -- src/path/to/owned.ts` from a clean checkout. Omit the paths for all owned sources. Read the gap count even on success. Add a test for a missed regression. For an equivalent or permitted change, record the mutation key and why the result is valid.

For Linux coverage, set `PANEL_CODEX_BINARY` to the supported native executable and run `npm run test:coverage` with the desktop smoke prerequisites below. The command combines Istanbul coverage from Vitest, native CLI contracts and the pinned Obsidian desktop smoke, including restart. For a fast local Vitest measurement, use `npm run test:coverage:unit`. `reports/coverage-lines.json` lists uncovered Panel source lines using the Vitest executable-line denominator. The command prints the report path. Vitest alone writes `coverage/coverage-final.json`.

## Validate a change

| Change | Run |
| --- | --- |
| Source, tests, dependencies, executable config | `npm run fix`, inspect diff, then `npm run check` |
| Prose | `npm run check:docs`, verify instructions against implementation, applicable review |
| Compatibility declarations, dependency pins or baseline logic | Also run `npm run api:baseline` and read `reports/api-baseline.json` |
| Versions, runtime floor, compatibility history or release checks | Also `npm run release:check` with release tags available |
| Rewritten history | Compare the final tree with the validated tree. Reuse passing tree-only checks for identical content. Rerun checks affected by content differences or changed history inputs, including the [final commit range](#prepare-the-pull-request) and [oracle commit boundaries](#stateful-behavior-and-oracles). |
| Release | All code and metadata checks above, then [Release](release.md) |

### Reproduce PR checks

[Check](../.github/workflows/check.yml) validates commit order, formatting, documentation, the law catalog, API compatibility metadata and release metadata on every PR. [Selection](../scripts/ci.mjs) compares the merged tree with the PR base. Use the first row that covers every changed file.

| Changed files | Additional PR checks |
| --- | --- |
| README, AGENTS or Markdown under `docs/` or `.agents/skills/` | None |
| Above plus ordinary `tests/**/*.test.ts(x)` | Full `npm run check`, including the oracles and skip guard |
| Above plus other files under `tests/`, `scripts/oracles/` or `vitest.config.mts` | Full check with PR coverage and parallel [production mutations](../scripts/oracles/mutants/) |
| Any other change, including product code, CSS, dependencies or workflows | Same plus all native CLI and Obsidian smoke tests |

[Native CLI](../.github/workflows/native-cli.yml) checks startup and shutdown on Linux, macOS and Windows. Linux also exercises app-server contracts. [Obsidian](../.github/workflows/desktop-smoke.yml) loads the built plugin in a temporary vault and checks connection, editor and window behavior, and settings persistence across restart.

PRs split `npm run check` into static checks and build (`npm run validate`) and a complete four-worker Vitest run. The shuffled pass runs in parallel. Production mutations are divided among four runners. Each runs the unmodified owner tests twice before applying its assigned mutations.

CI selects jobs before starting their runners. The required `npm run check` status checks that selection against the merged tree and requires every selected job to pass. Changes to [binding inputs](../scripts/ci.mjs) also trigger source pin verification and binding regeneration.

Run `node scripts/oracles/changes.mjs <base> <head>` to check commit order and identify the revision before implementation. CI merges that revision with the base to preserve new expectations. It reruns the oracles on the merged product with the earlier inputs only when helpers or tooling differ under `tests/`, `scripts/` or in `vitest.config.mts`. Ordinary test entries do not trigger replay. Oracles and setup must import shared helpers separately. Commit those helpers before implementation.

Use `node scripts/ci.mjs <base> <merged> [<earlier-tree>]` to see the selection. To reproduce PR coverage on POSIX, run `CI=1 PANEL_ORACLE_BASE=<base-sha> npm test -- --maxWorkers=4 --no-sequence.shuffle` with the full base commit SHA. Use `npm run review:oracle-gaps -- --controls` for all mutations or append the shard number and count, such as `2/4`.

### Validate in Obsidian

Use deterministic tests for reproducible defects. For material desktop, DOM or vault behavior, validate the interaction in Obsidian. Confirm the CLI targets the intended vault. Run `npm run build`, install the built assets in that vault and enable the plugin. Set `PLUGIN_DIR` to the absolute path of the plugin directory the vault actually loads, accounting for any custom config directory. Run from the checkout root:

```sh
sh scripts/smoke/check-artifacts.sh "$PLUGIN_DIR" &&
  obsidian plugin:reload id=codex-panel
```

Open the affected surface with `obsidian command id=codex-panel:open-panel` or `obsidian command id=codex-panel:open-threads-view`. Model interactions need an authenticated CLI on the host. Inspect the affected surface:

```sh
obsidian plugin id=codex-panel
obsidian dev:errors
obsidian dev:dom selector=.codex-panel total
obsidian dev:css selector=.codex-panel
obsidian dev:screenshot path="${TMPDIR:-/tmp}/codex-panel.png"
```

Inspect component selectors, visible state and DOM metrics before input, after input and after rendering settles. Compare with data state. Remove probes and recheck errors.

To reproduce desktop smoke on Linux with Docker, gh, curl and jq, export PANEL_CODEX_BINARY as above and run `bash scripts/smoke/desktop.sh`. Inspect the failed run's app log and screenshot when available.

## Update API compatibility

### Obsidian

Keep the obsidian types current independently of manifest.minAppVersion. Guard newer APIs with requireApiVersion(). Manually review dynamic, type-only, unannotated and runtime-dependent uses.

### Codex App-Server

Support a CLI minor series and verify bindings at an exact patch. Install the target patch, review affected generation arguments and capabilities in `src/app-server/compatibility.json`, then run `bash scripts/app-server/update.sh X.Y.Z` from the checkout root. It updates metadata, stages the official gitlink, regenerates bindings and verifies the result. To inspect the pinned source, run `git submodule update --init --depth 1 upstream/codex`.

Check affected adapters, callers and runtime behavior against the supported producer. Adjust behavior and tests, then [validate the change](#validate-a-change). After editing scripts/app-server/normalize-types.mjs, regenerate with `npm run generate:app-server-types`.

Record the tested CLI version, compatibility changes and verification gaps in the update PR.

The [scheduled update](../.github/workflows/codex-cli-update.yml) proposes newer CLI series. Retry acquisition or generation on main. If the branch was pushed but PR creation failed, inspect it and open its PR manually or remove it before retrying. For credentials see [automated PR authentication](release.md#automated-pr-authentication).

## Prepare the pull request

Prefer Jujutsu. Review the commits from the base in order. Group them by concern and fold corrections into the relevant change. Mark breaking changes explicitly. Check the final range with `npm run commitlint -- --from <base> --to <head> --verbose`. Describe the final diff's purpose, behavior, checks and limitations. Match recent PR language and verify before publication.
