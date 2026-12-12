import { expect, it } from "vitest";
import { needsBindings, needsReplay, scope } from "./ci.mjs";

const unit = "tests/view.obsidian.test.tsx";
const helper = "tests/view.fixture.ts";
const driver = "tests/view.oracle.obsidian.test.tsx";

it("keeps checks for the most demanding change in a mixed PR", () => {
  expect(scope(["README.md", "docs/oracle-laws.md"])).toBe("docs");
  expect(scope([unit, "AGENTS.md"])).toBe("unit");
  for (const input of [driver, "tests/view.model.ts", helper, "scripts/oracles/gaps.mjs", "vitest.config.mts"])
    expect(scope([unit, input])).toBe("oracles");
  for (const path of ["src/view.tsx", "package-lock.json", "scripts/ci.mjs", "other.md"]) expect(scope([unit, driver, path])).toBe("full");
});

it("replays changed helpers and tooling even when ordinary tests also changed", () => {
  expect(needsReplay([])).toBe(false);
  expect(needsReplay([unit, "tests/other.test.ts"])).toBe(false);
  for (const path of [helper, driver, "tests/support/restore-vitest.ts", "scripts/run.mjs", "vitest.config.mts"])
    expect(needsReplay([unit, path])).toBe(true);
});

it("regenerates bindings for changes to their inputs or output", () => {
  expect(needsBindings(["src/app-server/connection/client.ts", "scripts/app-server.test.mjs"])).toBe(false);
  for (const file of ["upstream/codex", "scripts/app-server/source-pin.sh", "src/generated/app-server/types.ts", "package-lock.json"])
    expect(needsBindings([unit, file])).toBe(true);
});
