import { glob, readFile } from "node:fs/promises";
import path from "node:path";
import { readStyleFiles } from "./build.mjs";

const root = process.cwd();
if (process.argv.length > 2) {
  console.error("Usage: node scripts/styles/check-usage.mjs");
  process.exit(1);
}

const cssFiles = await readStyleFiles();
const sourceFiles = await Array.fromAsync(glob("src/**/*.{ts,tsx}", { exclude: ["src/generated/**"] }));
const testFiles = await Array.fromAsync(glob("tests/**/*.{ts,tsx}"));

const cssTexts = await readTexts(cssFiles);
for (const source of cssTexts) source.text = stripCssComments(source.text);
const cssClasses = collectLocations(cssTexts, /(?<!\\)\.(codex-panel[\w-]*)/g);
const cssCustomProperties = collectLocations(cssTexts, /(--codex-panel-[\w-]+)\s*:/g);
const referencedCssCustomProperties = collectReferencedCssCustomProperties(cssTexts);
const sourceTexts = await readTexts(sourceFiles);
const testTexts = await readTexts(testFiles);
const sourceText = sourceTexts.map((item) => item.text).join("\n");
const sourceIdentifiers = new Set(sourceText.match(/[\w-]+/g));
const dynamicPrefixes = collectDynamicClassPrefixes(sourceText);

const testOnlyCandidates = [];
const candidates = [];
const unusedCustomProperties = [];

for (const [className, locations] of cssClasses) {
  if (sourceIdentifiers.has(className)) continue;

  const testMatches = locationsInTexts(testTexts, className);
  if (testMatches.length > 0) {
    testOnlyCandidates.push({ className, locations, testMatches });
    continue;
  }

  candidates.push({ className, locations });
}

for (const [propertyName, locations] of cssCustomProperties) {
  if (referencedCssCustomProperties.has(propertyName) || sourceIdentifiers.has(propertyName)) continue;
  unusedCustomProperties.push({ propertyName, locations });
}

if (candidates.length + testOnlyCandidates.length + unusedCustomProperties.length + dynamicPrefixes.length > 0) {
  printCandidates({ testOnlyCandidates, candidates, unusedCustomProperties, dynamicPrefixes });
  process.exit(1);
}

function collectLocations(texts, pattern) {
  const result = new Map();
  for (const { file, text } of texts) {
    for (const [index, line] of text.split("\n").entries()) {
      for (const [, name] of line.matchAll(pattern)) {
        const locations = result.get(name) ?? [];
        locations.push(`${relative(file)}:${index + 1}`);
        result.set(name, locations);
      }
    }
  }
  return new Map([...result].sort(([left], [right]) => left.localeCompare(right)));
}

function collectReferencedCssCustomProperties(texts) {
  const result = new Set();
  for (const { text } of texts) {
    for (const match of text.matchAll(/var\(\s*(--codex-panel-[\w-]+)/g)) {
      result.add(match[1]);
    }
  }
  return result;
}

function stripCssComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""));
}

function collectDynamicClassPrefixes(text) {
  const prefixes = new Set();
  const templatePrefixPattern = /codex-panel(?:-[a-z0-9]+)*__[a-z0-9-]+--\$\{/g;
  for (const match of text.matchAll(templatePrefixPattern)) {
    prefixes.add(match[0].slice(0, -"${".length));
  }
  return [...prefixes].sort((left, right) => left.localeCompare(right));
}

async function readTexts(files) {
  const result = [];
  for (const file of files) {
    result.push({ file, text: await readFile(file, "utf8") });
  }
  return result;
}

function locationsInTexts(texts, needle) {
  const locations = [];
  const escapedNeedle = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(^|[^\\w-])${escapedNeedle}(?![\\w-])`);
  for (const { file, text } of texts) {
    const match = pattern.exec(text);
    if (!match) continue;
    const offset = match.index + match[1].length;
    const line = text.slice(0, offset).split("\n").length;
    locations.push(`${relative(file)}:${line}`);
  }
  return locations;
}

function printCandidates({ testOnlyCandidates, candidates, unusedCustomProperties, dynamicPrefixes }) {
  console.error("CSS usage check failed.");
  if (dynamicPrefixes.length > 0) {
    console.error("");
    console.error("Dynamic CSS class prefixes are not allowed:");
    for (const prefix of dynamicPrefixes) {
      console.error(`  ${prefix}`);
    }
  }

  if (testOnlyCandidates.length > 0) {
    console.error("");
    console.error("Test-only unused CSS class candidates:");
    for (const item of testOnlyCandidates) {
      console.error(`  ${item.className}`);
      console.error(`    css: ${item.locations.join(", ")}`);
      console.error(`    tests: ${item.testMatches.join(", ")}`);
    }
  }

  if (candidates.length > 0) {
    console.error("");
    console.error("Unused CSS class candidates:");
    for (const item of candidates) {
      console.error(`  ${item.className}`);
      console.error(`    css: ${item.locations.join(", ")}`);
    }
  }

  if (unusedCustomProperties.length > 0) {
    console.error("");
    console.error("Unused CSS custom property candidates:");
    for (const item of unusedCustomProperties) {
      console.error(`  ${item.propertyName}`);
      console.error(`    css: ${item.locations.join(", ")}`);
    }
  }
}

function relative(file) {
  return path.relative(root, file);
}
