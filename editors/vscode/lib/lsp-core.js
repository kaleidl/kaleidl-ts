/**
 * The LML language server's core (kaleidl/kaleidl-ts#73): pure functions
 * over a document's text — diagnostics, completion, hover, document
 * symbols and go-to-definition — that `server.mjs` wires to the Language
 * Server Protocol and `test/lsp.test.mjs` exercises directly.
 *
 * Everything derives from the engine: the sealed parser's own error
 * positions (a parse failure names its offset, line and column), the
 * validators' typed errors (located at the instance they name), and the
 * loaded profile's instance table for completion, hover, symbols and
 * definitions.
 */

const { loadLml, loadLmlWithBase } = require("kaleidl/node");
const { BUILTIN_SEQUENCE_SPECS, lint } = require("kaleidl");

/** The MN 112 model types an `instance` header may realize. */
const INSTANCE_TYPES = [
  "LabelStyle",
  "LabelContext",
  "Labeller",
  "LabelTemplate",
  "NumericSequence",
  "CharacterSequence",
  "ContentElement",
  "Label",
];

/** The parser's failure text: `Parse failed at offset N (line L, column C): …`. */
const PARSE_FAILURE = /^Parse failed at offset \d+ \(line (\d+), column (\d+)\): (.*)$/s;

/* The header spellings the grammar accepts (each optionally preceded by the
 * `override` keyword of LML modules, kaleidl/kaleidl-rs#87):
 *   instance Name < Type {          (2: keyword, 4: name, 6: type)
 *   instance "Name" { isa Type;     (2: keyword, 3: quoted name, 5: type)
 *   Type "Name" {                   (7: type, 8: quoted name — typed positional)
 *   override Type "Name" { … }      (1: override keyword, 7: type, 8: name)
 * The optional `\s+` after `override` keeps `overrideFoo "N" {` a typed
 * positional header, as the grammar reads it. */
const HEADER =
  /^\s*(?:(override)\s+)?(?:(instance)\s+(?:"([^"]+)"|([A-Za-z_][A-Za-z0-9_]*))(?:\s*\{\s*isa\s+([A-Za-z_][A-Za-z0-9_]*)|\s*<\s*([A-Za-z_][A-Za-z0-9_]*))?|([A-Za-z_][A-Za-z0-9_]*)\s+"([^"]+)")/;

/** The `import "path"` directive lines (LML modules). */
const IMPORT = /^\s*import\s+"([^"]+)"/;

/** Every instance header of the text, in document order: name, type (when
 * the header names one), whether `override` preceded it, the 0-based line,
 * and the name's character and length on that line. `import "path"` lines
 * are not headers. */
function instanceHeaders(text) {
  const headers = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((lineText, line) => {
    const match = HEADER.exec(lineText);
    if (!match) return;
    const positional = match[7] !== undefined;
    // The typed positional form leads with a model type; anything else
    // (a property line, prose) is not a header.
    if (positional && !INSTANCE_TYPES.includes(match[7])) return;
    const name = positional ? match[8] : (match[3] ?? match[4]);
    const quoted = positional || match[3] !== undefined;
    headers.push({
      name,
      type: positional ? match[7] : (match[5] ?? match[6] ?? null),
      override: match[1] !== undefined,
      line,
      // The selection is the bare name: inside the quotes when quoted.
      nameCharacter: lineText.indexOf(quoted ? `"${name}"` : name) + (quoted ? 1 : 0),
      nameLength: name.length,
    });
  });
  return headers;
}

/** The `import "path"` paths of the text, in document order. */
function importPaths(text) {
  const paths = [];
  for (const lineText of text.split(/\r?\n/)) {
    const match = IMPORT.exec(lineText);
    if (match) paths.push(match[1]);
  }
  return paths;
}

/** The word at a 0-based line/character, or null. */
function wordAt(text, line, character) {
  const lineText = text.split(/\r?\n/)[line] ?? "";
  const before = lineText.slice(0, character);
  const after = lineText.slice(character);
  const word = (/[A-Za-z_][A-Za-z0-9_]*$/.exec(before)?.[0] ?? "") + (/^[A-Za-z0-9_]*/.exec(after)?.[0] ?? "");
  return word ? word : null;
}

