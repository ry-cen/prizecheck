// Finds UI label strings in web/src and reports which ones are not in Title Case (issue #891). Report only: it
// changes no source. Parses with the installed TypeScript compiler API.
//
//   node scripts/title_case_labels.mjs                     summary counts
//   node scripts/title_case_labels.mjs --report out.md     the full Markdown report
//   node scripts/title_case_labels.mjs --json out.json     every row, for tooling
//
// Each candidate is classed `convert` (clearly a label and it changes), `ok` (already right) or `ambiguous` (it
// would change, but a person must say whether it is a label or a sentence), with a reason.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------------------------------- title case

const MINOR = new Set(
  "a an the and but or nor for so yet at by in of on to up as per via vs".split(
    " "
  )
);
// Words whose spelling is fixed whatever their position.
const FIXED = new Map([
  ["prizecheck", "PrizeCheck"],
  ["tcgdex", "TCGdex"],
  ["tcgplayer", "TCGplayer"],
  ["ios", "iOS"],
  ["ebay", "eBay"],
]);
const HOLE = "\u0001"; // stands for a template expression
const SHOWN_HOLE = "{…}";
// File names, addresses, "e.g.", "px" and the like keep their spelling.
const VERBATIM = /[./\\@_]\p{L}|^\p{L}\.\p{L}|^#|^(px|ms|mi|kb|mb|vs\.)$/u;

