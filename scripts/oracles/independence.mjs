import ts from "typescript";

function fieldsOf(properties, file) {
  const fields = new Map();
  for (const p of properties) {
    if (!p.name || ts.isComputedPropertyName(p.name) || fields.has(p.name.text))
      throw new Error(`Use unique explicit oracle options in ${file}`);
    fields.set(p.name.text, p);
  }
  return fields;
}

export function* lawDefinitions(module) {
  for (const stmt of module.statements) {
    if (!ts.isVariableStatement(stmt) || !stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const { name, initializer } of stmt.declarationList.declarations) {
      let options = initializer;
      while (options && (ts.isAsExpression(options) || ts.isSatisfiesExpression(options) || ts.isParenthesizedExpression(options)))
        options = options.expression;
      if (!options || !ts.isObjectLiteralExpression(options)) continue;
      const keys = new Set(options.properties.map((p) => p.name?.text));
      if (!["law", "histories", "model"].every((key) => keys.has(key))) continue;
      const fields = fieldsOf(options.properties, module.fileName);
      const id = fields.get("id")?.initializer;
      const model = fields.get("model");
      const prediction = ts.isShorthandPropertyAssignment(model) ? model.name : model.initializer;
      if (!ts.isIdentifier(name) || !id || !ts.isStringLiteral(id)) throw new Error(`Expected a literal law ID in ${module.fileName}`);
      if (
        !ts.isMethodDeclaration(model) &&
        !(prediction && (ts.isIdentifier(prediction) || ts.isArrowFunction(prediction) || ts.isFunctionExpression(prediction)))
      )
        throw new Error(`Define the reference model in ${module.fileName}`);
      yield { name, id: id.text, prediction, fields };
    }
  }
}

export function verifyModel(file, project) {
  const { checker, resolveModule, source } = project;
  const model = file.replace(/\.oracle(?:\.obsidian)?\.test\.tsx?$/, ".model.ts");
  const suite = source(file);
  const definitions = new Map();
  const declarations = new Map();
  const protectedSymbols = new Map();
  const allowedReferences = new Set();
  const calibrationDrivers = new Set();
  function symbolOf(node) {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }
  for (const { name, id, prediction, fields } of lawDefinitions(source(model))) {
    const definition = symbolOf(name);
    definitions.set(definition, id);
    protectedSymbols.set(definition, undefined);
    allowedReferences.add(name);
    if (prediction && ts.isIdentifier(prediction)) {
      const answer = symbolOf(prediction);
      if (answer) protectedSymbols.set(answer, answer.valueDeclaration);
      allowedReferences.add(prediction);
    }
    const calibrations = fields.get("calibrations")?.initializer;
    if (calibrations && ts.isArrayLiteralExpression(calibrations)) {
      for (const fault of calibrations.elements) {
        if (!ts.isObjectLiteralExpression(fault)) continue;
        const driver = fault.properties.find((p) => p.name?.text === "driver");
        const fn = driver && (ts.isMethodDeclaration(driver) ? driver : driver.initializer);
        if (fn?.body) calibrationDrivers.add(fn.body);
      }
    }
  }
  function bind(node) {
    if (ts.isCallExpression(node) && node.expression.getText(suite) === "oracleProperty") {
      const options = node.arguments[0];
      if (!options || !ts.isObjectLiteralExpression(options)) throw new Error(`Expected literal oracle options in ${file}`);
      const [spread, ...rest] = options.properties;
      const ref = spread && ts.isSpreadAssignment(spread) && spread.expression;
      const id = ref && ts.isIdentifier(ref) && definitions.get(symbolOf(ref));
      if (!id || declarations.has(id)) throw new Error(`Register an independent definition from ${model} exactly once in ${file}`);
      const fields = fieldsOf(rest, file);
      // The official lint requires the registration to name its checker. Accept
      // only the checker from the same independent definition as the spread.
      const check = fields.get("check")?.initializer;
      if (check) {
        if (!ts.isPropertyAccessExpression(check) || check.name.text !== "check" || symbolOf(check.expression) !== symbolOf(ref))
          throw new Error(`Register the checker from the independent law definition in ${file}`);
        allowedReferences.add(check.expression);
      } else if (fields.has("check")) throw new Error(`Cannot override the law checker in ${file}`);
      for (const name of ["id", "law", "histories", "model", "resolve", "label", "calibrations", "reached", "predict"]) {
        if (fields.has(name)) throw new Error(`Do not override ${name} from the law definition in ${file}`);
      }
      const owns = fields.get("owns")?.initializer;
      if (!owns || !ts.isArrayLiteralExpression(owns) || !owns.elements.length || !owns.elements.every(ts.isStringLiteral))
        throw new Error(`Missing literal source owners for ${id} in ${file}`);
      declarations.set(
        id,
        owns.elements.map((element) => element.text.split("#")[0]),
      );
      allowedReferences.add(ref);
    }
    ts.forEachChild(node, bind);
  }
  bind(suite);
  if (!declarations.size || declarations.size !== definitions.size) throw new Error(`Register every definition from ${model} in ${file}`);
  function rejectSharedAnswer(node) {
    if (allowedReferences.has(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isIdentifier(node)) {
      const symbol = symbolOf(node);
      if (protectedSymbols.has(symbol) && !ts.findAncestor(node, (parent) => parent === protectedSymbols.get(symbol)))
        throw new Error(
          `The driver, checker and calibrations cannot use their own reference model: ${file} via ${node.getSourceFile().fileName}`,
        );
    }
    ts.forEachChild(node, rejectSharedAnswer);
  }
  for (const path of project.closure([file], (path) => path.startsWith("tests/"))) rejectSharedAnswer(source(path));
  const visited = new Set();
  function check(path) {
    if (visited.has(path)) return;
    visited.add(path);
    const module = source(path);
    function walk(node) {
      // A mutant driver runs only during calibration and may load its production fixture.
      if (calibrationDrivers.has(node)) return;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier?.text;
        if (spec && !node.importClause?.isTypeOnly && !node.isTypeOnly) {
          if (spec.startsWith(".")) {
            const target = resolveModule(path, spec);
            if (!target?.startsWith("tests/")) throw new Error(`Forbidden model dependency ${spec} in ${path}`);
            check(target);
          } else if (!["fast-check", "node:util", "@tanstack/oracles"].includes(spec))
            throw new Error(`Forbidden model dependency ${spec} in ${path}`);
        }
      }
      if (
        ts.isImportEqualsDeclaration(node) ||
        (ts.isCallExpression(node) && ["import", "require", "eval", "Function"].includes(node.expression.getText(module)))
      )
        throw new Error(`Dynamic dependency in ${path}`);
      ts.forEachChild(node, walk);
    }
    walk(module);
  }
  check(model);
  return declarations;
}