/** The header of the instance named `name`, or null. */
function headerOf(text, name) {
  return instanceHeaders(text).find((header) => header.name === name) ?? null;
}

/**
 * Loads the profile the text realizes: `{ profile, error }` — the profile
 * on success, otherwise the raw error (the parser's string, or the
 * validators' typed Error). When the document's directory is known the
 * module loader resolves its `import "path"` directives relative to it
 * (kaleidl/kaleidl-rs#87); without a directory the text-level loader is
 * kept and an `import` reports its base-path error. A document that does
 * not parse still gets its headers by text, so completion and symbols
 * degrade instead of failing.
 */
async function loadProfileText(text, dir) {
  try {
    const profile = dir ? await loadLmlWithBase(text, dir) : await loadLml(text);
    return { profile, error: null };
  } catch (error) {
    return { profile: null, error };
  }
}

/**
 * Diagnostics for the text: a parse failure at the position the parser
 * names; a validator's error at the instance it names (the message's
 * `instance "Name"`), falling back to the document start. Each carries
 * 0-based line/character, a length and a severity.
 */
function diagnostics(text, loaded) {
  if (loaded.error === null) {
    // A profile that loads still gets its lint findings — dead instances,
    // contexts without a labeller, template-less labellers, duplicate
    // labeller ids, shadowed built-ins (kaleidl/kaleidl-rs#101) — each
    // located at the header of the instance it names.
    return lint(loaded.profile).map((finding) => {
      const header = finding.instance ? headerOf(text, finding.instance) : null;
      return {
        line: header?.line ?? 0,
        character: header?.nameCharacter ?? 0,
        length: header?.nameLength ?? 1,
        message: `lint (${finding.code}): ${finding.message}`,
        severity: finding.severity === "error" ? "error" : "warning",
      };
    });
  }
  const raw = String(loaded.error?.message ?? loaded.error);
  const parse = PARSE_FAILURE.exec(raw);
  if (parse) {
    const [, line, column, message] = parse;
    return [{
      line: Number(line) - 1,
      character: Number(column) - 1,
      length: 1,
      message: `LML parse failed: ${message}`,
      severity: "error",
    }];
  }
  const named = /instance "([^"]+)"/.exec(raw);
  const header = named ? headerOf(text, named[1]) : null;
  return [{
    line: header?.line ?? 0,
    character: header?.nameCharacter ?? 0,
    length: header?.nameLength ?? 1,
    message: raw,
    severity: "error",
  }];
}

const KIND_CLASS = 7;
const KIND_VALUE = 12;
const KIND_PROPERTY = 10;
const KIND_KEYWORD = 14;

/** The template placeholders: the label tokens of MN 112 and the
 * cross-reference `%target…` tokens (kaleidl/kaleidl-rs#103). Each maps to
 * its description, in the order completion offers them. */
const PLACEHOLDERS = {
  n: "the element's sequence value",
  pn: "the parent-scoped sequence value",
  h: "the element's hierarchical path",
  parent: "the parent labeller's global label",
  self: "the element's own assignment form",
  target: "the target element's reference label",
  target_assignment: "the target element's assignment label",
  target_h: "the target element's hierarchical path",
  target_parent: "the global label of the target element's carrier",
};

/** The `%placeholder` token covering a 0-based character, or null. The
 * longer token names precede their prefixes (`%target_h` before `%target`). */
function placeholderAt(lineText, character) {
  const token = /%(target_assignment|target_parent|target_h|target|pn|parent|self|h|n)\b/g;
  for (let match = token.exec(lineText); match; match = token.exec(lineText)) {
    if (character >= match.index && character <= match.index + match[0].length) return match[1];
  }
  return null;
}

/**
 * Completions at a 0-based line/character — `{ label, kind, detail }`
 * items: the declared instance names then the built-in sequences inside
 * `ref:(…)`, the placeholders after `%` inside a string (including the
 * `%target…` cross-reference tokens), the model types after `<` or `isa`,
 * the keywords on an otherwise empty line. The declared table is the
 * loaded profile's when the document parses, else its headers by text.
 */