export function titleCase(text) {
  const tokens = text.split(/(\s+)/);
  const words = tokens
    .map((t, i) => (/[\p{L}\u0001]/u.test(t) ? i : -1))
    .filter((i) => i >= 0);
  if (!words.length) return text;
  const first = words[0];
  const last = words[words.length - 1];
  return tokens
    .map((token, i) => {
      if (!words.includes(i)) return token;
      const before = tokens.slice(0, i).join("").trimEnd();
      const starts = i === first || /[:—–·|/([“"]$/.test(before);
      const ends = i === last || /^[\s\S]*[:—–·|)\]]$/.test(token);
      const bare = token.replace(
        /^[^\p{L}\p{N}\u0001]+|[^\p{L}\p{N}\u0001]+$/gu,
        ""
      );
      if (!bare || VERBATIM.test(bare)) return token;
      const opens = /^[([“"]/.test(token);
      const parts = token.split("-");
      return parts
        .map((part) => {
          const core = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
          if (!core || part.startsWith(HOLE)) return part;
          const fixed = FIXED.get(core.toLowerCase());
          if (fixed) return part.replace(core, fixed);
          // Numbers ("1st", "30px") and words with their own capitals ("TCG", "CSVs", "iPhone") stay.
          if (/^\p{N}/u.test(core) || /^.+\p{Lu}/u.test(core)) return part;
          const lower = core.toLowerCase();
          if (
            MINOR.has(lower) &&
            parts.length === 1 &&
            !starts &&
            !ends &&
            !opens
          )
            return part.replace(core, lower);
          return part.replace(core, core[0].toUpperCase() + core.slice(1));
        })
        .join("-");
    })
    .join("");
}

// ------------------------------------------------------------------------------------------------------- scanning

// Elements whose text is a label.
const LABEL_TAGS = new Set(
  "button h1 h2 h3 h4 h5 h6 label legend th option optgroup summary dt caption a Button Chip PickerChip RemoveChip Heading".split(
    " "
  )
);
// Elements whose text is a sentence: never candidates, but remembered for the "reused in both roles" check.
const SENTENCE_TAGS = new Set(["p", "small", "output", "textarea"]);
const INLINE = new Set(["span", "strong", "em", "b", "i", "abbr", "bdi"]);
const LABEL_PROPS =
  /^(label|title|heading|legend|subject|confirm|trigger|caption|[a-z]+(Label|Title|Heading))$/;
const NOT_LABEL_PROPS = /^(aria-labelledby|ariaLabelledby)$/;
// Accessible names with no visible text of their own.
const NAME_PROPS = /^(aria-label|closeLabel|editLabel|tableLabel)$/;
const SENTENCE_PROPS =
  /^(placeholder|note|message|detail|description|intro|hint|help|error|emptyText|emptyMessage|explainer|alt)$/;
const SENTENCE_CALLS =
  /^(showToast|toast|announce|show|setError|setMessage|setNotice|setStatus|Error)$/;
// Constants that hold label text: const STATE_LABELS = { … }, const TABS = [ … ].
const LABEL_HOLDER = /(label|title|heading|tab|name|column|segment|option)s?$/i;
// A verb that opens an accessible name which describes an action ("Remove Pikachu from Deck").
const ACTION =
  /^(add|apply|block|cancel|change|choose|clear|close|confirm|copy|decrease|delete|dismiss|download|edit|end|enter|export|filter|find|hide|import|increase|jump|keep|leave|make|mark|move|open|pick|publish|remove|rename|reorder|report|reset|restore|retry|return|revoke|save|search|select|send|set|show|sort|step|switch|take|turn|undo|unpublish|upload|use|view|zoom|back|go|next|previous|more|drag)\b/i;
// A verb, contraction or opening word that makes a heading or option a statement ("This page doesn't exist").
const STATEMENT =
  /\b(is|are|was|were|has|have|will|can|\w+n[’']t)\b|^(this|there|these|we|i)\b/i;
const PHRASAL =
  /\b(log(ged)? (in|on|out|off)|sign(ed)? (in|up|on|out|off)|set(ting)? up|turn(ed)? (on|off)|back(ed)? up|add(ed)? up|pick(ed)? up|look(ed)? up|check(ed)? in|opt(ed)? in|clean up|fill in|zoom in)\b/i;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) &&
      !/(\.test\.tsx?|\.d\.ts|_generated\.ts|Fixtures\.ts|TestHooks\.ts)$/.test(
        entry.name
      ) &&
      !full.includes("riftbound/local/")
      ? [full]
      : [];
  });
}

function parse(file) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
}

const clean = (text) => text.replace(/\s+/g, " ").trim();
const tagName = (node) =>
  ts.isJsxElement(node)
    ? node.openingElement.tagName.getText()
    : ts.isJsxSelfClosingElement(node)
      ? node.tagName.getText()
      : "";

/** The strings an expression can show: literals through ?:, &&, || and ??, templates with HOLE for each value. */
function strings(node) {
  if (!node) return [];
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return [{ node, text: node.text, literal: true }];
  if (ts.isTemplateExpression(node))
    return [
      {
        node,
        text:
          node.head.text +
          node.templateSpans.map((s) => HOLE + s.literal.text).join(""),
        literal: false,
      },
      ...node.templateSpans.flatMap((s) =>
        strings(s.expression).map((x) => ({ ...x, fragment: true }))
      ),
    ];
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node))
    return strings(node.expression);
  if (ts.isConditionalExpression(node))
    return [...strings(node.whenTrue), ...strings(node.whenFalse)];
  if (
    ts.isBinaryExpression(node) &&
    ["&&", "||", "??"].includes(node.operatorToken.getText())
  )
    return node.operatorToken.getText() === "&&"
      ? strings(node.right)
      : [...strings(node.left), ...strings(node.right)];
  return [];
}

/** The visible text of a label element, as one string when its parts read as one, else per part. */
function elementText(element) {
  const parts = []; // {node, text} for direct text and values
  const nested = []; // child elements and alternative strings, read on their own
  for (const child of element.children) {
    if (ts.isJsxText(child)) {
      if (!child.containsOnlyTriviaWhiteSpaces)
        parts.push({ node: child, text: child.text, plain: true });
    } else if (ts.isJsxExpression(child) && child.expression) {
      const found = strings(child.expression);
      const e = child.expression;
      if (found.length === 1 && found[0].node === e)
        parts.push({ node: e, text: found[0].text, plain: found[0].literal });
      else if (containsJsx(e)) nested.push(child);
      else {
        parts.push({ node: e, text: HOLE, plain: false });
        nested.push(...found.map((f) => ({ ...f, fragment: true })));
      }
    } else if (ts.isJsxElement(child) && INLINE.has(tagName(child))) {
      const inner = elementText(child);
      if (inner.parts.length && !inner.nested.length)
        parts.push(...inner.parts);
      else nested.push(child);
    } else if (!ts.isJsxSelfClosingElement(child)) nested.push(child);
  }
  if (!parts.some((p) => /\p{L}/u.test(p.text))) return { parts: [], nested };
  return { parts, nested };
}

