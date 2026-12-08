// The module references in TypeScript sources, read with the installed TypeScript parser, for
// scripts/check_web_boundaries.py and scripts/move_modules.py. Reads {path: text} as JSON on stdin; writes
// {path: [[line, kind, specifier]]} as JSON, where specifier is null when the reference is not a string literal (the
// checker fails closed on it).
//
// Kinds: `static` (import, export ... from, import x = require), `dynamic` (import()), `type` (typeof import()),
// `require` (require()), `url` (new URL(..., import.meta.url), how Vite bundles a worker or an asset), `mock`
// (vi.mock("x") and the other Vitest calls that name a module), `glob` (import.meta.glob, never a literal file).
//
// With --spans, each file maps to {refs: [[line, kind, specifier, start, end]], strings: [[start, end, text]]}: start
// and end bound the specifier's literal, quotes included, in UTF-16 offsets. `strings` lists every string literal and
// template piece, and only for a file with a reference whose module is not a literal.
import ts from "typescript";

const SPANS = process.argv.includes("--spans");
const VITEST_MODULE_CALLS = new Set([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importActual",
  "importMock",
]);

function literal(node) {
  return node &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : null;
}

function isImportMeta(node, name) {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    node.name.text === name
  );
}

function isVitestModuleCall(node) {
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "vi" &&
    VITEST_MODULE_CALLS.has(callee.name.text) &&
    node.arguments.length > 0 &&
    // vi.mock(import("x")) names its module through the import() call, which is listed on its own.
    !(
      ts.isCallExpression(node.arguments[0]) &&
      node.arguments[0].expression.kind === ts.SyntaxKind.ImportKeyword
    )
  );
}

function references(path, text) {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  const found = [];
  const strings = [];
  const add = (node, type, at = node) => {
    const start = (at ?? node).getStart(file);
    const entry = [
      file.getLineAndCharacterOfPosition(start).line + 1,
      type,
      literal(at),
    ];
    if (SPANS) entry.push(start, (at ?? node).getEnd());
    found.push(entry);
  };
  const visit = (node) => {
    if (
      SPANS &&
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node))
    )
      strings.push([node.getStart(file), node.getEnd(), node.text]);
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier
    )
      add(node, "static", node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      add(node, "static", node.moduleReference.expression);
    else if (ts.isImportTypeNode(node))
      add(
        node,
        "type",
        ts.isLiteralTypeNode(node.argument)
          ? node.argument.literal
          : node.argument
      );
    else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
        add(node, "dynamic", node.arguments[0] ?? node);
      else if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === "require"
      )
        add(node, "require", node.arguments[0] ?? node);
      else if (isImportMeta(node.expression, "glob")) add(node, "glob", node);
      else if (isVitestModuleCall(node)) add(node, "mock", node.arguments[0]);
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "URL" &&
      node.arguments?.length === 2 &&
      isImportMeta(node.arguments[1], "url")
    )
      add(node, "url", node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (!SPANS) return found;
  const opaque = found.some((entry) => entry[2] === null);
  return { refs: found, strings: opaque ? strings : [] };
}

let input = "";
for await (const chunk of process.stdin) input += chunk;
const out = {};
for (const [path, text] of Object.entries(JSON.parse(input)))
  out[path] = references(path, text);
process.stdout.write(JSON.stringify(out));
