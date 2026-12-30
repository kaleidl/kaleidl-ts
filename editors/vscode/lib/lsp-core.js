/**
 * The LML language server's core (kaleidl/kaleidl-ts#73): pure functions
 * over a document's text — diagnostics, completion, hover, document
 * symbols, go-to-definition, code actions, formatting, references, rename
 * and semantic tokens — that `server.js` wires to the Language Server
 * Protocol and `test/lsp.test.mjs` exercises directly.
 *
 * Everything derives from the engine: the sealed parser's own error
 * positions (a parse failure names its offset, line and column), the
 * validators' typed errors (located at the instance they name), and the
 * loaded profile's instance table for completion, hover, symbols and
 * definitions. Code actions consume the Precono `Fix` attached to a lint
 * diagnostic (`diagnosticForFinding`), resolving its abstract `Location`
 * symbol to the instance's header block; formatting is the canonical LML
 * (`profileToLml`); references and rename walk the instance headers and
 * every `ref:(Name)` / bare symbol reference site.
 */

const { loadLml, loadLmlWithBase } = require("kaleidl/node");
const {
  BUILTIN_SEQUENCE_SPECS,
  diagnosticForFinding,
  lint,
  profileToLml,
} = require("kaleidl");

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
    const type = positional ? match[7] : (match[5] ?? match[6] ?? null);
    const nameCharacter = lineText.indexOf(quoted ? `"${name}"` : name) + (quoted ? 1 : 0);
    let typeCharacter = null;
    if (type !== null) {
      typeCharacter = positional
        ? lineText.indexOf(type)
        : lineText.indexOf(type, nameCharacter + name.length);
    }
    headers.push({
      name,
      type,
      override: match[1] !== undefined,
      line,
      // The selection is the bare name: inside the quotes when quoted.
      nameCharacter,
      nameLength: name.length,
      typeCharacter,
      typeLength: type === null ? 0 : type.length,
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
 * 0-based line/character, a length and a severity. A lint finding also
 * carries its check `code`, the `instance` it names and the Precono
 * `fix` from `diagnosticForFinding` (when the finding has a
 * machine-applicable remedy) for the code-action provider.
 */
function diagnostics(text, loaded) {
  if (loaded.error === null) {
    // A profile that loads still gets its lint findings — dead instances,
    // contexts without a labeller, template-less labellers, duplicate
    // labeller ids, shadowed built-ins (kaleidl/kaleidl-rs#101) — each
    // located at the header of the instance it names.
    return lint(loaded.profile).map((finding) => {
      const header = finding.instance ? headerOf(text, finding.instance) : null;
      const precono = diagnosticForFinding(finding);
      return {
        line: header?.line ?? 0,
        character: header?.nameCharacter ?? 0,
        length: header?.nameLength ?? 1,
        message: `lint (${finding.code}): ${finding.message}`,
        severity: finding.severity === "error" ? "error" : "warning",
        code: finding.code,
        instance: finding.instance,
        fix: precono.fix ?? null,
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

/** The structural keywords of LML. */
const KEYWORDS = new Set(["instance", "override", "import", "isa", "definition", "ref"]);

const IDENTIFIER_START = /[A-Za-z_]/;
const IDENTIFIER_PART = /[A-Za-z0-9_]/;
const IDENTIFIER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The 0-based line starts of `text` (LF line breaks). */
function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text[i] === "\n") starts.push(i + 1);
  return starts;
}

/** The 0-based line/character of an offset. */
function positionAt(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return { line: low, character: offset - lineStarts[low] };
}

/**
 * A small lexer over the LML text: tokens with absolute start/end offsets
 * and 0-based line/character. It skips `//` line comments, reads `"…"`
 * strings (backslash escapes) and treats a `definition { … }` prose block
 * as one opaque token (the grammar ends the prose at the first `}`).
 * Kinds: identifier, number, string, comment, prose, punct.
 */
function lex(text) {
  const lineStarts = lineStartsOf(text);
  const tokens = [];
  const push = (kind, start, end) => {
    const position = positionAt(lineStarts, start);
    tokens.push({
      kind,
      value: text.slice(start, end),
      start,
      end,
      line: position.line,
      character: position.character,
      length: end - start,
    });
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "/") {
      const start = i;
      while (i < text.length && text[i] !== "\n") i += 1;
      let end = i;
      if (end > start && text[end - 1] === "\r") end -= 1;
      push("comment", start, end);
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < text.length) {
        if (text[i] === "\\") {
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          i += 1;
          break;
        }
        if (text[i] === "\n") break;
        i += 1;
      }
      push("string", start, Math.min(i, text.length));
      continue;
    }
    if (IDENTIFIER_START.test(ch)) {
      const start = i;
      i += 1;
      while (i < text.length && IDENTIFIER_PART.test(text[i])) i += 1;
      const value = text.slice(start, i);
      if (value === "definition") {
        let j = i;
        while (j < text.length && /\s/.test(text[j])) j += 1;
        if (text[j] === "{") {
          const close = text.indexOf("}", j + 1);
          const end = close < 0 ? text.length : close + 1;
          push("prose", start, end);
          i = end;
          continue;
        }
      }
      push("identifier", start, i);
      continue;
    }
    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < text.length && /[0-9]/.test(text[i])) i += 1;
      push("number", start, i);
      continue;
    }
    if (!/\s/.test(ch)) push("punct", i, i + 1);
    i += 1;
  }
  return tokens;
}

/** Whether the identifier token is a property key (followed by `=`). */
function isKeyToken(text, token) {
  return /^\s*=/.test(text.slice(token.end));
}

/** The identifier occurrence ranges of an instance name: its declaration
 * header and every reference site — `ref:(Name)` and the bare symbol
 * form (`sequence = Name`) — excluding property keys, model type
 * positions, comments, strings and prose. */
function instanceOccurrences(text, name) {
  const headers = instanceHeaders(text);
  const ranges = new Map();
  const add = (line, character, length) => {
    if (length > 0) ranges.set(`${line}:${character}`, { line, character, length });
  };
  for (const header of headers) {
    if (header.name === name) add(header.line, header.nameCharacter, header.nameLength);
  }
  const typePositions = new Set(
    headers
      .filter((header) => header.typeCharacter !== null && header.typeCharacter >= 0)
      .map((header) => `${header.line}:${header.typeCharacter}`),
  );
  let previous = null;
  for (const token of lex(text)) {
    if (token.kind === "comment") continue;
    const previousToken = previous;
    previous = token;
    if (token.kind !== "identifier") continue;
    if (token.value !== name) continue;
    if (ranges.has(`${token.line}:${token.character}`)) continue;
    if (typePositions.has(`${token.line}:${token.character}`)) continue;
    if (KEYWORDS.has(token.value)) continue;
    if (isKeyToken(text, token)) continue;
    if (previousToken && (previousToken.value === "<" || previousToken.value === "isa")) continue;
    add(token.line, token.character, token.length);
  }
  return [...ranges.values()].sort(
    (a, b) => a.line - b.line || a.character - b.character,
  );
}

/** The declared instance name under a 0-based line/character (a header
 * name or a reference site — not a comment, string or prose mention), or
 * null. */
function instanceAt(text, line, character) {
  const header = instanceHeaders(text).find(
    (candidate) =>
      candidate.line === line &&
      character >= candidate.nameCharacter &&
      character <= candidate.nameCharacter + candidate.nameLength,
  );
  if (header) return header.name;
  const word = wordAt(text, line, character);
  if (!word || !headerOf(text, word)) return null;
  const onOccurrence = instanceOccurrences(text, word).some(
    (occurrence) =>
      occurrence.line === line &&
      character >= occurrence.character &&
      character <= occurrence.character + occurrence.length,
  );
  return onOccurrence ? word : null;
}

/** The occurrences of the declared instance name under the cursor — the
 * header and every reference site — or null when the cursor is not on a
 * declared instance name. `includeDeclaration: false` leaves the header
 * out. */
function references(text, line, character, includeDeclaration = true) {
  const name = instanceAt(text, line, character);
  if (name === null) return null;
  const occurrences = instanceOccurrences(text, name);
  if (includeDeclaration) return occurrences;
  const header = headerOf(text, name);
  return occurrences.filter(
    (occurrence) =>
      !(header && occurrence.line === header.line && occurrence.character === header.nameCharacter),
  );
}

/** The text edits renaming the instance name under the cursor to
 * `newName` — the header and every reference site — as
 * `{ line, character, length, newText }` items, or null when the cursor
 * is not on a declared instance name, `newName` is not a bare
 * identifier, it names another declared instance, or it is the current
 * name. */
function rename(text, line, character, newName) {
  if (typeof newName !== "string" || !IDENTIFIER_NAME.test(newName)) return null;
  const name = instanceAt(text, line, character);
  if (name === null || name === newName) return null;
  if (headerOf(text, newName)) return null;
  return instanceOccurrences(text, name).map((occurrence) => ({
    ...occurrence,
    newText: newName,
  }));
}

/** The canonical LML of the document (`profileToLml`) when it parses and
 * declares its instances directly — null when it does not parse, or when
 * it is a module document (`import "path"`), whose imported instances
 * `profileToLml` would flatten into the file. */
function format(text, loaded) {
  if (!loaded || loaded.error !== null) return null;
  if (importPaths(text).length > 0) return null;
  return profileToLml(loaded.profile);
}

/** The offsets spanning the instance block headed by `header`: from the
 * start of its header line through its balancing closing brace (and the
 * line break after it when the brace ends the line). Brace matching runs
 * over the lexer's tokens, so braces inside strings, comments and
 * `definition { … }` prose do not count. Null when unbalanced. */
function instanceBlockOffsets(text, header) {
  const lineStarts = lineStartsOf(text);
  const startOffset = lineStarts[header.line];
  let depth = 0;
  let opened = false;
  for (const token of lex(text)) {
    if (token.end <= startOffset) continue;
    if (token.kind !== "punct") continue;
    if (token.value === "{") {
      depth += 1;
      opened = true;
    } else if (token.value === "}" && opened) {
      depth -= 1;
      if (depth === 0) {
        let end = token.end;
        let j = end;
        while (j < text.length && (text[j] === " " || text[j] === "\t" || text[j] === "\r")) j += 1;
        if (text[j] === "\n") end = j + 1;
        return { start: startOffset, end };
      }
    }
  }
  return null;
}

/** The line-based fallback span of an instance block: the header line
 * through its last non-blank line before the next header (or EOF). */
function fallbackBlockOffsets(text, header) {
  const lines = text.split(/\r?\n/);
  const lineStarts = lineStartsOf(text);
  const next = instanceHeaders(text).find((candidate) => candidate.line > header.line);
  let last = next ? next.line - 1 : lines.length - 1;
  while (last > header.line && lines[last].trim() === "") last -= 1;
  if (last + 1 < lines.length) {
    return { start: lineStarts[header.line], end: lineStarts[last + 1] };
  }
  return { start: lineStarts[header.line], end: text.length };
}

/** The LSP range of the instance block headed by `header`. */
function instanceBlockRange(text, header) {
  const offsets = instanceBlockOffsets(text, header) ?? fallbackBlockOffsets(text, header);
  const lineStarts = lineStartsOf(text);
  return {
    start: positionAt(lineStarts, offsets.start),
    end: positionAt(lineStarts, offsets.end),
  };
}

function positionBefore(a, b) {
  return a.line < b.line || (a.line === b.line && a.character <= b.character);
}

/** Whether a diagnostic (line/character/length) overlaps an LSP range. */
function overlaps(diagnostic, range) {
  if (!range || !range.start || !range.end) return true;
  const start = { line: diagnostic.line, character: diagnostic.character };
  const end = {
    line: diagnostic.line,
    character: diagnostic.character + diagnostic.length,
  };
  return positionBefore(start, range.end) && positionBefore(range.start, end);
}

/** Resolve one Precono fix edit to an LSP text edit: its abstract
 * Location `symbol` names an instance — no `replacement` deletes the
 * instance's block; a `replacement` replaces the name on its header.
 * Null when the symbol names no header of the document. */
function resolveFixEdit(text, edit) {
  const symbol = edit?.location?.symbol;
  if (typeof symbol !== "string") return null;
  const header = headerOf(text, symbol);
  if (!header) return null;
  if (edit.replacement !== undefined) {
    return {
      range: {
        start: { line: header.line, character: header.nameCharacter },
        end: {
          line: header.line,
          character: header.nameCharacter + header.nameLength,
        },
      },
      newText: edit.replacement,
    };
  }
  return { range: instanceBlockRange(text, header), newText: "" };
}

function fixTitle(diagnostic, edits) {
  const deletions = edits.every((edit) => edit.newText === "");
  const symbol = diagnostic.fix?.edits?.[0]?.location?.symbol;
  if (deletions && typeof symbol === "string") {
    const noun = diagnostic.code === "unreachable_instance" ? "unreachable instance" : "instance";
    return `Delete ${noun} ${JSON.stringify(symbol)}`;
  }
  return `Apply fix for ${diagnostic.code ?? "lint finding"}`;
}

/**
 * The quick-fix code actions for a 0-based LSP `range` over the text:
 * one action per lint diagnostic overlapping the range whose Precono
 * `Fix` carries at least one resolvable edit. Each action is
 * `{ title, kind: "quickfix", diagnostic, edits: [{ range, newText }] }`;
 * the server wraps `edits` into a `WorkspaceEdit` keyed by the URI.
 */
function codeActions(text, loaded, range) {
  const actions = [];
  for (const diagnostic of diagnostics(text, loaded)) {
    if (!diagnostic.fix || !overlaps(diagnostic, range)) continue;
    const edits = [];
    for (const edit of diagnostic.fix.edits) {
      const resolved = resolveFixEdit(text, edit);
      if (resolved) edits.push(resolved);
    }
    if (edits.length === 0) continue;
    actions.push({
      title: fixTitle(diagnostic, edits),
      kind: "quickfix",
      diagnostic,
      edits,
    });
  }
  return actions;
}

/** The semantic-token legend the server advertises; the token indices
 * follow this order. */
const SEMANTIC_TOKEN_LEGEND = {
  tokenTypes: [
    "class",
    "type",
    "property",
    "keyword",
    "macro",
    "parameter",
    "comment",
    "number",
  ],
  tokenModifiers: ["declaration"],
};

/** The `%placeholder` and Fluent `{token}` tokens inside a string token. */
function stringTokens(token) {
  if (!/^"[^]*"$/.test(token.value)) return [];
  const out = [];
  for (const match of token.value.matchAll(/%[A-Za-z_][A-Za-z0-9_]*/g)) {
    out.push({ start: token.start + match.index, length: match[0].length, tokenType: "macro" });
  }
  for (const match of token.value.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
    const inner = match[1];
    out.push({
      start: token.start + match.index + 1,
      length: inner.length,
      tokenType: "parameter",
    });
  }
  return out;
}

/**
 * The semantic tokens of the text, in document order: comments; header
 * instance names (`class`, declaration) and model types (`type`);
 * keywords; property keys; `%placeholder` tokens inside strings (`macro`)
 * and Fluent `{token}` placeholders (`parameter`); references to declared
 * instances (`class`); and numbers.
 */
function semanticTokens(text) {
  const lineStarts = lineStartsOf(text);
  const headers = instanceHeaders(text);
  const declared = new Set(headers.map((header) => header.name));
  const collected = [];
  const add = (offset, length, tokenType, tokenModifiers = []) => {
    if (length <= 0) return;
    const position = positionAt(lineStarts, offset);
    collected.push({
      line: position.line,
      character: position.character,
      length,
      tokenType,
      tokenModifiers,
    });
  };
  for (const header of headers) {
    add(lineStarts[header.line] + header.nameCharacter, header.nameLength, "class", [
      "declaration",
    ]);
    if (header.typeCharacter !== null && header.typeCharacter >= 0) {
      add(lineStarts[header.line] + header.typeCharacter, header.typeLength, "type");
    }
  }
  let previous = null;
  for (const token of lex(text)) {
    if (token.kind === "comment") {
      add(token.start, token.length, "comment");
      continue;
    }
    if (token.kind === "prose") {
      previous = token;
      continue;
    }
    if (token.kind === "string") {
      previous = token;
      for (const inner of stringTokens(token)) {
        add(inner.start, inner.length, inner.tokenType);
      }
      continue;
    }
    if (token.kind === "number") {
      add(token.start, token.length, "number");
      previous = token;
      continue;
    }
    const previousToken = previous;
    previous = token;
    if (token.kind !== "identifier") continue;
    if (isKeyToken(text, token)) {
      add(token.start, token.length, "property");
      continue;
    }
    if (KEYWORDS.has(token.value)) {
      add(token.start, token.length, "keyword");
      continue;
    }
    if (previousToken && (previousToken.value === "<" || previousToken.value === "isa")) {
      add(token.start, token.length, "type");
      continue;
    }
    if (declared.has(token.value)) {
      add(token.start, token.length, "class");
      continue;
    }
    if (INSTANCE_TYPES.includes(token.value)) {
      add(token.start, token.length, "type");
    }
  }
  // Drop overlaps: the header tokens were added first, so a header name
  // or type wins over the lexer's identifier token at the same start.
  const lineCollected = collected
    .map((token, index) => ({ token, index }))
    .sort(
      (a, b) =>
        a.token.line - b.token.line ||
        a.token.character - b.token.character ||
        a.index - b.index,
    )
    .map((entry) => entry.token);
  const out = [];
  let endLine = -1;
  let endCharacter = -1;
  for (const token of lineCollected) {
    if (
      token.line < endLine ||
      (token.line === endLine && token.character < endCharacter)
    ) {
      continue;
    }
    endLine = token.line;
    endCharacter = token.character + token.length;
    out.push(token);
  }
  return out;
}

module.exports = {
  INSTANCE_TYPES,
  PLACEHOLDERS,
  SEMANTIC_TOKEN_LEGEND,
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
  codeActions,
  format,
  references,
  rename,
  semanticTokens,
};