function containsJsx(node) {
  let found = false;
  const visit = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) found = true;
    else if (!found) ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

export function scan(root = ROOT) {
  const rows = [];
  const sentences = new Set();
  const codeValues = new Set();
  const upperCased = [];
  for (const file of sourceFiles(path.join(root, "web/src"))) {
    const source = parse(file);
    const rel = path.relative(root, file);
    const seen = new Set();
    const line = (node) =>
      source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const add = (node, raw, info) => {
      const text = clean(raw);
      if (!/\p{L}/u.test(text.replaceAll(HOLE, ""))) return;
      const key = `${node.pos}:${text}`;
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({
        file: rel,
        line: line(node),
        pos: node.pos,
        raw: text,
        ...info,
      });
    };
    const addElement = (element, info) => {
      const { parts, nested } = elementText(element);
      if (parts.length) {
        parts.forEach((p) => seen.add(`node:${p.node.pos}`));
        add(parts[0].node, parts.map((p) => p.text).join(""), {
          ...info,
          template: parts.some((p) => !p.plain),
        });
      }
      for (const child of nested) {
        if (child.text !== undefined && !ts.isJsxElement(child))
          add(child.node, child.text, { ...info, fragment: true });
        else if (ts.isJsxElement(child)) {
          if (!SENTENCE_TAGS.has(tagName(child))) addElement(child, info);
        } else if (child.expression) walkExpression(child.expression, info);
      }
    };
    // Elements inside an expression child ({flag && <span>…</span>}) of a label element.
    const walkExpression = (node, info) => {
      if (ts.isJsxElement(node)) {
        if (!SENTENCE_TAGS.has(tagName(node))) addElement(node, info);
      } else ts.forEachChild(node, (n) => walkExpression(n, info));
    };

    const visit = (node) => {
      if (ts.isJsxElement(node)) {
        const tag = tagName(node);
        const classes = node.openingElement.attributes.getText();
        if (/\b(uppercase|capitalize)\b/.test(classes))
          upperCased.push({ file: rel, line: line(node), tag });
        const direct = node.children.some(
          (c) => ts.isJsxText(c) && !c.containsOnlyTriviaWhiteSpaces
        );
        if (LABEL_TAGS.has(tag)) {
          const inSentence =
            tag === "a" &&
            ts.isJsxElement(node.parent) &&
            node.parent.children.some(
              (c) => ts.isJsxText(c) && !c.containsOnlyTriviaWhiteSpaces
            );
          if (!node.children.some((c) => seen.has(`node:${c.pos}`)))
            addElement(node, {
              source: `<${tag}>`,
              tag,
              inSentence,
            });
        } else if (SENTENCE_TAGS.has(tag)) {
          const { parts } = elementText(node);
          sentences.add(clean(parts.map((p) => p.text).join("")).toLowerCase());
        } else if (/^[a-z]/.test(tag) && direct) {
          // span, div, li, td…: a chip, stat or column drawn without a label element, or ordinary prose.
          const { parts } = elementText(node);
          if (
            parts.length &&
            !parts.some((p) => seen.has(`node:${p.node.pos}`)) &&
            !node.children.some((c) => seen.has(`node:${c.pos}`))
          ) {
            parts.forEach((p) => seen.add(`node:${p.node.pos}`));
            add(parts[0].node, parts.map((p) => p.text).join(""), {
              source: `<${tag}>`,
              tag,
              generic: true,
              template: parts.some((p) => !p.plain),
            });
          }
        }
      } else if (ts.isJsxAttribute(node) && node.initializer) {
        const name = node.name.getText();
        const owner = node.parent.parent.tagName.getText();
        const value = ts.isStringLiteral(node.initializer)
          ? node.initializer
          : node.initializer.expression;
        const isName =
          (LABEL_PROPS.test(name) || NAME_PROPS.test(name)) &&
          !NOT_LABEL_PROPS.test(name);
        const settingName = name === "name" && owner === "SettingRow";
        if (isName || settingName) {
          for (const s of strings(value))
            add(s.node, s.text, {
              source: `${owner} ${name}=`,
              tag: owner,
              accessibleName:
                NAME_PROPS.test(name) ||
                // Icon-only Buttons use `label` as their accessible name.
                (owner === "Button" && name === "label"),
              tooltip: name === "title" && /^[a-z]/.test(owner),
              template: !s.literal,
              fragment: s.fragment,
            });
        } else if (SENTENCE_PROPS.test(name))
          for (const s of strings(value))
            sentences.add(clean(s.text).toLowerCase());
      } else if (
        ts.isPropertyAssignment(node) ||
        ts.isVariableDeclaration(node)
      ) {
        const name = node.name.getText().replace(/['"]/g, "");
        if (LABEL_PROPS.test(name) && !NOT_LABEL_PROPS.test(name))
          for (const s of strings(node.initializer))
            add(s.node, s.text, {
              source: ts.isPropertyAssignment(node)
                ? `{ ${name}: }`
                : `const ${name}`,
              template: !s.literal,
              accessibleName: NAME_PROPS.test(name),
            });
        else if (SENTENCE_PROPS.test(name))
          for (const s of strings(node.initializer))
            sentences.add(clean(s.text).toLowerCase());
        else if (
          ts.isVariableDeclaration(node) &&
          node.initializer &&
          LABEL_HOLDER.test(name)
        )
          holder(node.initializer, name);
      } else if (ts.isFunctionDeclaration(node) && node.name) {
        if (/(Label|Title|Heading)$/.test(node.name.text))
          returns(node, node.name.text);
      } else if (ts.isCallExpression(node)) {
        const callee = node.expression.getText().split(".").pop();
        if (callee === "usePageTitle")
          for (const s of strings(node.arguments[1]))
            add(s.node, s.text, {
              source: "usePageTitle",
              template: !s.literal,
            });
        if (SENTENCE_CALLS.test(callee))
          for (const a of node.arguments)
            for (const s of strings(a))
              sentences.add(clean(s.text).toLowerCase());
      }
      if (ts.isStringLiteral(node)) {
        const p = node.parent;
        if (
          (ts.isBinaryExpression(p) &&
            /^[!=]==?$/.test(p.operatorToken.getText())) ||
          ts.isCaseClause(p) ||
          ts.isLiteralTypeNode(p) ||
          (ts.isJsxAttribute(p) && p.name.getText() === "value")
        )
          codeValues.add(node.text);
      }
      ts.forEachChild(node, visit);
    };
    // Every string value in an object or array literal held by a label constant.
    function holder(node, name) {
      if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node))
        return holder(node.expression, name);
      const values = ts.isObjectLiteralExpression(node)
        ? node.properties.map((p) =>
            ts.isPropertyAssignment(p) &&
            !/^(value|id|key|href|path|icon|kind|type)$/.test(p.name.getText())
              ? p.initializer
              : null
          )
        : ts.isArrayLiteralExpression(node)
          ? [...node.elements]
          : [];
      for (const value of values) {
        if (!value) continue;
        if (ts.isArrayLiteralExpression(value)) {
          // ["value", "Label"] pairs: the last string is what is shown.
          if (value.elements.length === 2) holder2(value.elements[1], name);
        } else if (ts.isObjectLiteralExpression(value)) holder(value, name);
        else holder2(value, name);
      }
    }
    function holder2(value, name) {
      for (const s of strings(value))
        // Identifiers, paths and class lists are not text.
        if (!/^[a-z0-9_./#:-]+$/.test(s.text) && !/\S-\S+ \S+-/.test(s.text))
          add(s.node, s.text, {
            source: `const ${name}`,
            template: !s.literal,
            fromConstant: true,
          });
    }
    function returns(fn, name) {
      const walk = (n) => {
        if (ts.isReturnStatement(n))
          for (const s of strings(n.expression))
            add(s.node, s.text, {
              source: `${name}()`,
              template: !s.literal,
              fromConstant: true,
            });
        ts.forEachChild(n, walk);
      };
      walk(fn);
    }
    visit(source);
    // Text held in a copy table or a helper, whose element is somewhere else: nothing above placed it.
    const placed = new Set(
      rows.filter((r) => r.file === rel).map((r) => r.pos)
    );
    const loose = (node) => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        !placed.has(node.pos) &&
        isLooseText(node)
      )
        add(node, node.text, { source: "string in code", unplaced: true });
      ts.forEachChild(node, loose);
    };
    loose(source);
  }
  return { rows: classify(rows, sentences, codeValues), upperCased };
}

