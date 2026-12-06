import ts from "typescript";

export function verifyModel(file, project) {
  const { checker, resolveModule, source } = project;
  const model = file.replace(/\.oracle(?:\.obsidian)?\.test\.tsx?$/, ".model.ts");
  const suite = source(file);
  const imports = new Map();
  const declarations = new Map();
  const registered = [];
  function bind(node) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      resolveModule(file, node.moduleSpecifier.text) === model
    ) {
      const clause = node.importClause;
      if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings) || clause.name)
        throw new Error(`Use named model imports in ${file}`);
      for (const item of clause.namedBindings.elements)
        if (!clause.isTypeOnly && !item.isTypeOnly) imports.set(item.name.text, symbolOf(item.name));
    }
    if (ts.isCallExpression(node) && node.expression.getText(suite) === "oracleProperty") {
      const options = node.arguments[0];
      if (
        !options ||
        !ts.isObjectLiteralExpression(options) ||
        options.properties.some((p) => !p.name || ts.isComputedPropertyName(p.name))
      )
        throw new Error(`Use explicit oracle options so the checked model and owners cannot be overridden in ${file}`);
      const fields = new Map(options.properties.map((p) => [p.name.text, p]));
      if (fields.size !== options.properties.length) throw new Error(`Duplicate oracle option in ${file}`);
      const property = fields.get("model");
      const owns = fields.get("owns")?.initializer;
      const id = fields.get("id")?.initializer;
      if (!id || !ts.isStringLiteral(id) || declarations.has(id.text)) throw new Error(`Expected a unique literal oracle ID in ${file}`);
      if (!owns || !ts.isArrayLiteralExpression(owns) || !owns.elements.length || !owns.elements.every(ts.isStringLiteral))
        throw new Error(`Missing literal source owners for ${id.text} in ${file}`);
      declarations.set(
        id.text,
        owns.elements.map((element) => element.text.split("#")[0]),
      );
      registered.push(property?.initializer);
    }
    ts.forEachChild(node, bind);
  }
  bind(suite);
  function symbolOf(node) {
    const symbol = ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }
  const answers = new Set();
  for (const node of registered) {
    const answer = node && ts.isIdentifier(node) && symbolOf(node);
    if (!answer || imports.get(node.text) !== answer) throw new Error(`Use an independent model from ${model} in ${file}`);
    answers.add(answer);
  }
  if (!answers.size) throw new Error(`No independent model in ${file}`);
  for (const path of project.closure([file], (path) => path.startsWith("tests/") && path !== model)) {
    function rejectSharedAnswer(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
      if (ts.isIdentifier(node) && answers.has(symbolOf(node)) && !registered.includes(node))
        throw new Error(`The driver/check cannot use its own reference model: ${file} via ${path}`);
      ts.forEachChild(node, rejectSharedAnswer);
    }
    rejectSharedAnswer(source(path));
  }
  const visited = new Set();
  function check(path) {
    if (visited.has(path)) return;
    visited.add(path);
    const module = source(path);
    function walk(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        const spec = node.moduleSpecifier?.text;
        if (spec && !node.importClause?.isTypeOnly && !node.isTypeOnly) {
          if (spec.startsWith(".")) {
            const target = resolveModule(path, spec);
            if (!target?.startsWith("tests/")) throw new Error(`Forbidden model dependency ${spec} in ${path}`);
            check(target);
          } else if (!["fast-check", "node:util"].includes(spec)) throw new Error(`Forbidden model dependency ${spec} in ${path}`);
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
