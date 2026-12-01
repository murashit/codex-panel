import { expect, it } from "vitest";
import { diagnosticProbeError } from "../../../src/domain/runtime/diagnostics";

it("keeps diagnostic failures readable on one line and marks truncated messages", () => {
  expect(diagnosticProbeError(new Error("a\n b\t c"), 1).message).toBe("a b c");
  const limit = "x".repeat(160);
  expect(diagnosticProbeError(limit, 1).message).toBe(limit);
  expect(diagnosticProbeError(`${limit}y`, 1).message).toBe(`${"x".repeat(157)}...`);
});
