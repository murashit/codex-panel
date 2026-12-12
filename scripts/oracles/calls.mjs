import { beforeEach } from "vitest";

function calls() {
  const entries = Object.entries(globalThis.__VITEST_COVERAGE__ ?? {});
  return new Map(entries.map(([file, counters]) => [file, Object.values(counters.f).reduce((sum, count) => sum + count, 0)]));
}

beforeEach(({ task, onTestFinished }) => {
  if (!task.file.name.includes(".oracle.") || task.name.startsWith("calibration: ")) return;
  const before = calls();
  onTestFinished(() => {
    task.meta.called = [...calls()].filter(([file, count]) => count > (before.get(file) ?? 0)).map(([file]) => file);
  });
});
