import { writeFileSync } from "node:fs";
import { inspect } from "node:util";
import { test, vi } from "vitest";

const laws = [];
let file;

function reviewCases({ id, histories, label, calibrations }) {
  const enumerated = Array.isArray(histories) ? histories : histories.enumerated;
  const fixed = histories.fixed ?? [];
  const indices = new Set();
  for (const { history } of calibrations ?? []) {
    if (enumerated && Number.isInteger(history?.enumerated)) {
      if (history.enumerated < 0 || history.enumerated >= enumerated.length) throw new Error(`Unknown calibration index in ${id}`);
      indices.add(history.enumerated);
    }
    if (enumerated && label && typeof history?.enumerated === "string") {
      const index = enumerated.findIndex((item) => label(item) === history.enumerated);
      if (index >= 0) indices.add(index);
    }
    if (history?.fixed !== undefined) {
      const index = fixed.findIndex((item) => item.name === history.fixed);
      if (index < 0) throw new Error(`Unknown fixed calibration history in ${id}: ${history.fixed}`);
      indices.add(index);
    }
  }
  if (!indices.size && (enumerated ?? fixed).length) indices.add(0);
  return [...indices].map((index) =>
    enumerated ? { name: label?.(enumerated[index]) ?? `Case ${index + 1}`, history: enumerated[index] } : fixed[index],
  );
}

// A model may use a default or rest parameter for observations.
// Reading the unavailable trace must never yield a fabricated prediction.
const unavailable = Symbol("observation-dependent");
function unavailableObservation() {
  throw unavailable;
}
const trace = new Proxy([], {
  get: unavailableObservation,
  has: unavailableObservation,
  ownKeys: unavailableObservation,
  getOwnPropertyDescriptor: unavailableObservation,
});
const format = (value) =>
  inspect(value, {
    depth: null,
    sorted: true,
    compact: true,
    breakLength: 100,
    maxArrayLength: null,
    maxStringLength: null,
    customInspect: false,
  });

function predictExample({ name, history }, { resolve, model }) {
  const plan = resolve ? resolve(history) : history;
  let expected;
  try {
    expected = model(plan, trace);
  } catch (error) {
    if (error !== unavailable) throw error;
    return { name, history: format(history), expected: "Depends on the observed trace.", checkpoints: [] };
  }
  const checkpoints =
    Array.isArray(expected) && expected.every((step) => typeof step?.checkpoint === "string")
      ? expected.map((step) => step.checkpoint)
      : [];
  return {
    name,
    history: format(history),
    expected: format(expected),
    checkpoints,
  };
}

vi.mock("@tanstack/oracles", async (original) => ({
  ...(await original()),
  oracleProperty(options) {
    const { id, law, calibrations = [] } = options;
    const examples = reviewCases(options).map((item) => predictExample(item, options));
    laws.push({ id, law, file, examples, calibrations: calibrations.map((c) => c.name) });
  },
}));

// Import each declaration in the same worker and keep its source path for the catalog.
const suites = import.meta.glob("/tests/**/*.oracle{,.obsidian}.test.{ts,tsx}");
for (const path of Object.keys(suites).sort()) {
  file = path.slice(1);
  const before = laws.length;
  await suites[path]();
  if (laws.length === before) throw new Error(`No law registered in ${file}`);
}

if (!laws.length) throw new Error("No laws found");
writeFileSync(process.env.PANEL_CATALOG, JSON.stringify(laws));
test.skip("collect law declarations", () => {});
