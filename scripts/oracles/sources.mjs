import { globSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { transformSync } from "esbuild";
import ts from "typescript";

export function authoredControls() {
  return globSync("scripts/oracles/mutants/*.json").flatMap((path) => JSON.parse(readFileSync(path, "utf8")));
}

export const repoPath = (path) => relative(".", resolve(path)).split(sep).join("/");
export const parseSource = (file) => ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
export function oracleProject(oracleFiles) {
  const { config, error } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, process.cwd());
  const resolution = ts.createModuleResolutionCache(
    process.cwd(),
    ts.sys.useCaseSensitiveFileNames ? (s) => s : (s) => s.toLowerCase(),
    options,
  );
  function resolveModule(file, spec) {
    const target = ts.resolveModuleName(spec, resolve(file), options, ts.sys, resolution).resolvedModule;
    return target && !target.isExternalLibraryImport ? repoPath(target.resolvedFileName) : undefined;
  }
  const parsed = new Map();
  function source(file) {
    if (!parsed.has(file)) parsed.set(file, parseSource(file));
    return parsed.get(file);
  }
  const dependencies = new Map();
  function imports(file) {
    if (dependencies.has(file)) return dependencies.get(file);
    const deps = new Set();
    function scan(node) {
      let specifier;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && !node.importClause?.isTypeOnly && !node.isTypeOnly)
        specifier = node.moduleSpecifier;
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) specifier = node.arguments[0];
      if (specifier && ts.isStringLiteral(specifier)) {
        const target = resolveModule(file, specifier.text);
        if (target) deps.add(target);
      }
      ts.forEachChild(node, scan);
    }
    scan(source(file));
    dependencies.set(file, deps);
    return deps;
  }
  function closure(roots, include) {
    const reached = new Set(roots);
    for (const file of reached) {
      for (const target of imports(file)) {
        if (include(target)) reached.add(target);
      }
    }
    return reached;
  }
  const tests = closure(oracleFiles, (file) => file.startsWith("tests/"));
  const program = ts.createProgram([...tests], { ...options, noLib: true, types: [], noResolve: true });
  return {
    source: (file) => program.getSourceFile(resolve(file)) ?? source(file),
    resolveModule,
    closure,
    checker: program.getTypeChecker(),
  };
}

function definesMachine(module) {
  function find(node) {
    if (
      ts.isCallExpression(node) &&
      (ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.text) === "createMachine"
    )
      return true;
    return ts.forEachChild(node, find);
  }
  return find(module);
}

export function verifySources(declarations, changed, setupFiles, project) {
  const unsupported = globSync("src/**/*.{js,jsx,mjs,cjs,mts,cts}", { exclude: ["**/*.d.{mts,cts}"] });
  if (unsupported.length) throw new Error(`Unclassified production source: ${unsupported.join(", ")}`);
  const sources = globSync("src/**/*.{ts,tsx}")
    .map(repoPath)
    .filter((path) => !path.startsWith("src/generated/app-server/"))
    .sort();
  const modules = new Map(sources.map((file) => [file, project.source(file)]));
  const closure = (roots) => project.closure(roots, (file) => modules.has(file) || file.startsWith("tests/"));
  const owners = new Set();
  for (const [file, laws] of declarations) {
    const imported = closure([file]);
    for (const [id, paths] of laws) {
      for (const path of paths) {
        if (!modules.has(path) || !imported.has(path)) throw new Error(`${id} claims ${path}, which ${file} does not import`);
        owners.add(path);
      }
    }
  }
  for (const [file, module] of modules)
    if (!owners.has(file) && definesMachine(module)) throw new Error(`Missing independent law for state machine in ${file}`);
  const reachable = closure(owners);
  for (const file of sources) {
    if (owners.has(file) || (reachable.has(file) && !changed.has(file)) || modules.get(file).isDeclarationFile || isTypeOnly(file))
      continue;
    throw new Error(`Missing independent oracle for ${file}. Declare it in the law that exercises it.`);
  }
  return { owners, inputs: closure([...declarations.keys(), ...setupFiles]) };
}

function isTypeOnly(file) {
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
      verbatimModuleSyntax: true,
      jsx: ts.JsxEmit.Preserve,
    },
  });
  return outputText.replace(/export\s*\{\s*\}\s*;?/g, "").trim() === "";
}

function removedProseOnly(file, before, after) {
  if (before.length <= after.length) return false;
  const source = ts.createSourceFile(file, before, ts.ScriptTarget.Latest);
  const lines = before.split("\n");
  const removed = new Set();
  function visit(node) {
    const ranges = [...(ts.getLeadingCommentRanges(before, node.pos) ?? []), ...(ts.getTrailingCommentRanges(before, node.pos) ?? [])];
    for (const { pos, end } of ranges) {
      const comment = before.slice(pos, end);
      if (/[@#\n]|^\/\/[!/]/.test(comment)) continue;
      const { line } = source.getLineAndCharacterOfPosition(pos);
      const text = lines[line].trim();
      if (text === comment || text === `{${comment}}`) removed.add(line);
    }
    node.getChildren(source).forEach(visit);
  }
  visit(source);
  return lines.filter((_, i) => !removed.has(i)).join("\n") === after;
}

export function sameRuntimeSource(file, before, after, allowTypeChanges) {
  const prose = removedProseOnly(file, before, after);
  if (!prose && !allowTypeChanges) return false;
  const { config, error } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  if (error || config.extends) return false;
  const emit = (source) => {
    const { outputText, diagnostics } = ts.transpileModule(source, {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        verbatimModuleSyntax: true,
        jsx: prose ? ts.JsxEmit.ReactJSX : ts.JsxEmit.Preserve,
        removeComments: prose,
      },
    });
    return diagnostics.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error) ? null : outputText;
  };
  const previous = emit(before);
  if (previous === null || previous !== emit(after)) return false;
  const bundle = (source) =>
    transformSync(source, {
      loader: file.endsWith(".tsx") ? "tsx" : "ts",
      target: "es2022",
      jsx: "automatic",
      jsxImportSource: "preact",
      minifyWhitespace: prose,
      tsconfigRaw: config,
      logLevel: "silent",
    }).code;
  return bundle(before) === bundle(after);
}
