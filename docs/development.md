# Development

Use the Node version in `.node-version` with npm 11.18 or later, and run `npm ci`.

## Validate a change

Apply each row that matches the change.

| Change | What to verify |
| --- | --- |
| Source, tests, dependencies or executable configuration | Run `npm run fix`, inspect the diff, then run `npm run check`. For a regression or a changed guarantee, show the intended assertion failing before the fix and passing afterwards. |
| Guidance | Run `npm run check:docs` and try the instructions against current behavior. |
| Lint rule | Try a violation and a similar valid input. Can the reader tell what breaks and how to fix it? |
| UI or vault behavior | [Check in Obsidian](#validate-in-obsidian), including keyboard access, accessible names, narrow layouts and final focus or selection where applicable. |
| Compatibility or dependency pins | Run `npm run api:baseline` and inspect `reports/api-baseline.json`. |
| Version, runtime floor, compatibility history or release logic | Run `npm run release:check` with release tags available. |

For a Community review finding, reproduce it locally where possible. Verify the proposed commit with [Review branch](https://docs.obsidian.md/community-directory/manage-entry#fix-a-failed-review) before merging.

### Retire the Defuddle override

`/web` uses the browser’s `DOMParser` and `defuddle/full`. Panel skips the LinkeDOM parser that `defuddle/node` uses for HTML strings, but `npm audit --omit=dev` still checks its locked dependencies. The temporary `defuddle > linkedom > htmlparser2` override avoids vulnerable versions of `domutils` without changing the plugin bundle.

After a Defuddle or LinkeDOM update, try removing the override and run `npm install`. Keep it removed once `npm ls domutils --omit=dev` shows only patched versions and `npm audit --omit=dev`, `npm test -- web-context.obsidian plugin-runtime.integration.obsidian` and `npm run build` pass.

## Review and simplify a change

Trace the affected caller through failure and concurrent updates. Support findings with a reachable failure, a concrete maintenance cost or a measurement at the expected workload.

After structural changes, inspect callers of new pairs from `npm run review:duplication`. Consolidate shared decisions while keeping test expectations independent.

Keep a test when it detects a distinct defect and survives valid refactors. For example, clear a thread, advance past its input deadline and check that no answer was sent. Counting timers cannot establish that outcome.

### Stateful behavior and oracles

Use a model when history changes the prediction or several outcomes are valid. Derive expectations from the workflow or protocol. Compare the [examples and limits](oracle-laws.md) with your prediction.

Assign ownership to a law that can detect a fault in the affected behavior. Module coverage cannot prove a particular branch ran. When changing a model, driver or double, inject a plausible fault and verify which assertion catches it.

## Investigate a failing check

| Symptom | Next step |
| --- | --- |
| Generated case fails | Replay the printed command with `npm test --` in place of `vitest run`. |
| Test fails only in a group | Run `npm run test:order -- --project <project> --sequence.seed <seed>` with the failing project and seed. Check for shared module state, DOM overrides and undisposed fixtures. |
| Coverage differs from CI | Reproduce the failing step on the proposed merge with the same base SHA, check scope and environment. |
| A mutation survives | From a clean checkout, run `npm run review:oracle-gaps -- --source src/path/to/owned.ts`. Read the gap count even on success. Cover missed regressions or record the mutation key and why the outcome is valid. |

## Validate in Obsidian

On Linux with Docker, authenticated gh, curl and jq, run `npm run test:desktop`. The first run downloads Obsidian and the [tested CLI patch](../src/app-server/compatibility.json). Set `PANEL_CODEX_BINARY` to reuse a native executable. The runner caches the Docker image and stores downloads under `$XDG_CACHE_HOME/codex-panel` (default `~/.cache/codex-panel`). Tests run offline with a loopback model fixture and a disposable vault.

```sh
npm run test:desktop -- composer
npm run test:desktop -- popout -t multiline
npm run test:desktop -- --sequence.shuffle --sequence.seed=11
PANEL_OBSIDIAN=minimum npm run test:desktop
```

Each run starts one Obsidian instance. Only the settings test restarts it. Pass several file filters to share startup costs, for example `npm run test:desktop -- composer navigation`. Vitest prints results directly. For failures, inspect the log and screenshots in `reports/desktop/` or the failed CI job’s diagnostic artifact.

Add a case in [desktop tests](../scripts/smoke/desktop/) with the [fixtures](../scripts/smoke/desktop/fixtures.mjs). Use `desktop` for settings and restart, `panel` for a connected panel or `conversation` for a thread with a reply. Use the [driver](../scripts/smoke/desktop-driver.mjs) for real input and [UI checks](../scripts/smoke/desktop-ui.mjs) for intermediate and final states. Run the case alone and shuffled.

Run `npm run test:cli` for CLI checks or `npm run test:coverage` for combined coverage. Both use the same cached CLI as the desktop tests. Automatic installation requires Bash. Interpret host hits against the executable lines measured by Vitest.

For a live check, confirm the Obsidian CLI targets the intended vault. Run `npm run build`, install and enable Panel there, and set `PLUGIN_DIR` to the absolute directory Obsidian loads. Verify the installed files before reloading from the checkout root.

```sh
sh scripts/smoke/check-artifacts.sh "$PLUGIN_DIR" &&
  obsidian plugin:reload id=codex-panel
```

Compare visible state and DOM metrics with the data before input, after input and once rendering settles. Remove probes and recheck `obsidian dev:errors`. Model interactions need host authentication.

## Update compatibility

### Obsidian

Update Obsidian types independently of the runtime floor. Guard newer APIs with `requireApiVersion()`. Review dynamic, type-only, unannotated and runtime-dependent uses manually.

### Codex App-Server

1. Install the target CLI patch and run `bash scripts/app-server/update.sh X.Y.Z`.
2. Check the staged gitlink, generated changes, adapters and callers against the pinned producer. Report the tested version, compatibility changes and verification gaps.
3. Weigh new opportunities for existing workflows against maintenance cost. Report worthwhile proposals separately or state that none qualify. Implement only on request.

If acquisition or generation fails, retry on main. If the update pushed a branch without opening a PR, inspect it and open the PR or remove the branch before retrying.

## Prepare the pull request

Prefer Jujutsu. Group commits by concern and fold corrections into their owner. After rewriting, compare trees and repeat checks whose inputs changed. Run `npm run commitlint -- --from <base> --to <head> --verbose` on the final range.

Match recent PR language. Explain the behavior change, breaking changes, verification and remaining gaps.