function completions(text, line, character, profile) {
  const lineText = (text.split(/\r?\n/)[line] ?? "").slice(0, character);
  const declared = profile
    ? Object.values(profile.instances)
    : instanceHeaders(text).map((header) => ({ name: header.name, type: header.type ?? "" }));
  const declaredNames = new Set(declared.map((instance) => instance.name));

  if (/"(?:[^"\\]|\\.)*%[A-Za-z_]*$/.test(lineText)) {
    return Object.entries(PLACEHOLDERS).map(([name, description]) => ({
      label: `%${name}`,
      insertText: name,
      kind: KIND_PROPERTY,
      detail: description,
    }));
  }
  if (/ref:\(/.test(lineText) && /ref:\(\s*[A-Za-z_]*$/.test(lineText)) {
    const items = declared.map((instance) => ({ label: instance.name, kind: KIND_CLASS, detail: instance.type }));
    for (const name of Object.keys(BUILTIN_SEQUENCE_SPECS)) {
      if (!declaredNames.has(name)) items.push({ label: name, kind: KIND_VALUE, detail: "built-in sequence" });
    }
    return items;
  }
  if (/(?:<|isa)\s+[A-Za-z_]*$/.test(lineText)) {
    return INSTANCE_TYPES.map((type) => ({ label: type, kind: KIND_KEYWORD, detail: "model type" }));
  }
  if (/^\s*[A-Za-z_]*$/.test(lineText)) {
    return [
      { label: "instance", kind: KIND_KEYWORD, detail: "declare an instance" },
      { label: "override", kind: KIND_KEYWORD, detail: "override an imported instance (LML module)" },
      { label: "import", kind: KIND_KEYWORD, detail: "import an LML module by path" },
      { label: "definition", kind: KIND_PROPERTY, detail: "prose definition block" },
    ];
  }
  return [];
}

function formatValue(value) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** A hover as markdown — an instance's type and properties, a model type,
 * a built-in sequence, a template placeholder — or null when the word is
 * nothing the engine knows. */
function hover(text, line, character, profile) {
  const word = wordAt(text, line, character);
  if (!word) return null;
  const lineText = text.split(/\r?\n/)[line] ?? "";
  const placeholder = placeholderAt(lineText, character);
  if (placeholder !== null) {
    return `\`%${placeholder}\` — a template placeholder: ${PLACEHOLDERS[placeholder]}.`;
  }
  const instance = profile?.instances[word];
  if (instance) {
    const properties = Object.entries(instance.properties ?? {})
      .map(([key, value]) => `- \`${key}\` = \`${formatValue(value)}\``)
      .join("\n");
    return `**${instance.name}** — ${instance.type}\n\n${properties || "_no properties_"}`;
  }
  if (INSTANCE_TYPES.includes(word)) {
    return `\`${word}\` — an MN 112 model type (the base class an instance realizes).`;
  }
  const builtin = BUILTIN_SEQUENCE_SPECS[word];
  if (builtin) {
    return `**${word}** — built-in ${builtin.type}\n\n\`${formatValue(builtin.properties)}\``;
  }
  return null;
}

const SYMBOL_KIND_OBJECT = 19;

/** Every instance as a symbol: the block it heads (to the line before the
 * next header) and the name selected on the header line. */
function symbols(text) {
  const headers = instanceHeaders(text);
  const lineCount = text.split(/\r?\n/).length;
  return headers.map((header, index) => ({
    name: header.name,
    detail: header.type ?? "",
    kind: SYMBOL_KIND_OBJECT,
    startLine: header.line,
    endLine: (headers[index + 1]?.line ?? lineCount) - 1,
    selectionCharacter: header.nameCharacter,
    selectionLength: header.nameLength,
  }));
}

/** The definition of the name under the cursor inside `ref:(…)`: the
 * header line of the instance it names, or null. */
function definition(text, line, character) {
  const lineText = text.split(/\r?\n/)[line] ?? "";
  if (!/ref:\(/.test(lineText)) return null;
  const word = wordAt(text, line, character);
  return word ? (headerOf(text, word)?.line ?? null) : null;
}

module.exports = {
  INSTANCE_TYPES,
  PLACEHOLDERS,
  instanceHeaders,
  importPaths,
  wordAt,
  headerOf,
  loadProfileText,
  diagnostics,
  completions,
  hover,
  symbols,
  definition,
};
