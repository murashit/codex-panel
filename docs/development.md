# Development

## Work locally

Use [.node-version](../.node-version) and `npm ci` for project tools. Prose and investigation need no CLI. See [package scripts](../package.json) for focused checks. Edit numbered files in `src/styles/` in cascade order and regenerate with `npm run build`.

## Implement the behavior

Trace the caller to the owner. Keep feature rules local, shared pure rules in `src/domain/`, reusable execution and UI support in `src/shared/`. Group by responsibility. Translate protocol at adapters. Runtime and workspace coordinate across features. Colocate host adapters (.obsidian, .dom, .measure) with their consumers. In Chat, application contracts expose values and actions to UI. Group host projections by area and display transformations by consumer. Keep composition and session lifetime with their owners.

Name modules for their responsibilities. Prefer functions and factories. Classes suit mutable resources, external class APIs and errors. Fix lint diagnostics at source. Justify necessary suppressions locally. Trigger each new or changed lint diagnostic and check that its message alone explains what it flags, why it matters and how to fix it.

For an Obsidian Community review finding, reproduce the reported check locally where possible. Before merging, run [Review branch](https://docs.obsidian.md/community-directory/manage-entry#fix-a-failed-review) on the proposed commit and verify the finding is gone.

### UI changes

Apply [interaction principles](design.md#interaction-principles). Trace placement, accessible naming, keyboard use, narrow layouts, visibility and final input or selection. Failure copy should explain the outcome and next available action.

### Tests

Identify the action, the result a user or caller relies on, and what would go wrong if that result changed. Exercise the production path and assert that result. A correct implementation of the same contract must pass. For example, clear a thread, advance past the input deadline, and verify that no answer was sent. Counting timers cannot establish that outcome.

Cross the actual wait or state capture when timing matters. Double an external effect, failure or timing boundary only when exercising it directly is impractical, and explain what the test covers. Check protocol semantics against the supported producer. Exercise development scripts with representative inputs and source policies through their enforcing lint checks.

Workers share modules. Restore DOM overrides and dispose fixture-owned resources.

### Stateful behavior and oracles

Use a dedicated commit when adding or retiring an oracle, or changing which histories or outcomes it accepts. This applies to test-only PRs too. Keep the model, driver, calibrations and generated catalog update together. A sibling fixture with the same filename stem can accompany them (for example, `updates.fixture.ts` with `updates.model.ts`). Put shared helper edits and ordinary test changes in separate commits. Explain the expected verdict for a representative history and, for an existing oracle, how that verdict changes. For a stateful product change, place the oracle commit before the implementation. Export the law definition, including its histories, model, checker and calibrations, as a typed object in a sibling `*.model.ts`. Drive the public API from a `*.oracle.test.ts[x]` or `*.oracle.obsidian.test.ts[x]` file. Register the contract with `oracleProperty`, declare its production files in `owns`, and calibrate the checker against a plausible wrong trace.

Use the [law catalog](oracle-laws.md) to review guarantees alongside model predictions. Refresh it with `npm run docs:laws` or `npm run fix` and commit the updated Markdown. `npm run check:laws` (included in `npm run check`) verifies that the published catalog matches the declarations and model predictions.

PR checks run the authored production regressions with `npm run review:oracle-gaps -- --controls`. Each must reach its owning law and fail the comparison. For broader mutation evidence, run `npm run review:oracle-gaps -- src/path/to/owned.ts` from a clean checkout. Omit the paths to check all owned sources. The report starts with a baseline, tests mutated production through its owning oracles, and prints the report location. Read the reported gap count even when the command exits successfully. Classify surviving changes individually against the user promise. Record the key and supporting evidence for a type-only change or an explicitly permitted outcome. An unexpected exception or timeout is insufficient evidence of a law violation.

Run the focused test while implementing. Use the seed and path printed on failure to replay a history. A full run checks direct ownership of changed executable modules against the merge base with origin/main when available. The checker can exempt type-only edits with unchanged runtime output; existing reachability and state-machine requirements still apply.

PR validation checks each commit that touches an oracle declaration or model, including deletions. It accepts only declarations, models, their matching sibling fixtures and `docs/oracle-laws.md` in that commit, and checks ordering against product changes. Reviewers check that edits within the permitted files serve the same guarantee. CI reruns the oracles against the merged product when the pre-implementation test or tooling files differ.

### Focused test runs

Run `npm test -- <file>` offline. Use .obsidian.test.ts(x) for simulated Obsidian. For native contracts, set PANEL_CODEX_BINARY to the absolute path of the patch in [compatibility.json](../src/app-server/compatibility.json) and run `npm run test:cli`.

## Review and simplify a change

Before handoff, look for responsibilities that the change and related code, tests, fixtures or guidance could remove or consolidate. Implement the simplest design that meets the requirements.

Before patching a reported symptom, trace its cause across affected paths. If their assumptions conflict, reconsider how responsibilities are divided. Choose the scope of the fix from that analysis. For code, account for failure and concurrency, and check dependency guarantees before adding coordination.

Support findings with a reachable contract violation, a concrete maintenance cost or measured impact at the expected workload. Identify the affected caller or reader and label suggestions and open questions separately. If a simpler design would break required behavior, explain in the review when and how it fails. State necessary guarantees in the provider’s contract and rules in the instructions readers use.

### Investigate duplication

After structural changes, run `npm run review:duplication`. Review pairs marked `isNew: true` in `reports/duplication/jscpd-report.json` and inspect their callers. Share a rule with one owner. Preserve independent expectations and readable test sequences.

### Evaluate what the tests protect

For each case, identify the defect its failure would reveal. If a valid refactor would fail an assertion, replace it with a check on the result or remove it. Compare the input history and the outcome with existing cases and oracle laws. Retire a duplicate or a test double when the remaining tests catch the same regression. Keep cases that expose a distinct failure, such as a stale reply arriving after a thread switch.

For a regression fix, show that the same expectation fails on the affected revision and passes with the fix. Use `npm run review:mutation` to investigate surviving and uncovered mutations. Add coverage when a mutation exposes a missing behavioral guarantee. Simplify equivalent branches where appropriate. There is no score target.

For Linux coverage, set `PANEL_CODEX_BINARY` to the supported native executable and run `npm run test:coverage` with the desktop smoke prerequisites below. The command combines Vitest, native CLI contracts and the pinned Obsidian desktop smoke, including restart. For a fast local Vitest measurement, use `npm run test:coverage:unit`. `reports/coverage-lines.json` lists uncovered Panel source lines using the Vitest executable-line denominator. The command prints the report path. Vitest alone writes `coverage/coverage-final.json`.

## Validate a change

| Change | Run |
| --- | --- |
| Source, tests, dependencies, executable config | `npm run fix`, inspect diff, then `npm run check` |
| Prose | `npm run check:docs`, verify instructions against implementation, applicable review |
| Compatibility declarations, dependency pins or baseline logic | Also run `npm run api:baseline` and read `reports/api-baseline.json` |
| Versions, runtime floor, compatibility history or release checks | Also `npm run release:check` with release tags available |
| Rewritten history | Compare the final tree with the validated tree. Reuse passing tree-only checks for identical content. Rerun checks affected by content differences or changed history inputs, including the [final commit range](#prepare-the-pull-request) and applicable [oracle commit boundaries and ordering](#stateful-behavior-and-oracles). |
| Release | All code and metadata checks above, then [Release](release.md) |

See [Check](../.github/workflows/check.yml) for binding verification triggers. Replay an order-dependent failure with `npm run test:order -- --sequence.seed <reported-seed>`. On POSIX use `CI=1 npm run check` to reproduce the full CI check mode.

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

Keep the obsidian types current independently of manifest.minAppVersion. Guard newer APIs with requireApiVersion(). Manually review dynamic, type-only, unannotated and runtime-dependent uses. On a floor increase, record the previous released version and minimum in versions.json.

### Codex App-Server

Support a CLI minor series and verify bindings at an exact patch. Install the target patch, review affected generation arguments and capabilities in `src/app-server/compatibility.json`, then run `bash scripts/app-server/update.sh X.Y.Z` from the checkout root. It updates metadata, stages the official gitlink, regenerates bindings and verifies the result. To inspect the pinned source, run `git submodule update --init --depth 1 upstream/codex`.

Check affected adapters, callers and runtime behavior against the supported producer. Adjust behavior and tests, then [validate the change](#validate-a-change). After editing scripts/app-server/normalize-types.mjs, regenerate with `npm run generate:app-server-types`.

Record the tested CLI version, compatibility changes and verification gaps in the update PR.

The [scheduled update](../.github/workflows/codex-cli-update.yml) proposes newer CLI series. Retry acquisition or generation on main. If the branch was pushed but PR creation failed, inspect it and open its PR manually or remove it before retrying. For credentials see [automated PR authentication](release.md#automated-pr-authentication).

## Prepare the pull request

Prefer Jujutsu. Group commits by concern and fold in corrections. Use Conventional Commits, marking breaking changes. Check the final range with `npm run commitlint -- --from <base> --to <head> --verbose`. Describe the final diff's purpose, behavior, checks and limitations. Match recent PR language and verify before publication.