// Short text: capitalised, two to eight words, unpunctuated, and not an argument of an error or a query.
function isLooseText(node) {
  const text = clean(node.text);
  const words = text.split(" ").length;
  if (
    words < 2 ||
    words > 8 ||
    !/^\p{Lu}/u.test(text) ||
    !/ \p{Ll}{2}/u.test(text) ||
    /[.?!…{}<>=/\\;_]/.test(text)
  )
    return false;
  const parent = node.parent;
  if (ts.isImportDeclaration(parent) || ts.isLiteralTypeNode(parent))
    return false;
  if (
    ts.isBinaryExpression(parent) &&
    /^[!=]==?$/.test(parent.operatorToken.getText())
  )
    return false;
  if (
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    /(Error|console\.\w+|matchMedia|querySelector\w*)$/.test(
      parent.expression.getText()
    )
  )
    return false;
  if (ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent))
    return !SENTENCE_PROPS.test(parent.name.getText());
  return true;
}

// --------------------------------------------------------------------------------------------------- classifying

function classify(rows, sentences, codeValues) {
  return rows.flatMap((row) => {
    const { raw } = row;
    const text = raw.replaceAll(HOLE, SHOWN_HOLE);
    const proposed = titleCase(raw).replaceAll(HOLE, SHOWN_HOLE);
    const done = (kind, reason = "") => [
      {
        ...row,
        raw: undefined,
        pos: undefined,
        current: text,
        proposed,
        class: kind,
        reason,
        area: area(row.file),
      },
    ];
    if (proposed === text) return done("ok");
    const words = raw.split(" ").filter((w) => /\p{L}/u.test(w)).length;
    const punctuated = /[.?!…]["”’)]?$/.test(raw) || /[.?!] \p{Lu}/u.test(raw);
    // Prose in a span or div is not a label at all; only its short, unpunctuated text is worth asking about.
    if (row.generic && (punctuated || words > 6 || /^[,;]/.test(raw)))
      return [];
    if (row.fromConstant && punctuated && words > 6) return [];
    let reason = "";
    if (row.unplaced)
      reason = "string in code (copy table or helper): role not visible here";
    else if (punctuated) reason = "ends with or contains sentence punctuation";
    else if (STATEMENT.test(raw)) reason = "reads as a statement";
    else if (row.inSentence) reason = "link inside a sentence";
    else if (/^\p{Ll}/u.test(raw))
      reason = "starts lower case: a fragment joined to other text";
    else if (row.template || raw.includes(HOLE))
      reason = "contains a value or count";
    else if (row.fragment) reason = "one branch or part of a composed label";
    else if (words > 6 || /[,;]/.test(raw))
      reason = "long or has a comma: may read as a sentence";
    else if (row.accessibleName && words > 1 && ACTION.test(raw))
      reason = "accessible name that describes an action";
    else if (row.tooltip) reason = "hover tooltip on a native element";
    else if (PHRASAL.test(raw))
      reason = "phrasal verb (is up/in/on a preposition?)";
    else if (/\(.*\p{L}.*\)/u.test(raw)) reason = "has a parenthetical";
    else if (sentences.has(raw.toLowerCase()))
      reason = "also used as sentence text";
    else if (codeValues.has(raw))
      reason = "also compared or used as a value in code";
    else if (row.generic)
      reason = "short text in a generic element (span, div, li, td)";
    else if (row.fromConstant)
      reason = "text in a constant: role not visible here";
    return reason ? done("ambiguous", reason) : done("convert");
  });
}

const OWNER_FILES =
  /games\/pokemon\/(owner\/|CatalogReview|EditionCorrections|MetadataReview|MissingCardReports)/;
function area(file) {
  if (OWNER_FILES.test(file)) return "owner/admin";
  if (file.includes("games/riftbound/")) return "Riftbound";
  if (file.includes("games/pokemon/")) return "Pokémon";
  return "shared";
}

// ---------------------------------------------------------------------------------------------------- test impact

// Calls whose string is compared case-sensitively.
const EQUALITY = new Set(
  "toBe toEqual toStrictEqual toHaveText toHaveAccessibleName toHaveTitle toHaveAttribute toHaveValue".split(
    " "
  )
);
const CONTAINS = new Set(["toContainText", "toContain", "toMatch"]);
const LOCATORS =
  /^(getByRole|getByText|getByLabel|getByTitle|getByAltText|filter|locator|getByPlaceholder)$/;

export function testImpact(rows, root = ROOT) {
  const targets = rows
    .filter((r) => r.class === "convert")
    .map((r) => ({ current: r.current, proposed: r.proposed }));
  const byCurrent = new Map(targets.map((t) => [t.current, t.proposed]));
  const files = [
    ...walkFiles(path.join(root, "web/tests")),
    ...walkFiles(path.join(root, "web/src")).filter((f) =>
      /\.test\.tsx?$/.test(f)
    ),
  ];
  const sites = [];
  for (const file of files) {
    const source = parse(file);
    const rel = path.relative(root, file);
    const hit = (node, kind, breaks, value) =>
      sites.push({
        file: rel,
        line:
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        kind,
        breaks,
        value,
      });
    const changedPart = (value) =>
      byCurrent.has(value) ||
      (value.includes(" ") &&
        targets.some(
          (t) => t.current.includes(value) && !t.proposed.includes(value)
        ));
    const longerThanLabel = (value) =>
      targets.some(
        (t) =>
          t.current.includes(" ") &&
          value.includes(t.current) &&
          !value.includes(t.proposed)
      );
    const visit = (node) => {
      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isRegularExpressionLiteral(node)
      )
        inspect(node);
      ts.forEachChild(node, visit);
    };
    function inspect(node) {
      let p = node.parent;
      const isArray = ts.isArrayLiteralExpression(p);
      if (isArray) p = p.parent;
      let matcher = null;
      let exact = false;
      let locator = null;
      if (ts.isCallExpression(p)) {
        const callee = p.expression.getText().split(".").pop();
        if (EQUALITY.has(callee) || CONTAINS.has(callee)) matcher = callee;
        else if (LOCATORS.test(callee)) locator = callee;
      } else if (
        ts.isPropertyAssignment(p) &&
        /^(name|hasText|hasNotText)$/.test(p.name.getText())
      ) {
        const object = p.parent;
        const call = object.parent;
        if (ts.isCallExpression(call)) {
          locator = call.expression.getText().split(".").pop();
          exact = object.properties.some(
            (x) => x.getText().replace(/\s/g, "") === "exact:true"
          );
          if (p.name.getText() !== "name") exact = false;
        }
      } else if (
        ts.isBinaryExpression(p) &&
        /^[!=]==?$/.test(p.operatorToken.getText())
      )
        matcher = "===";
      if (ts.isCallExpression(p) && locator)
        exact = p.arguments.some((a) =>
          a.getText().replace(/\s/g, "").includes("exact:true")
        );

      if (ts.isRegularExpressionLiteral(node)) {
        if (!matcher && !locator) return;
        const [, body, flags] = /^\/(.*)\/([a-z]*)$/s.exec(node.text);
        let re;
        try {
          re = new RegExp(body, flags.replace("g", ""));
        } catch {
          return;
        }
        const broken = targets.some(
          (t) =>
            t.current.includes(" ") &&
            re.test(t.current) &&
            !re.test(t.proposed)
        );
        const survives =
          flags.includes("i") && targets.some((t) => re.test(t.current));
        if (broken) hit(node, "regex without i", true, node.text);
        else if (survives) hit(node, "regex with i", false, node.text);
        return;
      }
      const value = node.text;
      if (!/\p{L}/u.test(value)) return;
      // Selector strings: [aria-label="X"] and :text-is("X") are case-sensitive, :has-text("X") is not.
      for (const m of value.matchAll(
        /\[(?:aria-label|title)=["']([^"']+)["']\]|:text-is\(["']([^"']+)["']\)/g
      ))
        if (changedPart(m[1] ?? m[2])) hit(node, "CSS selector", true, value);
      if (matcher) {
        const contains = CONTAINS.has(matcher);
        const breaks = contains
          ? changedPart(value) || longerThanLabel(value)
          : byCurrent.has(value) || longerThanLabel(value);
        if (breaks) hit(node, matcher, true, value);
      } else if (locator) {
        const equal = byCurrent.has(value);
        if (exact) {
          if (equal) hit(node, "exact: true", true, value);
        } else if (equal || changedPart(value))
          hit(node, "case-insensitive locator", false, value);
      } else if (byCurrent.has(value) && value.includes(" ")) {
        // A label held in a variable, table or helper argument: how it is matched is decided elsewhere.
        hit(node, "literal passed on (helper or table)", null, value);
      }
    }
    visit(source);
  }
  return sites;
}

function walkFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return walkFiles(full);
    return /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

// ------------------------------------------------------------------------------------------------------ report

function tally(list, key) {
  const counts = new Map();
  for (const item of list)
    counts.set(key(item), (counts.get(key(item)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}
const cell = (text) => String(text).replaceAll("|", "\\|");
const table = (head, body) =>
  [head, head.map(() => "---"), ...body]
    .map((r) => `| ${r.map(cell).join(" | ")} |`)
    .join("\n");

/** What the proposed guardrail would check: literal text in label elements and kit label props. */
export const guarded = (row) =>
  row.class === "convert" &&
  !row.accessibleName &&
  !row.generic &&
  !row.fromConstant;

function report(rows, upperCased, sites) {
  const classes = ["convert", "ok", "ambiguous"];
  const areas = ["Pokémon", "Riftbound", "shared", "owner/admin"];
  const count = (f) => rows.filter(f).length;
  const ambiguous = rows.filter((r) => r.class === "ambiguous");
  const convert = rows.filter((r) => r.class === "convert");
  const breaking = sites.filter((s) => s.breaks === true);
  const known = new Set(breaking.map((s) => `${s.file}:${s.line}`));
  const also = new Set(
    testImpact(
      ambiguous
        .filter((r) => !r.current.includes(SHOWN_HOLE))
        .map((r) => ({ ...r, class: "convert" }))
    )
      .filter((s) => s.breaks === true)
      .map((s) => `${s.file}:${s.line}`)
      .filter((site) => !known.has(site))
  );
  const extra = new Map();
  for (const r of rows.filter((r) => r.class !== "ok"))
    for (const word of r.proposed.split(/[\s-]+/))
      if (/^(With|From|Into|Over|Than|Off|Out|Via|If|Per)$/.test(word))
        extra.set(word, (extra.get(word) ?? 0) + 1);
  const out = [
    "# Title Case label candidates (issue #891, phase 1)",
    "",
    "Generated by `scripts/title_case_labels.mjs`. No UI string or test was changed.",
    "`{…}` stands for a value filled in at run time.",
    "",
    "## Totals",
    "",
    table(
      ["Area", ...classes, "total"],
      [
        ...areas.map((a) => [
          a,
          ...classes.map((c) => count((r) => r.area === a && r.class === c)),
          count((r) => r.area === a),
        ]),
        [
          "all",
          ...classes.map((c) => count((r) => r.class === c)),
          rows.length,
        ],
      ]
    ),
    "",
    "## Ambiguous reasons",
    "",
    table(
      ["Reason", "Rows"],
      tally(ambiguous, (r) => r.reason)
    ),
    "",
    "## The 40 most common `convert` changes",
    "",
    table(
      ["Uses", "Current", "Proposed"],
      tally(convert, (r) => `${r.current}\u0000${r.proposed}`)
        .slice(0, 40)
        .map(([key, n]) => [n, ...key.split("\u0000")])
    ),
    "",
    "Words the rule capitalises that a reader might expect in lower case (they are not on the list): " +
      ([...extra].map(([w, n]) => `${w} ×${n}`).join(", ") || "none") +
      ".",
    "",
    "## CSS that hides source casing",
    "",
    "`uppercase` draws these in capitals, so their source casing is only heard by screen readers and seen by",
    "tests (Playwright's `toHaveText` reads the DOM text unless `useInnerText` is set).",
    "",
    table(
      ["Where", "Element"],
      upperCased.map((u) => [`${u.file}:${u.line}`, u.tag])
    ),
    "",
    "Class constants carry it too: `games/pokemon/owner/ReviewQueue.tsx` (a shared heading class) and",
    "`games/pokemon/workspace/DeckHeading.tsx` (`[&_h2]:uppercase`). No `capitalize` or CSS `text-transform` is used.",
    "",
    "## Test impact",
    "",
    "Assertion and locator sites in `web/tests` and `web/src/**/*.test.*` that match a `convert` string.",
    "The counts below cover `convert` strings only.",
    `If every value-free \`ambiguous\` string were converted too, **${also.size}** more sites would break.`,
    "Strings with a value are not matched at all, so all these are lower bounds.",
    "",
    `- Break on conversion (case-sensitive): **${breaking.length}** sites in ${new Set(breaking.map((s) => s.file)).size} files.`,
    `- Survive (case-insensitive default locator, \`hasText\` or \`/i\` regex): **${sites.filter((s) => s.breaks === false).length}**.`,
    `- Undecided (label literal in a variable, table or helper argument): **${sites.filter((s) => s.breaks === null).length}**.`,
    "",
    table(
      ["Kind", "Breaks", "Sites"],
      tally(sites, (s) => `${s.kind}\u0000${s.breaks ?? "?"}`).map(([k, n]) => [
        ...k.split("\u0000").map((v) => ({ true: "yes", false: "no" })[v] ?? v),
        n,
      ])
    ),
    "",
    table(
      ["Test file", "Breaking sites"],
      tally(breaking, (s) => s.file).slice(0, 20)
    ),
    "",
    "## Proposed guardrail",
    "",
    "Narrow and report-only first:",
    "",
    "- Checks only literal text in label elements (`button`, headings, `label`, `legend`, `th`, `option`,",
    "  `summary`, `dt`, `a`, `Button`, chips) and literal `label`/`title`/`heading` props, where the string has",
    "  no value, sentence punctuation or other ambiguity above (exactly this script's `convert` class, minus",
    "  accessible-name attributes, generic elements and constants).",
    "- Allowlist `scripts/title_case_allowlist.txt`, one `path<TAB>string` per line with a comment saying why.",
    "- Prints findings and exits 0; the owner decides later whether it gates commits.",
    "",
    `On the current tree it would report **${count(guarded)}** strings.`,
    "",
    "## Ambiguous, by reason",
    "",
    ...tally(ambiguous, (r) => r.reason).flatMap(([reason, n]) => [
      `### ${reason} (${n})`,
      "",
      table(
        ["Where", "In", "Current", "Proposed"],
        ambiguous
          .filter((r) => r.reason === reason)
          .map((r) => [
            `${r.file.replace("web/src/", "")}:${r.line}`,
            r.source,
            r.current,
            r.proposed,
          ])
      ),
      "",
    ]),
    "## All `convert` rows",
    "",
    table(
      ["Where", "In", "Current", "Proposed"],
      convert.map((r) => [
        `${r.file.replace("web/src/", "")}:${r.line}`,
        r.source,
        r.current,
        r.proposed,
      ])
    ),
    "",
  ];
  return out.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const option = (name) => {
    const at = process.argv.indexOf(name);
    return at < 0 ? null : process.argv[at + 1];
  };
  const { rows, upperCased } = scan();
  const sites = testImpact(rows);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, text);
  };
  if (option("--report"))
    write(option("--report"), report(rows, upperCased, sites));
  if (option("--json"))
    write(option("--json"), JSON.stringify({ rows, sites }, null, 1));
  for (const [kind, n] of tally(rows, (r) => r.class))
    console.log(`${kind}: ${n}`);
  console.log(`guardrail scope: ${rows.filter(guarded).length}`);
  console.log(`test sites that break: ${sites.filter((s) => s.breaks).length}`);
}
